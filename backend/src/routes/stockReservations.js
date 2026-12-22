const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { createReservation, releaseReservation, availableQty, expireStaleReservations } = require('../services/stockReservations');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

router.get('/', staff, asyncHandler(async (req, res) => {
  const { itemId, warehouseId, status } = req.query;
  const params = [];
  let where = 'TRUE';
  if (itemId) { params.push(itemId); where += ` AND r.item_id = $${params.length}`; }
  if (warehouseId) { params.push(warehouseId); where += ` AND r.warehouse_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND r.status = $${params.length}`; } else { where += ` AND r.status = 'active'`; }
  if (itemId && warehouseId) await expireStaleReservations(pool, itemId, warehouseId);
  const { rows } = await pool.query(
    `SELECT r.*, i.name AS item_name, w.name AS warehouse_name, c.name AS held_for_name
     FROM stock_reservations r JOIN items i ON i.id = r.item_id JOIN subledger_entities w ON w.id = r.warehouse_id
     LEFT JOIN subledger_entities c ON c.id = r.held_for_entity_id
     WHERE ${where} ORDER BY r.created_at DESC`,
    params
  );
  res.json(rows);
}));

router.get('/available/:itemId/:warehouseId', asyncHandler(async (req, res) => {
  res.json({ available: await availableQty(pool, req.params.itemId, req.params.warehouseId, req.query.excludeEntityId) });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { itemId, warehouseId, batchId, qty, heldForEntityId, holdHours } = req.body;
  if (!itemId || !warehouseId) throw new ApiError(400, 'الصنف والمستودع مطلوبان');
  const result = await withTransaction(async (client) => {
    const { rows: companyRows } = await client.query('SELECT reservation_default_hold_hours FROM companies ORDER BY created_at LIMIT 1');
    const reservation = await createReservation(client, {
      itemId, warehouseId, batchId, qty, heldForEntityId, sourceType: 'manual',
      holdHours: holdHours !== undefined ? holdHours : companyRows[0]?.reservation_default_hold_hours,
      createdBy: req.user.id,
    });
    await recovery.logSecurityEvent(client, { eventType: 'stock_reservation_created', userId: req.user.id, email: req.user.username, detail: `حجز مخزون يدوي (${qty})` });
    return reservation;
  });
  res.status(201).json(result);
}));

router.post('/:id/release', staff, asyncHandler(async (req, res) => {
  const result = await withTransaction(async (client) => {
    const r = await releaseReservation(client, req.params.id, 'released');
    await recovery.logSecurityEvent(client, { eventType: 'stock_reservation_released', userId: req.user.id, email: req.user.username, detail: `تحرير حجز مخزون يدوياً` });
    return r;
  });
  res.json(result);
}));

module.exports = router;
