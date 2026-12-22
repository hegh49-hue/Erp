const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { registerSerial, searchBySerial } = require('../services/serials');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

router.get('/search', asyncHandler(async (req, res) => {
  const { q } = req.query;
  if (!q || !q.trim()) return res.json([]);
  res.json(await searchBySerial(pool, q.trim()));
}));

router.get('/item/:itemId', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.*, e.name AS warehouse_name FROM item_serials s LEFT JOIN subledger_entities e ON e.id = s.warehouse_id
     WHERE s.item_id = $1 ORDER BY s.created_at DESC`,
    [req.params.itemId]
  );
  res.json(rows);
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { itemId, serialNo, warehouseId, batchId, purchaseDate, warrantyUntil, note } = req.body;
  if (!itemId) throw new ApiError(400, 'الصنف مطلوب');
  const result = await withTransaction(async (client) => {
    const serial = await registerSerial(client, { itemId, serialNo, warehouseId, batchId, purchaseDate, warrantyUntil, note, createdBy: req.user.id });
    await recovery.logSecurityEvent(client, { eventType: 'item_serial_registered', userId: req.user.id, email: req.user.username, detail: `تسجيل رقم تسلسلي "${serialNo}"` });
    return serial;
  });
  res.status(201).json(result);
}));

/** Register several serials at once right after a receipt (one row per unit received). */
router.post('/bulk', staff, asyncHandler(async (req, res) => {
  const { itemId, warehouseId, batchId, serialNos, purchaseDate, warrantyUntil } = req.body;
  if (!itemId || !Array.isArray(serialNos) || serialNos.length === 0) throw new ApiError(400, 'الصنف وقائمة الأرقام التسلسلية مطلوبة');
  const result = await withTransaction(async (client) => {
    const created = [];
    for (const serialNo of serialNos) {
      created.push(await registerSerial(client, { itemId, serialNo, warehouseId, batchId, purchaseDate, warrantyUntil, createdBy: req.user.id }));
    }
    await recovery.logSecurityEvent(client, { eventType: 'item_serial_registered', userId: req.user.id, email: req.user.username, detail: `تسجيل ${created.length} رقماً تسلسلياً دفعة واحدة` });
    return created;
  });
  res.status(201).json(result);
}));

module.exports = router;
