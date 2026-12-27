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

// إقامات الفندق صفوف في الجدول نفسه (services/hotelBookings.js) لكن تواريخها وغرفتها وحالتها يجب أن
// تتغيّر مع سعر الليالي وحساب النزيل معاً — فتُعدَّل من شاشات الفندق فقط.
const notHotelManaged = asyncHandler(async (req, res, next) => {
  const { rows } = await pool.query("SELECT 1 FROM appointments WHERE id = $1 AND resource_type = 'hotel_room'", [req.params.id]);
  if (rows[0]) throw new ApiError(409, 'هذا حجز غرفة فندقية — عدّله من شاشة حجوزات الفندق');
  next();
});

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

router.put('/:id', staff, notHotelManaged, asyncHandler(async (req, res) => {
  const { resourceId, startsAt, endsAt, status, note, allowConflict } = req.body;
  const result = await withTransaction((client) => appt.updateAppointment(client, req.params.id, { resourceId, startsAt, endsAt, status, note, allowConflict }));
  await recovery.logSecurityEvent(pool, { eventType: 'appointment_updated', userId: req.user.id, email: req.user.username, detail: `تعديل موعد` });
  res.json(result);
}));

router.delete('/:id', staff, notHotelManaged, asyncHandler(async (req, res) => {
  await pool.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [req.params.id]);
  await recovery.logSecurityEvent(pool, { eventType: 'appointment_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء موعد` });
  res.status(204).end();
}));

// بنود الخدمات المرتبطة بالموعد (أصناف حقيقية بكمية وسعر) — تُستخدم فقط لبناء الفاتورة عند
// "تحويل لفاتورة" أدناه، نفس شكل sales_order_lines/sales_quote_lines الموجود أصلاً في الدورة
// المستندية للعملاء، بدل إبقاء appointment_type نصاً حراً بلا أي صنف فعلي قابل للفوترة.
router.get('/:id/services', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.*, i.name AS item_name, i.taxable, e.name AS staff_name
     FROM appointment_services s JOIN items i ON i.id = s.item_id LEFT JOIN subledger_entities e ON e.id = s.staff_entity_id
     WHERE s.appointment_id = $1 ORDER BY s.created_at`,
    [req.params.id]
  );
  res.json(rows);
}));

router.post('/:id/services', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { itemId, qty, unitPrice, staffEntityId } = req.body;
  const { rows: apptRows } = await pool.query('SELECT invoice_id FROM appointments WHERE id = $1', [id]);
  if (!apptRows[0]) throw new ApiError(404, 'الموعد غير موجود');
  if (apptRows[0].invoice_id) throw new ApiError(409, 'تمت فوترة هذا الموعد مسبقاً — لا يمكن تعديل بنوده');
  if (!itemId) throw new ApiError(400, 'الصنف/الخدمة مطلوب');
  if (!(Number(qty) > 0)) throw new ApiError(400, 'الكمية يجب أن تكون أكبر من صفر');
  const { rows: itemRows } = await pool.query('SELECT price FROM items WHERE id = $1', [itemId]);
  if (!itemRows[0]) throw new ApiError(400, 'صنف غير موجود');
  const effectiveUnitPrice = unitPrice != null && unitPrice !== '' ? Number(unitPrice) : Number(itemRows[0].price);
  const { rows } = await pool.query(
    `INSERT INTO appointment_services (appointment_id, item_id, qty, unit_price, staff_entity_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [id, itemId, Number(qty), effectiveUnitPrice, staffEntityId || null]
  );
  res.status(201).json(rows[0]);
}));

router.delete('/:id/services/:lineId', staff, asyncHandler(async (req, res) => {
  const { id, lineId } = req.params;
  const { rows: apptRows } = await pool.query('SELECT invoice_id FROM appointments WHERE id = $1', [id]);
  if (apptRows[0]?.invoice_id) throw new ApiError(409, 'تمت فوترة هذا الموعد مسبقاً — لا يمكن تعديل بنوده');
  await pool.query('DELETE FROM appointment_services WHERE id = $1 AND appointment_id = $2', [lineId, id]);
  res.status(204).end();
}));

/** تحويل الموعد لفاتورة بنقرة واحدة (طلب I، البند 4) — يبني مصفوفة items التي يتوقّعها
 * performCheckout مباشرة من appointment_services بدل ترك الكاشير يُعيد كتابة كل شيء يدوياً في
 * نقطة البيع. كل بند يحمل staffEntityId الخاص به (الموظفة المنفّذة لذلك البند تحديداً)، أو
 * موظفة الموعد نفسه (resource_id) إن لم يُحدَّد بند بموظفة مختلفة — نفس آلية العمولة/الإكرامية
 * لكل سطر المبنية أصلاً في services/posCheckout.js (طلب I، المرحلة 1). يُسوَّى أي عربون مسجَّل
 * على هذا الموعد (ref_type='appointment') بنفس الآلية العامة التي تستخدمها فوترة أمر العمل
 * المباشرة في routes/workOrders.js — وبنفس الشرط (آجل فقط، لأن الفاتورة النقدية لا تمسّ 1100).
 * يُمنع التحويل مرتين لنفس الموعد عبر appointments.invoice_id. */
router.post('/:id/invoice', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cashierId, warehouseId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: apptRows } = await client.query('SELECT * FROM appointments WHERE id = $1', [id]);
    const appointment = apptRows[0];
    if (!appointment) throw new ApiError(404, 'الموعد غير موجود');
    if (appointment.invoice_id) throw new ApiError(409, 'تمت فوترة هذا الموعد مسبقاً');
    if (appointment.status === 'cancelled') throw new ApiError(409, 'لا يمكن فوترة موعد ملغى');
    const effectivePayMethod = payMethod || 'credit_customer';
    if (effectivePayMethod === 'credit_customer' && !appointment.customer_entity_id) {
      throw new ApiError(400, 'الموعد بلا عميلة محدَّدة — لا يمكن الفوترة الآجلة');
    }
    const { rows: lineRows } = await client.query('SELECT * FROM appointment_services WHERE appointment_id = $1', [id]);
    if (lineRows.length === 0) throw new ApiError(400, 'أضف خدمة واحدة على الأقل قبل الفوترة');
    const defaultStaffEntityId = appointment.resource_type === 'employee' ? appointment.resource_id : null;
    const items = lineRows.map((l) => ({
      itemId: l.item_id, qty: Number(l.qty), unitPriceOverride: Number(l.unit_price),
      staffEntityId: l.staff_entity_id || defaultStaffEntityId || undefined,
    }));

    const invoice = await performCheckout(client, req.user, {
      cashierId, warehouseId, payMethod: effectivePayMethod, payEntityId, payMethodLabel,
      customerId: appointment.customer_entity_id, isFullTaxInvoice, items,
    });

    let depositSettlement = null;
    if (effectivePayMethod === 'credit_customer') {
      depositSettlement = await settleAdvanceDeposit(client, {
        refType: 'appointment', refId: id, invoiceId: invoice.id, invoiceTotal: invoice.total, createdBy: req.user.id,
      });
    }
    await client.query("UPDATE appointments SET invoice_id = $1, status = 'completed' WHERE id = $2", [invoice.id, id]);
    return { ...invoice, depositSettled: depositSettlement?.settledTotal || 0 };
  });
  await recovery.logSecurityEvent(pool, { eventType: 'appointment_invoiced', userId: req.user.id, email: req.user.username, detail: `تحويل موعد لفاتورة (${result.total})` });
  res.status(201).json(result);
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
