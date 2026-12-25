// قياسات العملاء (ملفات القياس) — fabric/tailoring Phase 2. Multiple profiles per customer
// (a profile — not the customer row itself — is the entity custom_field_values points at, so
// the existing generic custom-fields mechanism serves the actual measurement fields
// (chest/waist/shoulder/sleeve/length/neck, seeded in migration 040) without inventing a new
// fields system — see that migration's own header note for why a dedicated profile row is
// unavoidable regardless. Photos/notes reuse the generic tailoring_attachments table.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, requirePermission } = require('../middleware/auth');
const customFields = require('../services/customFields');
const { getAttachments, mountAttachmentRoutes } = require('../services/tailoringAttachments');
const recovery = require('../services/recovery');

const router = express.Router();
// صلاحية دقيقة إضافية فوق الدور العادي (طلب H) — عميل مقاساته/صوره المرجعية لا يجب أن تظهر
// إلا لمن يملك "عرض مقاسات العملاء" صراحةً، حتى لو كان دوره كاشير/محاسب عادي.
const staff = [requireRole('admin', 'accountant', 'cashier'), requirePermission('view_customer_measurements')];

router.get('/', staff, asyncHandler(async (req, res) => {
  const { customerId } = req.query;
  if (!customerId) throw new ApiError(400, 'العميل مطلوب');
  const { rows } = await pool.query(
    'SELECT * FROM customer_measurement_profiles WHERE customer_entity_id = $1 ORDER BY updated_at DESC',
    [customerId]
  );
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM customer_measurement_profiles WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'ملف قياس غير موجود');
  const measurements = await customFields.getValues(pool, 'measurement_profile', req.params.id);
  const attachments = await getAttachments(pool, 'measurement_profile', req.params.id);
  res.json({ ...rows[0], measurements, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, garmentType, label, notes, measurements } = req.body;
  if (!customerEntityId) throw new ApiError(400, 'العميل مطلوب');
  if (!label) throw new ApiError(400, 'اسم/عنوان ملف القياس مطلوب');
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO customer_measurement_profiles (customer_entity_id, garment_type, label, notes, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [customerEntityId, garmentType || null, label, notes || null, req.user.id]
    );
    const profile = rows[0];
    if (measurements) await customFields.setValues(client, 'measurement_profile', profile.id, measurements);
    return profile;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'measurement_profile_created', userId: req.user.id, email: req.user.username, detail: `إنشاء ملف قياس "${label}"` });
  res.status(201).json(result);
}));

router.put('/:id', staff, asyncHandler(async (req, res) => {
  const { garmentType, label, notes, measurements } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE customer_measurement_profiles SET garment_type=$1, label=$2, notes=$3, updated_at=now() WHERE id=$4 RETURNING *`,
      [garmentType || null, label, notes || null, req.params.id]
    );
    if (!rows[0]) throw new ApiError(404, 'ملف قياس غير موجود');
    if (measurements) await customFields.setValues(client, 'measurement_profile', req.params.id, measurements);
    return rows[0];
  });
  await recovery.logSecurityEvent(pool, { eventType: 'measurement_profile_updated', userId: req.user.id, email: req.user.username, detail: `تعديل ملف قياس` });
  res.json(result);
}));

router.delete('/:id', staff, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM customer_measurement_profiles WHERE id = $1', [req.params.id]);
  await recovery.logSecurityEvent(pool, { eventType: 'measurement_profile_deleted', userId: req.user.id, email: req.user.username, detail: `حذف ملف قياس` });
  res.status(204).end();
}));

mountAttachmentRoutes(router, '', 'measurement_profile', staff);

module.exports = router;
