// طلب K (إدارة الأملاك والإيجارات) — الأملاك والوحدات، ومستنداتها المنتهية (customer_documents
// الموسَّع بعمود property_id، migration 054)، والمرفقات الحرة (tailoring_attachments العام).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const properties = require('../services/properties');
const owners = require('../services/owners');
const customFields = require('../services/customFields');
const { getAttachments, mountAttachmentRoutes } = require('../services/tailoringAttachments');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

router.get('/', staff, asyncHandler(async (req, res) => res.json(await properties.listProperties(pool))));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const property = await properties.getProperty(pool, req.params.id);
  const customFieldValues = await customFields.getValues(pool, 'property', req.params.id);
  const attachments = await getAttachments(pool, 'property', req.params.id);
  res.json({ ...property, customFieldValues, attachments });
}));

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  const { code, name, address, notes, customFieldValues } = req.body;
  const result = await withTransaction(async (client) => {
    const property = await properties.createProperty(client, { code, name, address, notes, createdBy: req.user.id });
    if (customFieldValues) await customFields.setValues(client, 'property', property.id, customFieldValues);
    return property;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'property_created', userId: req.user.id, email: req.user.username, detail: `إضافة ملك "${name}"` });
  res.status(201).json(result);
}));

router.put('/:id', adminOnly, asyncHandler(async (req, res) => {
  const { name, address, notes, isActive, customFieldValues } = req.body;
  const result = await withTransaction(async (client) => {
    const property = await properties.updateProperty(client, { id: req.params.id, name, address, notes, isActive });
    if (customFieldValues) await customFields.setValues(client, 'property', req.params.id, customFieldValues);
    return property;
  });
  res.json(result);
}));

router.post('/:id/units', adminOnly, asyncHandler(async (req, res) => {
  const { code, description, areaSqm, unitType, customFieldValues } = req.body;
  const result = await withTransaction(async (client) => {
    const unit = await properties.createUnit(client, { propertyId: req.params.id, code, description, areaSqm, unitType, createdBy: req.user.id });
    if (customFieldValues) await customFields.setValues(client, 'property_unit', unit.id, customFieldValues);
    return unit;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'property_unit_created', userId: req.user.id, email: req.user.username, detail: `إضافة وحدة "${code}"` });
  res.status(201).json(result);
}));

router.put('/units/:id', adminOnly, asyncHandler(async (req, res) => {
  const { description, areaSqm, unitType, status, isActive, customFieldValues } = req.body;
  const result = await withTransaction(async (client) => {
    const unit = await properties.updateUnit(client, { id: req.params.id, description, areaSqm, unitType, status, isActive });
    if (customFieldValues) await customFields.setValues(client, 'property_unit', req.params.id, customFieldValues);
    return unit;
  });
  res.json(result);
}));

// ---------- مستندات الملك المنتهية (صك/رخصة/دفاع مدني/تأمين) ----------
router.post('/:id/documents', staff, asyncHandler(async (req, res) => {
  const { docType, docNumber, issueDate, expiryDate, note } = req.body;
  if (!docType) throw new ApiError(400, 'نوع المستند مطلوب');
  const { rows } = await pool.query(
    `INSERT INTO customer_documents (property_id, doc_type, doc_number, issue_date, expiry_date, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [req.params.id, docType, docNumber || null, issueDate || null, expiryDate || null, note || null, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.get('/:id/documents', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM customer_documents WHERE property_id = $1 AND is_active ORDER BY expiry_date`, [req.params.id]
  );
  res.json(rows);
}));

router.get('/documents/expiring', staff, asyncHandler(async (req, res) => {
  const days = Math.max(1, Number(req.query.days) || 30);
  const { rows } = await pool.query(
    `SELECT cd.*, p.name AS property_name, p.code AS property_code,
       CAST(julianday(cd.expiry_date) - julianday(date('now')) AS INTEGER) AS days_left
     FROM customer_documents cd JOIN properties p ON p.id = cd.property_id
     WHERE cd.is_active AND cd.property_id IS NOT NULL AND cd.expiry_date IS NOT NULL
       AND julianday(cd.expiry_date) - julianday(date('now')) <= $1
     ORDER BY cd.expiry_date`,
    [days]
  );
  res.json(rows);
}));

// ---------- ملكية العقار (بند 1، طلب R) — ملك واحد أو عدة ملّاك بنِسَب ----------
router.get('/:id/owners', staff, asyncHandler(async (req, res) => {
  res.json(await owners.listPropertyOwners(pool, req.params.id));
}));

router.post('/:id/owners', adminOnly, asyncHandler(async (req, res) => {
  const { ownerEntityId, ownershipPercent } = req.body;
  const result = await withTransaction((client) => owners.linkPropertyOwner(client, { propertyId: req.params.id, ownerEntityId, ownershipPercent }));
  await recovery.logSecurityEvent(pool, { eventType: 'property_owner_linked', userId: req.user.id, email: req.user.username, detail: `ربط مالك ${ownerEntityId} بالعقار ${req.params.id} بنسبة ${ownershipPercent}%` });
  res.status(201).json(result);
}));

router.delete('/:id/owners/:linkId', adminOnly, asyncHandler(async (req, res) => {
  await withTransaction((client) => owners.unlinkPropertyOwner(client, req.params.linkId));
  await recovery.logSecurityEvent(pool, { eventType: 'property_owner_unlinked', userId: req.user.id, email: req.user.username, detail: `فصل ملكية ${req.params.linkId} عن العقار ${req.params.id}` });
  res.status(204).end();
}));

mountAttachmentRoutes(router, '', 'property', staff);

module.exports = router;
