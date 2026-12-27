// طلب R — بطاقة المالك + ملكية العقار (بند 1).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, hasPermission } = require('../middleware/auth');
const owners = require('../services/owners');
const ownerTrust = require('../services/ownerTrust');
const customFields = require('../services/customFields');
const { getAttachments, mountAttachmentRoutes } = require('../services/tailoringAttachments');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

// لا تقييد دور على الاطلاع (كما في customers.js — يلزم ذلك للكاشير أثناء العمل اليومي)،
// فقط حقل الحساب البنكي/الآيبان محجوب بصلاحية view_owner_bank_info الدقيقة (نفس نمط
// redactSensitiveCustomerFields في طلب I/H، مطبّقاً هنا على بطاقة المالك).
router.get('/', asyncHandler(async (req, res) => {
  const rows = await owners.listOwners(pool, { query: req.query.query });
  res.json(await owners.redactOwnerBankInfo(pool, req.user, rows));
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const owner = await owners.getOwner(pool, req.params.id);
  const balance = await ownerTrust.getOwnerTrustBalance(pool, req.params.id);
  const customFieldValues = await customFields.getValues(pool, 'owner', req.params.id);
  const attachments = await getAttachments(pool, 'owner', req.params.id);
  const properties = await owners.listPropertiesForOwner(pool, req.params.id);
  const [redacted] = await owners.redactOwnerBankInfo(pool, req.user, [owner]);
  res.json({ ...redacted, balance, customFieldValues, attachments, properties });
}));

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  const { name, nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes, customFieldValues } = req.body;
  const result = await withTransaction(async (client) => {
    const owner = await owners.createOwner(client, { name, nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes });
    if (customFieldValues) await customFields.setValues(client, 'owner', owner.id, customFieldValues);
    return owner;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'owner_created', userId: req.user.id, email: req.user.username, detail: `إضافة مالك "${name}"` });
  res.status(201).json(result);
}));

router.put('/:id', adminOnly, asyncHandler(async (req, res) => {
  const { name, nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes, isActive, customFieldValues } = req.body;
  if ((bankName != null || ibanAccount != null) && !(await hasPermission(pool, req.user, 'view_owner_bank_info'))) {
    throw new ApiError(403, 'تعديل الحساب البنكي/الآيبان يحتاج صلاحية عرض الحساب البنكي للمالك');
  }
  const result = await withTransaction(async (client) => {
    const owner = await owners.updateOwner(client, { id: req.params.id, name, nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes, isActive });
    if (customFieldValues) await customFields.setValues(client, 'owner', req.params.id, customFieldValues);
    return owner;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'owner_updated', userId: req.user.id, email: req.user.username, detail: `تعديل بيانات المالك "${result.name}"${bankName != null || ibanAccount != null ? ' (شمل الحساب البنكي/الآيبان)' : ''}` });
  res.json(result);
}));

mountAttachmentRoutes(router, '', 'owner', staff);

module.exports = router;
