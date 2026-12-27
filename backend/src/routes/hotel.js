// الفندق والشقق المفروشة — التشغيل. كل تعديل يُسجَّل في سجل التدقيق؛ الصلاحيات الدقيقة تُفحص في
// الخدمات نفسها (تعتمد على محتوى الطلب)، وهنا الأدوار وملكية الصندوق فقط.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, requirePermission } = require('../middleware/auth');
const recovery = require('../services/recovery');
const customFields = require('../services/customFields');
const { getAttachments, mountAttachmentRoutes } = require('../services/tailoringAttachments');
const rooms = require('../services/hotelRooms');
const guests = require('../services/hotelGuests');
const bookings = require('../services/hotelBookings');
const folio = require('../services/hotelFolio');
const longStay = require('../services/hotelLongStay');
const audit = require('../services/hotelNightAudit');

const router = express.Router();
const desk = requireRole('admin', 'accountant', 'cashier'); // الاستقبال
const office = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');
const viewIdentity = requirePermission('view_guest_identity_info');

const log = (req, eventType, detail) => recovery.logSecurityEvent(pool, { eventType, userId: req.user.id, email: req.user.username, detail });

/** الكاشير يعمل على صندوقه فقط — القاعدة نفسها المطبَّقة في routes/pos.js. */
function ownCashbox(req, res, next) {
  const ids = [req.body?.cashierId, req.body?.deposit?.cashierId].filter(Boolean);
  if (req.user.role === 'cashier' && ids.some((id) => id !== req.user.cashierEntityId)) return next(new ApiError(403, 'لا يمكنك العمل إلا على صندوقك الخاص'));
  return next();
}
router.use(ownCashbox);

const read = (fn) => asyncHandler(async (req, res) => res.json(await fn(req)));
/** عملية كتابة: معاملة واحدة ثم سطر في سجل التدقيق. */
const write = (eventType, detail, fn, status = 200) => asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => fn(client, req));
  await log(req, eventType, detail(result, req));
  res.status(status).json(result);
});

// ---------- الإعدادات ----------
router.get('/settings', desk, read(() => rooms.getSettings(pool)));
router.put('/settings', adminOnly, write('hotel_settings_updated', () => 'تعديل إعدادات الفندق وسياسة الإلغاء', (c, req) => rooms.updateSettings(c, req.body)));

// ---------- الأنواع والغرف والبنود ----------
router.get('/room-types', desk, read(() => rooms.listRoomTypes(pool)));
router.post('/room-types', adminOnly, write('hotel_room_type_saved', (r) => `نوع غرفة جديد "${r.name}"`, (c, req) => rooms.saveRoomType(c, { ...req.body, id: null, changedBy: req.user.id }), 201));
router.put('/room-types/:id', adminOnly, write('hotel_room_type_saved', (r) => `تعديل نوع غرفة "${r.name}"`, (c, req) => rooms.saveRoomType(c, { ...req.body, id: req.params.id, changedBy: req.user.id })));

router.get('/charge-items', desk, read((req) => rooms.listChargeItems(pool, { kind: req.query.kind, activeOnly: req.query.activeOnly === 'true' })));
router.post('/charge-items', adminOnly, write('hotel_charge_item_saved', (r) => `بند فندقي جديد "${r.name}" (${r.kind})`, (c, req) => rooms.saveChargeItem(c, { ...req.body, id: null, changedBy: req.user.id }), 201));
router.put('/charge-items/:id', adminOnly, write('hotel_charge_item_saved', (r) => `تعديل بند فندقي "${r.name}"`, (c, req) => rooms.saveChargeItem(c, { ...req.body, id: req.params.id, changedBy: req.user.id })));

router.get('/rooms', desk, read((req) => rooms.listRooms(pool, { activeOnly: req.query.all !== 'true' })));
router.get('/rooms/available', desk, read((req) => rooms.findAvailableRooms(pool, req.query)));
router.get('/rooms/:id', desk, read(async (req) => ({
  ...(await rooms.getRoom(pool, req.params.id)), attachments: await getAttachments(pool, 'hotel_room', req.params.id), customFieldValues: await customFields.getValues(pool, 'hotel_room', req.params.id),
})));
const saveRoom = async (c, req, id) => {
  const room = await rooms.saveRoom(c, { ...req.body, id });
  if (req.body.customFieldValues) await customFields.setValues(c, 'hotel_room', room.id, req.body.customFieldValues);
  return room;
};
router.post('/rooms', adminOnly, write('hotel_room_saved', (r) => `غرفة جديدة ${r.room_no}`, (c, req) => saveRoom(c, req, null), 201));
router.put('/rooms/:id', adminOnly, write('hotel_room_saved', (r) => `تعديل غرفة ${r.room_no}`, (c, req) => saveRoom(c, req, req.params.id)));
router.post('/rooms/:id/block', office, write('hotel_room_blocked', (r, req) => `إيقاف غرفة ${req.body.from} - ${req.body.to}: ${req.body.reason}`, (c, req) => rooms.blockRoom(c, { ...req.body, roomId: req.params.id, createdBy: req.user.id }), 201));
router.delete('/blocks/:id', office, asyncHandler(async (req, res) => {
  await pool.query("DELETE FROM resource_leaves WHERE id = $1 AND resource_type = 'hotel_room'", [req.params.id]);
  await log(req, 'hotel_room_unblocked', 'إلغاء إيقاف غرفة');
  res.status(204).end();
}));
router.get('/availability', desk, read((req) => rooms.availabilityGrid(pool, req.query)));

// صور الغرف متاحة للاستقبال؛ صورة وثيقة النزيل خلف صلاحية الهوية قراءةً وكتابةً، وفتحها يُسجَّل.
mountAttachmentRoutes(router, '/rooms', 'hotel_room', adminOnly);
const attachmentFile = (docType) => read(async (req) => {
  const { rows } = await pool.query('SELECT id, file_name, file_data FROM tailoring_attachments WHERE id = $1 AND doc_type = $2 AND doc_id = $3', [req.params.attachmentId, docType, req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'المرفق غير موجود');
  if (docType === 'hotel_guest') await log(req, 'hotel_guest_identity_viewed', `فتح صورة وثيقة نزيل "${rows[0].file_name}"`);
  return rows[0];
});
router.get('/rooms/:id/attachments/:attachmentId', desk, attachmentFile('hotel_room'));

// ---------- قوائم أسعار الفندق (فوق price_lists العامة: مدى تاريخ/أيام أسبوع/أولوية) ----------
router.get('/rate-lists', desk, read(async () => {
  const { rows } = await pool.query(
    "SELECT * FROM price_lists WHERE is_active AND (valid_from IS NOT NULL OR valid_to IS NOT NULL OR weekdays IS NOT NULL OR id IN (SELECT rate_price_list_id FROM hotel_corporate_accounts) OR id IN (SELECT pli.price_list_id FROM price_list_items pli JOIN hotel_room_types t ON t.item_id = pli.item_id)) ORDER BY priority DESC, name");
  const { rows: prices } = await pool.query('SELECT pli.price_list_id, pli.price, t.id AS room_type_id, t.name AS room_type_name FROM price_list_items pli JOIN hotel_room_types t ON t.item_id = pli.item_id');
  return rows.map((l) => ({ ...l, prices: prices.filter((p) => p.price_list_id === l.id) }));
}));
router.post('/rate-lists', adminOnly, write('hotel_rate_list_saved', (r) => `حفظ قائمة أسعار غرف "${r.name}"`, async (c, req) => {
  const { id, name, type, validFrom, validTo, weekdays, priority, prices } = req.body;
  if (!name) throw new ApiError(400, 'اسم القائمة مطلوب');
  if (!['season', 'weekend', 'corporate'].includes(type)) throw new ApiError(400, 'نوع القائمة غير صحيح');
  if (type === 'season') {
    rooms.assertDate(validFrom, 'بداية الموسم'); rooms.assertDate(validTo, 'نهاية الموسم');
    if (validTo < validFrom) throw new ApiError(400, 'نهاية الموسم تسبق بدايته');
  }
  const days = Array.isArray(weekdays) ? [...new Set(weekdays.map(Number))].filter((d) => d >= 0 && d <= 6) : [];
  if (type === 'weekend' && days.length === 0) throw new ApiError(400, 'حدّد أيام عطلة نهاية الأسبوع — لا توجد أيام مفترضة');
  const values = [name, type === 'corporate' ? 'customer_specific' : 'other', validFrom || null, validTo || null, days.length ? JSON.stringify(days) : null, Number(priority) || 0];
  const { rows } = id
    ? await c.query('UPDATE price_lists SET name=$1, kind=$2, valid_from=$3, valid_to=$4, weekdays=$5, priority=$6 WHERE id=$7 AND NOT is_default RETURNING *', [...values, id])
    : await c.query('INSERT INTO price_lists (name, kind, valid_from, valid_to, weekdays, priority) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', values);
  if (!rows[0]) throw new ApiError(404, 'القائمة غير موجودة');
  for (const p of prices || []) {
    const { rows: t } = await c.query('SELECT item_id FROM hotel_room_types WHERE id = $1', [p.roomTypeId]);
    if (!t[0]) throw new ApiError(400, 'نوع غرفة غير موجود');
    await c.query('DELETE FROM price_list_items WHERE price_list_id = $1 AND item_id = $2', [rows[0].id, t[0].item_id]);
    if (p.price != null && p.price !== '') await c.query('INSERT INTO price_list_items (price_list_id, item_id, min_qty, price) VALUES ($1,$2,0,$3)', [rows[0].id, t[0].item_id, rooms.nonNegative(p.price, 'السعر')]);
  }
  return rows[0];
}, 201));
router.get('/quote', desk, read((req) => {
  rooms.assertDate(req.query.arrivalDate, 'تاريخ الوصول'); rooms.assertDate(req.query.departureDate, 'تاريخ المغادرة');
  return bookings.quoteNights(pool, req.query);
}));

// ---------- النزلاء ----------
router.get('/guests', desk, read((req) => guests.listGuests(pool, req.user, { query: req.query.query })));
router.get('/guests/:id', desk, read(async (req) => {
  const guest = await guests.redactGuestIdentity(pool, req.user, await guests.getGuestRow(pool, req.params.id));
  if (guest.hasIdentity && !guest.identityHidden) await log(req, 'hotel_guest_identity_viewed', `عرض بيانات هوية النزيل "${guest.name}"`);
  return {
    ...guest, stays: await guests.getStayHistory(pool, req.params.id), customFieldValues: await customFields.getValues(pool, 'hotel_guest', req.params.id),
    attachments: guest.identityHidden ? [] : await getAttachments(pool, 'hotel_guest', req.params.id),
  };
}));
const saveGuest = async (c, req, guest) => {
  if (req.body.customFieldValues) await customFields.setValues(c, 'hotel_guest', guest.id, req.body.customFieldValues);
  return guests.redactGuestIdentity(c, req.user, guest);
};
router.post('/guests', desk, write('hotel_guest_saved', (r) => `نزيل جديد "${r.name}"`, async (c, req) => saveGuest(c, req, await guests.createGuest(c, req.body)), 201));
router.put('/guests/:id', desk, write('hotel_guest_saved', (r) => `تعديل بيانات النزيل "${r.name}"`, async (c, req) => saveGuest(c, req, await guests.updateGuest(c, req.user, req.params.id, req.body))));
router.post('/guests/:id/blacklist', office, write('hotel_guest_blacklist', (r, req) => `${req.body.blacklisted ? 'حظر' : 'رفع حظر'} النزيل "${r.name}": ${req.body.reason}`,
  async (c, req) => guests.redactGuestIdentity(c, req.user, await guests.setBlacklist(c, { id: req.params.id, ...req.body, userId: req.user.id }))));
mountAttachmentRoutes(router, '/guests', 'hotel_guest', viewIdentity);
router.get('/guests/:id/attachments/:attachmentId', viewIdentity, attachmentFile('hotel_guest'));

router.get('/companies', desk, read(() => guests.listCompanies(pool)));
router.post('/companies', adminOnly, write('hotel_company_saved', (r) => `حفظ اتفاقية شركة "${r.name}"`, (c, req) => guests.saveCompany(c, req.body), 201));

// ---------- الحجوزات والإقامات ----------
router.post('/bookings', desk, write('hotel_booking_created', (r) => `حجز ${r.booking_no} (${r.stays.length} غرفة)`, async (c, req) => {
  const booking = await bookings.createBooking(c, req.body, req.user);
  if (req.body.customFieldValues) await customFields.setValues(c, 'hotel_booking', booking.id, req.body.customFieldValues);
  return booking;
}, 201));
router.get('/stays', desk, read((req) => bookings.listStays(pool, req.query)));
router.get('/stays/:id', desk, read((req) => bookings.getStayDetail(pool, req.params.id)));
const stayAction = (path, eventType, label, fn) => router.post(`/stays/:id/${path}`, desk, write(eventType, (r, req) => `${label} — ${(r.stay || r).booking_no} غرفة ${(r.stay || r).room_no}${req.body.reason ? ' — ' + req.body.reason : ''}`,
  (c, req) => fn(c, { ...req.body, stayId: req.params.id, user: req.user })));
stayAction('dates', 'hotel_stay_dates_changed', 'تعديل تواريخ إقامة', bookings.changeDates);
stayAction('rates', 'hotel_rate_overridden', 'تعديل سعر ليالٍ يدوياً', bookings.overrideRates);
stayAction('move', 'hotel_room_moved', 'نقل غرفة', bookings.moveRoom);
stayAction('check-in', 'hotel_check_in', 'تسجيل دخول', bookings.checkIn);
stayAction('check-out', 'hotel_check_out', 'تسجيل مغادرة', bookings.checkOut);
stayAction('cancel', 'hotel_booking_cancelled', 'إلغاء حجز', (c, a) => bookings.endBeforeArrival(c, { ...a, kind: 'cancel' }));
stayAction('no-show', 'hotel_no_show', 'عدم حضور', (c, a) => bookings.endBeforeArrival(c, { ...a, kind: 'no_show' }));

// ---------- حساب النزيل ----------
const chargeDetail = (label) => (r) => `${label}: ${r.description} (${r.total_amount})`;
router.post('/stays/:id/charges', desk, write('hotel_charge_added', chargeDetail('تحميل على حساب نزيل'), (c, req) => folio.addServiceCharge(c, { ...req.body, stayId: req.params.id, user: req.user }), 201));
router.post('/stays/:id/utilities', desk, write('hotel_charge_added', chargeDetail('رسم مرافق'), (c, req) => folio.addUtilityCharge(c, { ...req.body, stayId: req.params.id, user: req.user }), 201));
router.post('/charges/:id/discount', desk, write('hotel_discount_added', (r) => `${r.description} (${r.total_amount}) — ${r.reason}`, (c, req) => folio.addDiscount(c, { ...req.body, chargeId: req.params.id, user: req.user }), 201));
router.post('/charges/:id/void', desk, write('hotel_charge_voided', (r, req) => `إلغاء بند من حساب نزيل — ${req.body.reason}`, (c, req) => folio.voidCharge(c, { ...req.body, chargeId: req.params.id, user: req.user })));
router.post('/charges/:id/move', desk, write('hotel_charge_moved', (r) => `نقل بند إلى الحساب ${r.folio_no}`, (c, req) => folio.moveCharge(c, { chargeId: req.params.id, toFolioId: req.body.toFolioId })));
router.get('/folios', desk, read((req) => folio.listFolios(pool, req.query)));
router.get('/folios/:id', desk, read((req) => folio.folioSummary(pool, req.params.id)));
router.post('/folios/:id/payments', desk, write('hotel_payment_received', (r, req) => `استلام ${req.body.amount} على حساب نزيل`, (c, req) => folio.payFolio(c, { ...req.body, folioId: req.params.id, user: req.user }), 201));
router.post('/folios/:id/invoice', desk, write('hotel_invoice_issued', (r) => `فاتورة إقامة #${r.number} (${r.total})`, async (c, req) => {
  const invoice = await folio.issueInvoice(c, { ...req.body, folioIds: [req.params.id], user: req.user });
  if (!invoice) throw new ApiError(400, 'لا توجد بنود غير مفوترة');
  return invoice;
}, 201));
router.post('/folios/:id/close', desk, write('hotel_folio_closed', (r) => (r.status === 'transferred' ? `تحويل رصيد ${r.transferredAmount} لحساب آجل` : 'إغلاق حساب نزيل'), async (c, req) => {
  const f = await folio.getOpenFolio(c, req.params.id);
  // حساب إقامة قائمة يُغلَق بالمغادرة وحدها، وإلا بقي النزيل بلا حساب تُرحَّل عليه ليلته.
  const { rows } = await c.query("SELECT 1 FROM hotel_stays WHERE status IN ('confirmed','checked_in') AND ((id = $1) OR ($1 IS NULL AND booking_id = $2)) LIMIT 1", [f.stay_id, f.booking_id]);
  if (rows[0]) throw new ApiError(409, 'على الحساب إقامة قائمة — يُغلَق بعد المغادرة');
  return folio.closeFolio(c, { ...req.body, folioId: req.params.id, user: req.user });
}));
router.post('/folios/consolidated-invoice', office, write('hotel_invoice_issued', (r) => `فاتورة مجمّعة لشركة #${r.number} (${r.total})`, (c, req) => folio.consolidatedInvoice(c, { ...req.body, user: req.user }), 201));
router.get('/invoices/:id/print', desk, read((req) => folio.invoicePrintData(pool, req.params.id)));
router.post('/invoices/:id/credit-note', office, write('hotel_credit_note_issued', (r) => `إشعار دائن #${r.number} على فاتورة إقامة #${r.original_invoice_number} (${r.total})`, (c, req) => folio.creditInvoice(c, { ...req.body, invoiceId: req.params.id, user: req.user }), 201));

// ---------- العقد الشهري ----------
router.put('/monthly-runs/:id', desk, write('hotel_rate_overridden', (r, req) => `تعديل دفعة شهرية إلى ${r.amount} — ${req.body.reason}`, (c, req) => longStay.adjustRun(c, { ...req.body, runId: req.params.id, user: req.user })));
router.post('/monthly-runs/:id/approve', desk, write('hotel_invoice_issued', (r) => `فاتورة إيجار شهري #${r.number} (${r.total})`, (c, req) => longStay.approveRun(c, { ...req.body, runId: req.params.id, user: req.user }), 201));
router.get('/monthly-runs', desk, read(async () => (await pool.query(
  `SELECT rr.*, s.id AS stay_id, s.status AS stay_status, r.room_no, g.name AS guest_name, b.booking_no, i.number AS invoice_number
   FROM recurring_contract_runs rr JOIN hotel_stays s ON s.recurring_contract_id = rr.contract_id JOIN hotel_rooms r ON r.id = s.room_id
   JOIN subledger_entities g ON g.id = s.guest_entity_id JOIN hotel_bookings b ON b.id = s.booking_id LEFT JOIN pos_invoices i ON i.id = rr.invoice_id
   WHERE rr.status != 'cancelled' ORDER BY rr.due_date, r.room_no`)).rows));
router.get('/utility-types', desk, read(async () => (await pool.query('SELECT id, code, name, billing_mode, unit_price, tax_treatment FROM utility_charge_types WHERE is_active ORDER BY name')).rows));

// ---------- التدبير الفندقي ----------
router.get('/housekeeping/tasks', desk, read(async (req) => rooms.listTasks(pool, { date: req.query.date || (await rooms.getSettings(pool)).businessDate, floor: req.query.floor })));
router.post('/housekeeping/tasks', desk, write('hotel_housekeeping_tasks', (r) => `توزيع قائمة تنظيف (${r.length} غرفة)`, async (c, req) => rooms.generateTasks(c, { date: (await rooms.getSettings(c)).businessDate, ...req.body })));
router.post('/rooms/:id/housekeeping', desk, write('hotel_room_status', (r) => `حالة تنظيف الغرفة ${r.room_no}: ${r.hk_status}`, (c, req) => rooms.setHousekeepingStatus(c, { ...req.body, roomId: req.params.id, userId: req.user.id })));
router.get('/housekeeping/staff', desk, read(async () => (await pool.query("SELECT e.id, e.name FROM subledger_entities e JOIN accounts a ON a.id = e.control_account_id WHERE a.code = '1500' AND e.is_active ORDER BY e.name")).rows));

router.get('/maintenance', desk, read((req) => rooms.listMaintenance(pool, { openOnly: req.query.openOnly === 'true' })));
router.post('/rooms/:id/maintenance', desk, write('hotel_maintenance_created', (r) => `طلب صيانة غرفة ${r.doc_no}: ${r.note}`, (c, req) => rooms.createMaintenance(c, { ...req.body, roomId: req.params.id, userId: req.user.id }), 201));

router.get('/incidents', desk, read(async () => (await pool.query(
  `SELECT i.*, r.room_no, g.name AS guest_name FROM hotel_incidents i JOIN hotel_rooms r ON r.id = i.room_id LEFT JOIN hotel_stays s ON s.id = i.stay_id LEFT JOIN subledger_entities g ON g.id = s.guest_entity_id ORDER BY i.created_at DESC LIMIT 500`)).rows));
router.post('/incidents', desk, write('hotel_incident', (r) => `تسجيل ${r.kind}: ${r.description}`, async (c, req) => {
  const { kind, roomId, stayId, description, estimatedValue } = req.body;
  if (!['lost', 'found', 'damage'].includes(kind) || !description) throw new ApiError(400, 'النوع والوصف مطلوبان');
  await rooms.getRoom(c, roomId);
  const { rows } = await c.query('INSERT INTO hotel_incidents (kind, room_id, stay_id, description, estimated_value, incident_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [kind, roomId, stayId || null, description, estimatedValue || null, (await rooms.getSettings(c)).businessDate, req.user.id]);
  return rows[0];
}, 201));
router.post('/incidents/:id/resolve', desk, write('hotel_incident', (r) => `إغلاق بلاغ: ${r.resolution}`, async (c, req) => {
  if (!req.body.resolution) throw new ApiError(400, 'اكتب ما تم');
  const { rows } = await c.query("UPDATE hotel_incidents SET status='resolved', resolution=$1 WHERE id=$2 RETURNING *", [req.body.resolution, req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'البلاغ غير موجود');
  return rows[0];
}));

// ---------- التدقيق الليلي ----------
router.get('/night-audit', desk, read(async () => ({ preview: await audit.preview(pool), audits: await audit.listAudits(pool) })));
router.post('/night-audit', desk, write('hotel_night_audit', (r) => `إقفال اليوم الفندقي ${r.closedDate} — ${r.report.roomsSold} غرفة`, (c, req) => audit.run(c, { acknowledge: req.body.acknowledge, user: req.user })));

module.exports = router;
