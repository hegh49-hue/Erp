// مواعيد عامة (قياس/تجربة/تسليم...) — انظر services/appointments.js لتفصيل سبب التعميم.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const appt = require('../services/appointments');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant', 'cashier');

// قائمة لعرض تقويم يومي/أسبوعي — نطاق [from, to) + تصفية اختيارية حسب المورد.
router.get('/', staff, asyncHandler(async (req, res) => {
  const { from, to, resourceType, resourceId } = req.query;
  if (!from || !to) throw new ApiError(400, 'النطاق الزمني (from/to) مطلوب');
  const params = [from, to];
  let where = "status != 'cancelled' AND starts_at < $2 AND ends_at > $1";
  if (resourceType) { params.push(resourceType); where += ` AND resource_type = $${params.length}`; }
  if (resourceId) { params.push(resourceId); where += ` AND resource_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT a.*, e.name AS resource_name, c.name AS customer_name
     FROM appointments a LEFT JOIN subledger_entities e ON e.id = a.resource_id LEFT JOIN subledger_entities c ON c.id = a.customer_entity_id
     WHERE ${where} ORDER BY a.starts_at`,
    params
  );
  res.json(rows);
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { resourceType, resourceId, appointmentType, refType, refId, customerEntityId, startsAt, endsAt, note, allowConflict } = req.body;
  const result = await withTransaction((client) => appt.createAppointment(client, {
    resourceType, resourceId, appointmentType, refType, refId, customerEntityId, startsAt, endsAt, note, allowConflict, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'appointment_created', userId: req.user.id, email: req.user.username, detail: `إنشاء موعد "${appointmentType}"` });
  res.status(201).json(result);
}));

router.put('/:id', staff, asyncHandler(async (req, res) => {
  const { resourceId, startsAt, endsAt, status, note, allowConflict } = req.body;
  const result = await withTransaction((client) => appt.updateAppointment(client, req.params.id, { resourceId, startsAt, endsAt, status, note, allowConflict }));
  await recovery.logSecurityEvent(pool, { eventType: 'appointment_updated', userId: req.user.id, email: req.user.username, detail: `تعديل موعد` });
  res.json(result);
}));

router.delete('/:id', staff, asyncHandler(async (req, res) => {
  await pool.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [req.params.id]);
  await recovery.logSecurityEvent(pool, { eventType: 'appointment_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء موعد` });
  res.status(204).end();
}));

module.exports = router;
