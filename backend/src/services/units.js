const { ApiError } = require('../middleware/asyncHandler');
const { receiveStock, issueStock } = require('./inventory');

async function getUnit(client, unitId) {
  if (!unitId) return null;
  const { rows } = await client.query('SELECT * FROM units WHERE id = $1', [unitId]);
  return rows[0] || null;
}

async function getUnitByCode(client, code) {
  const { rows } = await client.query('SELECT * FROM units WHERE code = $1', [code]);
  if (!rows[0]) throw new ApiError(500, `وحدة قياس أساسية مفقودة: ${code}`);
  return rows[0];
}

function filterByBizType(rows, bizType) {
  if (bizType === 'custom') return rows;
  return rows.filter((r) => {
    if (!r.applicable_biz_types) return true;
    try { return JSON.parse(r.applicable_biz_types).includes(bizType); } catch { return true; }
  });
}

async function listVisibleUnits(client, bizType) {
  const { rows } = await client.query('SELECT * FROM units WHERE is_active ORDER BY name_ar');
  return filterByBizType(rows, bizType);
}

/** Rounds a quantity to the unit's own configured decimal_places (0-3) — e.g. قطعة rounds to
 * whole numbers, متر keeps up to 3 decimals. Falls back to 2 decimals when no unit is given
 * (legacy items with no stock_unit_id set at all). */
function roundQty(qty, decimalPlaces) {
  const dp = decimalPlaces == null ? 2 : Number(decimalPlaces);
  const f = 10 ** dp;
  return Math.round((Number(qty) + Number.EPSILON) * f) / f;
}

/** 1 `fromUnitId` = ? `toUnitId`, independent of any item (m<->cm, kg<->g, ...). */
async function globalFactor(client, fromUnitId, toUnitId) {
  if (fromUnitId === toUnitId) return 1;
  const { rows } = await client.query(
    'SELECT factor FROM unit_conversions WHERE from_unit_id = $1 AND to_unit_id = $2',
    [fromUnitId, toUnitId]
  );
  return rows[0] ? Number(rows[0].factor) : null;
}

/** 1 `unitId` of THIS item = ? stock-units of THIS item — checks the item's own item_units
 * row first (so "a carton" can mean a different piece count per item), then falls back to
 * the universal unit_conversions table. */
async function itemFactorToStock(client, item, unitId) {
  if (!unitId || unitId === item.stock_unit_id) return 1;
  const { rows } = await client.query(
    'SELECT factor_to_stock FROM item_units WHERE item_id = $1 AND unit_id = $2',
    [item.id, unitId]
  );
  if (rows[0]) return Number(rows[0].factor_to_stock);
  if (!item.stock_unit_id) return 1; // legacy item with no stock unit configured at all
  const g = await globalFactor(client, unitId, item.stock_unit_id);
  if (g == null) throw new ApiError(400, 'لا يوجد معامل تحويل محدد لهذا الصنف بين الوحدتين المختارتين');
  return g;
}

/** Converts a quantity entered in `unitId` into the item's stock-unit quantity — the only
 * quantity receiveStock()/issueStock() ever deal in. */
async function toStockQty(client, item, qty, unitId) {
  const factor = await itemFactorToStock(client, item, unitId);
  return Number(qty) * factor;
}

/** Inverse of toStockQty — express a stock-unit quantity in `unitId` (for display/reports). */
async function fromStockQty(client, item, stockQty, unitId) {
  const factor = await itemFactorToStock(client, item, unitId);
  return factor > 0 ? Number(stockQty) / factor : Number(stockQty);
}

/** Convenience for document-line handlers that only have an itemId on hand (not the whole
 * item row already loaded) — fetches it, then converts exactly like toStockQty(). Returns
 * the entered qty unchanged (factor 1) when the item can't be found, so a bad/missing itemId
 * is reported by the caller's own existing validation rather than swallowed here. */
async function toStockQtyForLine(client, itemId, qty, unitId) {
  if (!unitId) return Number(qty);
  const { rows } = await client.query('SELECT id, stock_unit_id FROM items WHERE id = $1', [itemId]);
  if (!rows[0]) return Number(qty);
  return toStockQty(client, rows[0], qty, unitId);
}

async function getAvailableBatches(client, itemId, warehouseId) {
  const { rows } = await client.query(
    `SELECT * FROM item_batches WHERE item_id = $1 AND warehouse_id = $2 AND status = 'in_stock'
     ORDER BY (expiry_date IS NULL), expiry_date, received_at, batch_no`,
    [itemId, warehouseId]
  );
  return rows;
}

/** FEFO (first-expiry-first-out): the batch with the earliest expiry_date that still has
 * enough remaining_qty — batches with no expiry_date sort last (nothing to expire, so a
 * dated batch should always clear first). Returns null if nothing qualifies (caller then
 * asks the user to pick a batch manually, or falls back to the plain non-batch issue path). */
async function pickFefoBatch(client, itemId, warehouseId, qty) {
  const { rows } = await client.query(
    `SELECT * FROM item_batches WHERE item_id = $1 AND warehouse_id = $2 AND status = 'in_stock' AND remaining_qty >= $3
     ORDER BY (expiry_date IS NULL), expiry_date, received_at, batch_no LIMIT 1`,
    [itemId, warehouseId, qty]
  );
  return rows[0] || null;
}

/** Blocks selling/issuing from an already-expired batch unless the caller explicitly allows
 * it (reserved for admin — see posCheckout.js/routes/units.js, the same override pattern
 * used elsewhere in this app: a fixed-role check, not a separate granular-permissions
 * system, which doesn't exist here). */
function assertBatchNotExpired(batch, allowExpired) {
  if (!batch.expiry_date || allowExpired) return;
  const today = new Date().toISOString().slice(0, 10);
  if (batch.expiry_date < today) {
    throw new ApiError(400, `الدفعة ${batch.batch_no} منتهية الصلاحية (${batch.expiry_date}) — يلزم صلاحية المدير للبيع منها`);
  }
}

/** Batches expiring within `thresholdDays` of today (or already expired), still in stock —
 * feeds the near-expiry report/alert. thresholdDays falls back to the item's own override,
 * then the company-wide default (see migration 036). */
async function nearExpiryBatches(client, thresholdDays) {
  const { rows } = await client.query(
    `SELECT b.*, i.name AS item_name, i.expiry_alert_days, e.name AS warehouse_name,
            julianday(b.expiry_date) - julianday(date('now')) AS days_left
     FROM item_batches b JOIN items i ON i.id = b.item_id JOIN subledger_entities e ON e.id = b.warehouse_id
     WHERE b.status = 'in_stock' AND b.expiry_date IS NOT NULL
       AND julianday(b.expiry_date) - julianday(date('now')) <= COALESCE(i.expiry_alert_days, $1)
     ORDER BY b.expiry_date`,
    [thresholdDays]
  );
  return rows;
}

/** Receive a new batch/roll/lot: creates the item_batches row and posts the matching stock
 * receipt (same moving-average-cost engine every other item uses), linking the move back to
 * the batch. Generic — works the same for a fabric roll, a paint drum, a cable spool, or a
 * plain lot-numbered batch with no "remaining length" concept at all. */
async function receiveBatch(client, { itemId, warehouseId, batchNo, lotNumber, expiryDate, originalQty, unitId, unitCost, moveDate, note, createdBy }) {
  if (!(Number(originalQty) > 0)) throw new ApiError(400, 'كمية الدفعة يجب أن تكون أكبر من صفر');
  const { rows } = await client.query(
    `INSERT INTO item_batches (item_id, warehouse_id, batch_no, lot_number, expiry_date, original_qty, remaining_qty, unit_id, received_at, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10) RETURNING *`,
    [itemId, warehouseId, batchNo, lotNumber || null, expiryDate || null, originalQty, unitId || null, moveDate, note || null, createdBy || null]
  );
  const batch = rows[0];
  await receiveStock(client, {
    itemId, warehouseId, qty: originalQty, unitCost: unitCost || 0, moveDate,
    note: note || `استلام دفعة ${batchNo}`, refType: 'item_batch_receipt', refId: batch.id, createdBy, batchId: batch.id,
  });
  return batch;
}

/** Deduct `qty` from a specific batch: enforces it doesn't exceed what's left, posts the
 * matching stock issue linked to this batch, and flips the batch to depleted at zero. */
async function deductFromBatch(client, { batchId, qty, moveDate, note, refType, refId, createdBy, allowExpired }) {
  const { rows } = await client.query('SELECT * FROM item_batches WHERE id = $1', [batchId]);
  const batch = rows[0];
  if (!batch) throw new ApiError(404, 'الدفعة غير موجودة');
  if (batch.status !== 'in_stock') throw new ApiError(400, 'هذه الدفعة غير متاحة (منتهية)');
  assertBatchNotExpired(batch, allowExpired);
  if (Number(qty) > Number(batch.remaining_qty)) {
    throw new ApiError(400, `الكمية المطلوبة (${qty}) أكبر من المتبقي في الدفعة ${batch.batch_no} (${batch.remaining_qty})`);
  }
  const newRemaining = Number(batch.remaining_qty) - Number(qty);
  await client.query(
    `UPDATE item_batches SET remaining_qty = $1, status = CASE WHEN $1 <= 0 THEN 'depleted' ELSE status END WHERE id = $2`,
    [newRemaining, batchId]
  );
  const result = await issueStock(client, {
    itemId: batch.item_id, warehouseId: batch.warehouse_id, qty, moveDate,
    note: note || `صرف من الدفعة ${batch.batch_no}`, refType: refType || 'item_batch_issue', refId: refId || batch.id, createdBy, batchId,
  });
  return { batch: { ...batch, remaining_qty: newRemaining }, ...result };
}

module.exports = {
  getUnit, getUnitByCode, listVisibleUnits, filterByBizType, roundQty,
  globalFactor, itemFactorToStock, toStockQty, fromStockQty, toStockQtyForLine,
  getAvailableBatches, receiveBatch, deductFromBatch, pickFefoBatch, assertBatchNotExpired, nearExpiryBatches,
};
