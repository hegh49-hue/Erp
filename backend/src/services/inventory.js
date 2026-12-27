const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');

async function getAccountByCode(client, code) {
  const { rows } = await client.query('SELECT * FROM accounts WHERE code = $1', [code]);
  if (!rows[0]) throw new ApiError(500, `حساب أساسي مفقود: ${code}`);
  return rows[0];
}

async function getInventoryControlAccount(client) {
  return getAccountByCode(client, '1200');
}

async function getStockBalance(client, itemId, warehouseId) {
  const { rows } = await client.query(
    'SELECT * FROM stock_balances WHERE item_id = $1 AND warehouse_id = $2',
    [itemId, warehouseId]
  );
  return rows[0] || { item_id: itemId, warehouse_id: warehouseId, qty: 0, avg_cost: 0 };
}

async function upsertStockBalance(client, { itemId, warehouseId, qty, avgCost }) {
  await client.query(
    `INSERT INTO stock_balances (item_id, warehouse_id, qty, avg_cost)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (item_id, warehouse_id) DO UPDATE SET qty = $3, avg_cost = $4`,
    [itemId, warehouseId, qty, avgCost]
  );
}

/** Increase stock via a receipt, updating the moving weighted-average cost. */
async function receiveStock(client, { itemId, warehouseId, qty, unitCost, moveDate, note, refType, refId, createdBy, batchId }) {
  if (!(qty > 0)) throw new ApiError(400, 'الكمية يجب أن تكون أكبر من صفر');
  if (unitCost < 0) throw new ApiError(400, 'التكلفة لا يمكن أن تكون سالبة');
  const current = await getStockBalance(client, itemId, warehouseId);
  const newQty = Number(current.qty) + Number(qty);
  const newAvgCost = newQty > 0
    ? ((Number(current.qty) * Number(current.avg_cost)) + (Number(qty) * Number(unitCost))) / newQty
    : 0;
  await upsertStockBalance(client, { itemId, warehouseId, qty: newQty, avgCost: newAvgCost });
  const { rows } = await client.query(
    `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, ref_id, move_date, note, created_by, batch_id)
     VALUES ($1,$2,'receipt',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [itemId, warehouseId, qty, unitCost, refType || 'manual', refId || null, moveDate, note || null, createdBy || null, batchId || null]
  );
  return { qty: newQty, avgCost: newAvgCost, moveId: rows[0].id };
}

/** Decrease stock (e.g. a sale or manual issue). Cost is taken from current moving average. */
async function issueStock(client, { itemId, warehouseId, qty, moveDate, note, refType, refId, createdBy, batchId }) {
  if (!(qty > 0)) throw new ApiError(400, 'الكمية يجب أن تكون أكبر من صفر');
  const current = await getStockBalance(client, itemId, warehouseId);
  if (Number(current.qty) < Number(qty)) throw new ApiError(400, 'الكمية المتوفرة بالمستودع غير كافية');
  const unitCost = Number(current.avg_cost);
  const newQty = Number(current.qty) - Number(qty);
  await upsertStockBalance(client, { itemId, warehouseId, qty: newQty, avgCost: unitCost });
  const { rows } = await client.query(
    `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, ref_id, move_date, note, created_by, batch_id)
     VALUES ($1,$2,'issue',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [itemId, warehouseId, qty, unitCost, refType || 'manual', refId || null, moveDate, note || null, createdBy || null, batchId || null]
  );
  return { qty: newQty, unitCost, moveId: rows[0].id };
}

/** Manual +/- stock adjustment (damage, shrinkage found outside a formal count, a daily fuel-
 * tank gauge variance...) posted against the generic 5900 "فروقات وتسويات المخزون" variance
 * account. Extracted from routes/inventory.js's own POST /items/:id/adjust (unchanged
 * behavior there — stock_moves.ref_type always stays the literal 'manual_adjustment', exactly
 * as before; only the journal entry's own sourceType/sourceId vary by caller) so a second
 * caller — the diesel-station daily gauge reconciliation, services/fuelStation.js — shares
 * this exact posting instead of a second copy. `qty` is already in the item's stock unit (the
 * caller converts, same as before). */
async function adjustStock(client, { itemId, warehouseId, qty, moveDate, note, createdBy, sourceType, sourceId }) {
  if (!(Number(qty))) throw new ApiError(400, 'كمية التسوية يجب ألا تساوي صفر');
  const invAccount = await getInventoryControlAccount(client);
  const varianceAccount = await getAccountByCode(client, '5900');
  const current = await getStockBalance(client, itemId, warehouseId);
  const delta = Number(qty);
  let value;
  if (delta > 0) {
    value = delta * Number(current.avg_cost);
    await upsertStockBalance(client, { itemId, warehouseId, qty: Number(current.qty) + delta, avgCost: current.avg_cost });
    await client.query(
      `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, move_date, note, created_by)
       VALUES ($1,$2,'adjustment_in',$3,$4,'manual_adjustment',$5,$6,$7)`,
      [itemId, warehouseId, delta, current.avg_cost, moveDate, note || null, createdBy || null]
    );
  } else {
    const outQty = -delta;
    if (Number(current.qty) < outQty) throw new ApiError(400, 'الكمية المتوفرة غير كافية لهذه التسوية');
    value = outQty * Number(current.avg_cost);
    await upsertStockBalance(client, { itemId, warehouseId, qty: Number(current.qty) - outQty, avgCost: current.avg_cost });
    await client.query(
      `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, move_date, note, created_by)
       VALUES ($1,$2,'adjustment_out',$3,$4,'manual_adjustment',$5,$6,$7)`,
      [itemId, warehouseId, outQty, current.avg_cost, moveDate, note || null, createdBy || null]
    );
  }
  let entry = null;
  if (value > 0) {
    const lines = delta > 0
      ? [{ accountId: invAccount.id, debit: value, credit: 0, entityId: warehouseId }, { accountId: varianceAccount.id, debit: 0, credit: value }]
      : [{ accountId: varianceAccount.id, debit: value, credit: 0 }, { accountId: invAccount.id, debit: 0, credit: value, entityId: warehouseId }];
    entry = await postJournalEntry(client, {
      entryDate: moveDate,
      description: note || 'تسوية مخزون يدوية',
      sourceType: sourceType || 'inventory_adjustment',
      sourceId: sourceId || itemId,
      createdBy,
      lines,
    });
  }
  return { entry };
}

module.exports = {
  getAccountByCode,
  getInventoryControlAccount,
  getStockBalance,
  upsertStockBalance,
  adjustStock,
  receiveStock,
  issueStock,
};
