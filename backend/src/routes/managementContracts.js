// طلب R — عقد الإدارة مع المالك (بند 2).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const managementContracts = require('../services/managementContracts');
const customFields = require('../services/customFields');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

router.get('/', staff, asyncHandler(async (req, res) => {
  res.json(await managementContracts.listManagementContracts(pool, { propertyId: req.query.propertyId, ownerEntityId: req.query.ownerEntityId, status: req.query.status }));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const contract = await managementContracts.getManagementContract(pool, req.params.id);
  const customFieldValues = await customFields.getValues(pool, 'management_contract', req.params.id);
  res.json({ ...contract, customFieldValues });
}));

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  const {
    propertyId, ownerEntityId, startDate, endDate, feeBasis, feePercent, feeAmount,
    leasingCommissionPercent, leasingCommissionAmount, renewalCommissionPercent, renewalCommissionAmount,
    feeTaxTreatment, payoutTermsDays, minRetainedBalance, expenseApprovalThreshold, customFieldValues,
  } = req.body;
  const result = await withTransaction(async (client) => {
    const contract = await managementContracts.createManagementContract(client, {
      propertyId, ownerEntityId, startDate, endDate, feeBasis, feePercent, feeAmount,
      leasingCommissionPercent, leasingCommissionAmount, renewalCommissionPercent, renewalCommissionAmount,
      feeTaxTreatment, payoutTermsDays, minRetainedBalance, expenseApprovalThreshold, createdBy: req.user.id,
    });
    if (customFieldValues) await customFields.setValues(client, 'management_contract', contract.id, customFieldValues);
    return contract;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'management_contract_created', userId: req.user.id, email: req.user.username, detail: `عقد إدارة جديد للعقار ${propertyId}` });
  res.status(201).json(result);
}));

router.post('/:id/end', adminOnly, asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => managementContracts.endManagementContract(client, { id: req.params.id, endDate: req.body.endDate }));
  await recovery.logSecurityEvent(pool, { eventType: 'management_contract_ended', userId: req.user.id, email: req.user.username, detail: `إنهاء عقد الإدارة ${req.params.id}` });
  res.json(result);
}));

module.exports = router;
