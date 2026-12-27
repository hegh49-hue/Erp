// مواعيد عامة (قياس/تجربة/تسليم...) — انظر services/appointments.js لتفصيل سبب التعميم.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const appt = require('../services/appointments');
const recovery = require('../services/recovery');
const { performCheckout } = require('../services/posCheckout');
const { settleAdvanceDeposit } = require('../services/deposits');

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

// "تذكير مواعيد الغد" (طلب I، الصالون، البند 4) — نص/قائمة فقط ليُنسَخ، لا SMS. عامّة (أي
// resourceType)، نفس استعلام القائمة أعلاه بنطاق يوم واحد ثابت.
router.get('/reminders/tomorrow', staff, asyncHandler(async (req, res) => {
  const { rows: companyRows } = await pool.query('SELECT business_day_start_hour FROM companies ORDER BY created_at LIMIT 1');
  const startHour = companyRows[0]?.business_day_start_hour ?? 6;
  const now = new Date();
  const tomorrowStart = new Date(now.getTime() + 24 * 3600 * 1000);
  tomorrowStart.setUTCHours(startHour, 0, 0, 0);
  const tomorrowEnd = new Date(tomorrowStart.getTime() + 24 * 3600 * 1000);
  const { rows } = await pool.query(
    `SELECT a.*, e.name AS resource_name, c.name AS customer_name
     FROM appointments a LEFT JOIN subledger_entities e ON e.id = a.resource_id LEFT JOIN subledger_entities c ON c.id = a.customer_entity_id
     WHERE a.status != 'cancelled' AND a.starts_at >= $1 AND a.starts_at < $2 ORDER BY a.starts_at`,
    [tomorrowStart.toISOString(), tomorrowEnd.toISOString()]
  );
  res.json(rows);
}));

// ساعات العمل والإجازات العامة لكل مورد (طلب I، البند 4) — انظر services/appointments.js
// لتفصيل سبب التعميم، ومهاجرة 051 لشكل الجدولين.
router.get('/resource-schedules', staff, asyncHandler(async (req, res) => {
  const { resourceType, resourceId } = req.query;
  if (!resourceType || !resourceId) throw new ApiError(400, 'نوع المورد ومعرّفه مطلوبان');
  const { rows } = await pool.query(`SELECT * FROM resource_schedules WHERE resource_type = $1 AND resource_id = $2 ORDER BY weekday, start_time`, [resourceType, resourceId]);
  res.json(rows);
}));

router.post('/resource-schedules', staff, asyncHandler(async (req, res) => {
  const { resourceType, resourceId, weekday, startTime, endTime } = req.body;
  if (!resourceType || !resourceId) throw new ApiError(400, 'نوع المورد ومعرّفه مطلوبان');
  if (weekday == null || weekday < 0 || weekday > 6) throw new ApiError(400, 'يوم الأسبوع غير صحيح (0-6)');
  if (!startTime || !endTime || startTime >= endTime) throw new ApiError(400, 'وقت بداية/نهاية الدوام غير صحيح');
  const { rows } = await pool.query(
    `INSERT INTO resource_schedules (resource_type, resource_id, weekday, start_time, end_time, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [resourceType, resourceId, weekday, startTime, endTime, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.delete('/resource-schedules/:id', staff, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM resource_schedules WHERE id = $1', [req.params.id]);
  res.status(204).end();
}));

router.get('/resource-leaves', staff, asyncHandler(async (req, res) => {
  const { resourceType, resourceId } = req.query;
  if (!resourceType || !resourceId) throw new ApiError(400, 'نوع المورد ومعرّفه مطلوبان');
  const { rows } = await pool.query(`SELECT * FROM resource_leaves WHERE resource_type = $1 AND resource_id = $2 ORDER BY starts_at DESC`, [resourceType, resourceId]);
  res.json(rows);
}));

router.post('/resource-leaves', staff, asyncHandler(async (req, res) => {
  const { resourceType, resourceId, startsAt, endsAt, reason } = req.body;
  if (!resourceType || !resourceId) throw new ApiError(400, 'نوع المورد ومعرّفه مطلوبان');
  if (!startsAt || !endsAt || new Date(endsAt) <= new Date(startsAt)) throw new ApiError(400, 'وقت بداية/نهاية الإجازة غير صحيح');
  const { rows } = await pool.query(
    `INSERT INTO resource_leaves (resource_type, resource_id, starts_at, ends_at, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [resourceType, resourceId, startsAt, endsAt, reason || null, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.delete('/resource-leaves/:id', staff, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM resource_leaves WHERE id = $1', [req.params.id]);
  res.status(204).end();
}));

module.exports = router;
