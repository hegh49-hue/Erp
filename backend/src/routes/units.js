const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { listVisibleUnits, getAvailableBatches, receiveBatch } = require('../services/units');
const { getAccountByCode, getInventoryControlAccount } = require('../services/inventory');
const { postJournalEntry } = require('../services/accounting');
const recovery = require('../services/recovery');

const router = express.Router();
const adminOnly = requireRole('admin');

router.get('/', asyncHandler(async (req, res) => {
  res.json(await listVisibleUnits(pool, req.query.bizType));
}));

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  const { code, nameAr, decimalPlaces, applicableBizTypes } = req.body;
  if (!code || !nameAr) throw new ApiError(400, 'رمز الوحدة واسمها مطلوبان');
  try {
    const { rows } = await pool.query(
      `INSERT INTO units (code, name_ar, decimal_places, applicable_biz_types) VALUES ($1,$2,$3,$4) RETURNING *`,
      [code, nameAr, Number(decimalPlaces) || 0, applicableBizTypes ? JSON.stringify(applicableBizTypes) : null]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'رمز الوحدة مستخدم مسبقاً');
    throw err;
  }
}));

router.put('/:id', adminOnly, asyncHandler(async (req, res) => {
  const { nameAr, decimalPlaces, applicableBizTypes, isActive } = req.body;
  const { rows } = await pool.query(
    `UPDATE units SET name_ar=$1, decimal_places=$2, applicable_biz_types=$3, is_active=$4 WHERE id=$5 RETURNING *`,
    [nameAr, Number(decimalPlaces) || 0, applicableBizTypes ? JSON.stringify(applicableBizTypes) : null, isActive !== false, req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'وحدة غير موجودة');
  res.json(rows[0]);
}));

router.get('/conversions', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT uc.*, fu.code AS from_code, fu.name_ar AS from_name, tu.code AS to_code, tu.name_ar AS to_name
     FROM unit_conversions uc JOIN units fu ON fu.id = uc.from_unit_id JOIN units tu ON tu.id = uc.to_unit_id
     ORDER BY fu.name_ar`
  );
  res.json(rows);
}));

// ---------- Per-item alternate units (item_units) ----------
router.get('/items/:itemId', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT iu.*, u.code, u.name_ar FROM item_units iu JOIN units u ON u.id = iu.unit_id WHERE iu.item_id = $1 ORDER BY u.name_ar`,
    [req.params.itemId]
  );
  res.json(rows);
}));

router.put('/items/:itemId', adminOnly, asyncHandler(async (req, res) => {
  const { units } = req.body; // [{ unitId, factorToStock }]
  if (!Array.isArray(units)) throw new ApiError(400, 'قائمة الوحدات مطلوبة');
  await withTransaction(async (client) => {
    await client.query('DELETE FROM item_units WHERE item_id = $1', [req.params.itemId]);
    for (const u of units) {
      if (!(Number(u.factorToStock) > 0)) throw new ApiError(400, 'معامل التحويل يجب أن يكون أكبر من صفر');
      await client.query(
        'INSERT INTO item_units (item_id, unit_id, factor_to_stock) VALUES ($1,$2,$3)',
        [req.params.itemId, u.unitId, Number(u.factorToStock)]
      );
    }
  });
  res.status(204).end();
}));

// ---------- Generic batch/roll/lot tracking (item_batches) ----------
// The literal "/batches/item/:itemId" route MUST be registered before the two-segment
// "/batches/:itemId/:warehouseId" below — otherwise Express matches "item/:itemId" requests
// against the latter first (itemId="item", warehouseId=<the real itemId>), silently
// returning zero rows instead of a 404 or the right data.
router.get('/batches/item/:itemId', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.*, e.name AS warehouse_name FROM item_batches b JOIN subledger_entities e ON e.id = b.warehouse_id
     WHERE b.item_id = $1 ORDER BY b.received_at DESC, b.batch_no`,
    [req.params.itemId]
  );
  res.json(rows);
}));

router.get('/batches/:itemId/:warehouseId', asyncHandler(async (req, res) => {
  res.json(await getAvailableBatches(pool, req.params.itemId, req.params.warehouseId));
}));

router.post('/batches', adminOnly, asyncHandler(async (req, res) => {
  const { itemId, warehouseId, batchNo, lotNumber, expiryDate, originalQty, unitId, unitCost, date, note } = req.body;
  if (!itemId || !warehouseId || !batchNo) throw new ApiError(400, 'الصنف والمستودع ورقم الدفعة مطلوبة');
  const result = await withTransaction(async (client) => {
    const moveDate = date || new Date().toISOString().slice(0, 10);
    const batch = await receiveBatch(client, {
      itemId, warehouseId, batchNo, lotNumber, expiryDate, originalQty: Number(originalQty), unitId,
      unitCost: Number(unitCost) || 0, moveDate, note, createdBy: req.user.id,
    });
    // Same journal treatment as the plain manual-receive endpoint (routes/inventory.js) —
    // debit inventory, credit the opening-balance account — so a batch receipt is never
    // invisible to the GL the way it was before this fix (stock went up with no matching
    // journal entry, silently desyncing account 1200 from the real stock value).
    const value = Number(originalQty) * (Number(unitCost) || 0);
    if (value > 0) {
      const invAccount = await getInventoryControlAccount(client);
      const openingAccount = await getAccountByCode(client, '3900');
      await postJournalEntry(client, {
        entryDate: moveDate,
        description: note || `استلام دفعة ${batchNo}`,
        sourceType: 'item_batch_receipt',
        sourceId: batch.id,
        createdBy: req.user.id,
        lines: [
          { accountId: invAccount.id, debit: value, credit: 0, entityId: warehouseId },
          { accountId: openingAccount.id, debit: 0, credit: value },
        ],
      });
    }
    await recovery.logSecurityEvent(client, { eventType: 'item_batch_received', userId: req.user.id, email: req.user.username, detail: `استلام دفعة "${batchNo}" (${originalQty})` });
    return batch;
  });
  res.status(201).json(result);
}));

module.exports = router;
