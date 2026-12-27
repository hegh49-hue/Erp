// طلب R — مصروفات نيابة عن مالك (بند 6).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, hasPermission } = require('../middleware/auth');
const managementContracts = require('../services/managementContracts');
const ownerTrust = require('../services/ownerTrust');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

async function getCompany(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  return rows[0];
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { ownerEntityId, propertyId, status } = req.query;
  const params = []; let where = '1=1';
  if (ownerEntityId) { params.push(ownerEntityId); where += ` AND oe.owner_entity_id = $${params.length}`; }
  if (propertyId) { params.push(propertyId); where += ` AND oe.property_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND oe.status = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT oe.*, se.name AS owner_name, p.name AS property_name FROM owner_expenses oe
     JOIN subledger_entities se ON se.id = oe.owner_entity_id JOIN properties p ON p.id = oe.property_id
     WHERE ${where} ORDER BY oe.created_at DESC`,
    params
  );
  res.json(rows);
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { propertyId, ownerEntityId, workOrderId, purchaseInvoiceId, amount, description, referenceNo, payAccountId, payEntityId } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    const contract = await managementContracts.getActiveManagementContractForProperty(client, propertyId);
    const threshold = contract?.expense_approval_threshold ?? company.owner_expense_default_threshold;
    return ownerTrust.chargeOwnerExpense(client, {
      propertyId, ownerEntityId, workOrderId, purchaseInvoiceId, amount, description, referenceNo,
      payAccountId, payEntityId, threshold, entryDate: new Date().toISOString().slice(0, 10), createdBy: req.user.id,
    });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'owner_expense_created', userId: req.user.id, email: req.user.username, detail: `مصروف نيابة عن مالك: ${description} (${amount})` });
  res.status(201).json(result);
}));

router.post('/:id/approve', staff, asyncHandler(async (req, res) => {
  if (!(await hasPermission(pool, req.user, 'owner_financial_approval'))) {
    throw new ApiError(403, 'اعتماد مصروف متجاوز للسقف يحتاج صلاحية "اعتماد مصروف متجاوز للسقف أو صرف لمالك"');
  }
  const result = await withTransaction((client) => ownerTrust.approveOwnerExpense(client, { id: req.params.id, approvedBy: req.user.id, entryDate: new Date().toISOString().slice(0, 10) }));
  await recovery.logSecurityEvent(pool, { eventType: 'owner_expense_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد مصروف نيابة عن مالك ${req.params.id}` });
  res.json(result);
}));

module.exports = router;
