// طلب R — صرف دوري للمالك (بند 7).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, hasPermission } = require('../middleware/auth');
const ownerTrust = require('../services/ownerTrust');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

router.get('/', staff, asyncHandler(async (req, res) => {
  const { ownerEntityId, status } = req.query;
  const params = []; let where = '1=1';
  if (ownerEntityId) { params.push(ownerEntityId); where += ` AND op.owner_entity_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND op.status = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT op.*, se.name AS owner_name FROM owner_payouts op JOIN subledger_entities se ON se.id = op.owner_entity_id WHERE ${where} ORDER BY op.created_at DESC`,
    params
  );
  res.json(rows);
}));

router.get('/owner/:ownerEntityId/balance', staff, asyncHandler(async (req, res) => {
  res.json({ balance: await ownerTrust.getOwnerTrustBalance(pool, req.params.ownerEntityId) });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { ownerEntityId, amount, payoutDate, payAccountId, payEntityId, note } = req.body;
  const result = await withTransaction((client) => ownerTrust.recordOwnerPayout(client, { ownerEntityId, amount, payoutDate, payAccountId, payEntityId, note, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'owner_payout_requested', userId: req.user.id, email: req.user.username, detail: `طلب صرف لمالك بمبلغ ${amount}` });
  res.status(201).json(result);
}));

router.post('/:id/approve', staff, asyncHandler(async (req, res) => {
  if (!(await hasPermission(pool, req.user, 'owner_financial_approval'))) {
    throw new ApiError(403, 'اعتماد صرف لمالك يحتاج صلاحية "اعتماد مصروف متجاوز للسقف أو صرف لمالك"');
  }
  const result = await withTransaction((client) => ownerTrust.approveOwnerPayout(client, { id: req.params.id, approvedBy: req.user.id, entryDate: new Date().toISOString().slice(0, 10) }));
  await recovery.logSecurityEvent(pool, { eventType: 'owner_payout_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد صرف لمالك ${req.params.id}` });
  res.json(result);
}));

module.exports = router;
