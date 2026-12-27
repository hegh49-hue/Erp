// تقارير الفندق — JSON فقط؛ Excel/PDF عبر js/export.js كبقية التقارير. كل تقرير مدة يقبل periodId
// (السنة المالية) أو from/to عبر resolveRangeFromQuery. كل الإيرادات صافية من الضريبة والخصم.
// أعمار الديون وكشف الحساب العامّان (reportsCustomers.js) يشملان نزلاء وشركات الفندق تلقائياً.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { round2 } = require('../services/money');
const { resolveRangeFromQuery, resolveAsOfFromQuery } = require('../services/reportRanges');
const { getSubledgerBalances } = require('../services/reportsCommon');
const { addDays, nightsBetween, getSettings, listRooms, assertDate } = require('../services/hotelRooms');
const { listFolios, CENT } = require('../services/hotelFolio');
const { redactGuestIdentity, getStayHistory, getGuestRow } = require('../services/hotelGuests');
const recovery = require('../services/recovery');

const router = express.Router();
// الاطّلاع على أي تقرير فندقي يُسجَّل (بيانات نزلاء) — بعد نجاحه فقط.
router.use((req, res, next) => {
  res.on('finish', () => {
    if (res.statusCode < 400) recovery.logSecurityEvent(pool, { eventType: 'hotel_report_viewed', userId: req.user.id, email: req.user.username, detail: `عرض تقرير فندقي ${req.path}` }).catch((err) => console.error('hotel report audit log:', err));
  });
  next();
});

async function range(req) {
  const { from, to } = await resolveRangeFromQuery(req.query);
  if (!from || !to) throw new ApiError(400, 'النطاق الزمني (from/to) مطلوب');
  return [assertDate(from, 'من تاريخ'), assertDate(to, 'إلى تاريخ')];
}
const rowsOf = async (sql, params) => (await pool.query(sql, params)).rows;
const ratio = (a, b, scale = 1) => (b > 0 ? round2((a / b) * scale) : null);

// بند فعلي ساري الأثر على الإيراد، مع نوع البند الأصلي للخصم (p) ليُطرح من فئته الصحيحة.
// الإشعار الدائن يُطرح بتاريخه في تقارير الإيراد حتى تطابق حسابات 43xx.
const REVENUE_FROM = `FROM (
    SELECT c.*, c.charge_date AS eff_date, 1 AS sgn FROM hotel_folio_charges c WHERE c.voided_at IS NULL AND c.kind != 'pos'
    UNION ALL
    SELECT c.*, cn.business_date, -1 FROM hotel_folio_charges c JOIN pos_invoices cn ON cn.id = c.credit_note_id WHERE c.kind != 'pos'
  ) c LEFT JOIN hotel_folio_charges p ON p.id = c.discount_of_charge_id`;

// 1) الإشغال وADR وRevPAR يومياً. المباع = غرفة رُحِّلت ليلتها؛ المشغول يشمل العقود الشهرية.
// المقام = كل الغرف الفعّالة (من لقطة التدقيق لليوم المُقفل)، ويُعرَض خارج الخدمة مستقلاً.
router.get('/occupancy', asyncHandler(async (req, res) => {
  const [from, to] = await range(req);
  if (nightsBetween(from, addDays(to, 1)).length > 400) throw new ApiError(400, 'المدى أطول من سنة');
  const { businessDate } = await getSettings(pool);
  const live = await listRooms(pool);
  const audits = new Map((await rowsOf('SELECT * FROM hotel_night_audits WHERE business_date >= $1 AND business_date <= $2', [from, to])).map((a) => [a.business_date, a]));
  const revenue = new Map((await rowsOf(
    `SELECT c.eff_date AS d, COUNT(DISTINCT CASE WHEN c.kind = 'room' AND c.sgn = 1 THEN c.stay_id END) AS sold, SUM(c.sgn * c.net_amount) AS net
     ${REVENUE_FROM} WHERE COALESCE(p.kind, c.kind) = 'room' AND c.eff_date >= $1 AND c.eff_date <= $2 GROUP BY c.eff_date`, [from, to])).map((r) => [r.d, r]));
  const stays = await rowsOf("SELECT arrival_date, departure_date, status FROM hotel_stays WHERE status IN ('checked_in','checked_out') AND arrival_date <= $2 AND (departure_date > $1 OR status = 'checked_in')", [from, to]);
  // الأيام السابقة لبدء التشغيل لا تُحسب، وإلا خفّضت متوسطات الفترة بغرف لم تكن معروضة.
  const [{ start }] = await rowsOf("SELECT MIN(d) AS start FROM (SELECT MIN(business_date) AS d FROM hotel_night_audits UNION ALL SELECT MIN(arrival_date) FROM hotel_stays WHERE status IN ('checked_in','checked_out'))");
  const days = [];
  for (const date of start ? nightsBetween(from > start ? from : start, addDays(to, 1)) : []) {
    if (date > businessDate) break;
    const audit = audits.get(date);
    const total = audit ? audit.rooms_total : live.length;
    const occupied = audit ? audit.rooms_occupied : stays.filter((s) => s.arrival_date <= date && (s.departure_date > date || s.status === 'checked_in')).length;
    const sold = Number(revenue.get(date)?.sold || 0);
    const net = round2(revenue.get(date)?.net || 0);
    days.push({
      date, closed: !!audit, rooms_total: total, rooms_out_of_service: audit ? audit.rooms_out_of_service : live.filter((r) => r.op_status === 'out_of_service').length,
      rooms_occupied: occupied, rooms_sold: sold, occupancy_percent: ratio(occupied, total, 100), room_revenue: net, adr: ratio(net, sold), revpar: ratio(net, total),
    });
  }
  const sum = (k) => round2(days.reduce((s, d) => s + d[k], 0));
  const t = { rooms_total: sum('rooms_total'), rooms_occupied: sum('rooms_occupied'), rooms_sold: sum('rooms_sold'), room_revenue: sum('room_revenue') };
  res.json({ rows: days, totals: { ...t, occupancy_percent: ratio(t.rooms_occupied, t.rooms_total, 100), adr: ratio(t.room_revenue, t.rooms_sold), revpar: ratio(t.room_revenue, t.rooms_total) } });
}));

// 2) الإيراد بحسب نوع الغرفة / المصدر / الشركة.
router.get('/revenue', asyncHandler(async (req, res) => {
  const [from, to] = await range(req);
  const groups = { roomType: 't.name', source: 'COALESCE(b.external_channel, b.source)', company: "COALESCE(co.name, 'أفراد')" };
  const expr = groups[req.query.groupBy || 'roomType'];
  if (!expr) throw new ApiError(400, 'طريقة التجميع غير صحيحة');
  const rows = await rowsOf(
    `SELECT ${expr} AS label, COUNT(DISTINCT CASE WHEN c.kind = 'room' AND c.sgn = 1 THEN c.stay_id || c.charge_date END) AS nights,
       SUM(CASE WHEN COALESCE(p.kind, c.kind) IN ('room','monthly') THEN c.sgn * c.net_amount ELSE 0 END) AS room_revenue,
       SUM(CASE WHEN COALESCE(p.kind, c.kind) NOT IN ('room','monthly','fee') THEN c.sgn * c.net_amount ELSE 0 END) AS other_revenue,
       SUM(CASE WHEN COALESCE(p.kind, c.kind) = 'fee' THEN c.sgn * c.net_amount ELSE 0 END) AS fees
     ${REVENUE_FROM} JOIN hotel_stays s ON s.id = c.stay_id JOIN hotel_room_types t ON t.id = s.room_type_id JOIN hotel_bookings b ON b.id = s.booking_id
     LEFT JOIN subledger_entities co ON co.id = b.company_entity_id
     WHERE c.eff_date >= $1 AND c.eff_date <= $2 GROUP BY label ORDER BY room_revenue DESC`, [from, to]
  );
  res.json(rows.map((r) => ({ ...r, room_revenue: round2(r.room_revenue), other_revenue: round2(r.other_revenue), fees: round2(r.fees), total: round2(Number(r.room_revenue) + Number(r.other_revenue)) })));
}));

const STAY_ROWS = `SELECT s.id, s.arrival_date, s.departure_date, s.status, s.status_date, s.status_reason, s.guests_count, s.rate_mode, r.room_no, t.name AS room_type_name, g.id AS guest_id, g.name, g.extra->>'phone' AS phone, b.booking_no, b.source, co.name AS company_name
  FROM hotel_stays s JOIN hotel_rooms r ON r.id = s.room_id JOIN hotel_room_types t ON t.id = s.room_type_id JOIN subledger_entities g ON g.id = s.guest_entity_id
  JOIN hotel_bookings b ON b.id = s.booking_id LEFT JOIN subledger_entities co ON co.id = b.company_entity_id`;

// 3) وصول ومغادرة يوم (افتراضياً اليوم الفندقي المفتوح).
router.get('/arrivals-departures', asyncHandler(async (req, res) => {
  const date = req.query.date ? assertDate(req.query.date, 'التاريخ') : (await getSettings(pool)).businessDate;
  const arrivals = await rowsOf(`${STAY_ROWS} WHERE s.arrival_date = $1 AND s.status IN ('confirmed','checked_in','checked_out') ORDER BY r.room_no`, [date]);
  const departures = await rowsOf(`${STAY_ROWS} WHERE s.departure_date = $1 AND s.status IN ('checked_in','checked_out') ORDER BY r.room_no`, [date]);
  res.json({ date, rows: [...arrivals.map((r) => ({ ...r, movement: 'وصول' })), ...departures.map((r) => ({ ...r, movement: 'مغادرة' }))] });
}));

// 4) النزلاء الحاليون. رقم الوثيقة لمن يملك صلاحيته فقط.
router.get('/in-house', asyncHandler(async (req, res) => {
  const rows = await rowsOf(`${STAY_ROWS.replace('SELECT s.id,', 'SELECT hg.nationality, hg.id_type, hg.id_number, hg.birth_date, s.id,')} JOIN hotel_guests hg ON hg.customer_entity_id = g.id WHERE s.status = 'checked_in' ORDER BY r.room_no`);
  res.json(await redactGuestIdentity(pool, req.user, rows));
}));

// 5) الحسابات المفتوحة.
router.get('/open-folios', asyncHandler(async (req, res) => {
  const rows = await listFolios(pool, { status: 'open' });
  res.json(rows.filter((f) => f.chargesTotal || f.depositHeld).map((f) => ({ id: f.id, folio_no: f.folio_no, booking_no: f.booking_no, payer_name: f.payer_name, payer_type: f.payer_type, room_no: f.room_no, charges: f.chargesTotal, unbilled: f.unbilled, invoice_due: f.invoiceDue, deposit: f.depositHeld, balance: f.balance })));
}));

// 6) الملغاة وعدم الحضور، مع ما رُدَّ واحتُجز من العربون.
router.get('/cancellations', asyncHandler(async (req, res) => {
  const [from, to] = await range(req);
  const rows = await rowsOf(
    `SELECT x.*, COALESCE(d.refunded, 0) AS refunded, COALESCE(d.forfeited, 0) AS forfeited FROM (${STAY_ROWS}) x
     LEFT JOIN (SELECT f.stay_id, SUM(dc.refund_amount) AS refunded, SUM(dc.forfeited_amount) AS forfeited FROM hotel_folios f JOIN deposits dp ON dp.ref_type = 'hotel_folio' AND dp.ref_id = f.id JOIN deposit_cancellations dc ON dc.deposit_id = dp.id GROUP BY f.stay_id) d ON d.stay_id = x.id
     WHERE x.status IN ('cancelled','no_show') AND x.status_date >= $1 AND x.status_date <= $2 ORDER BY x.status_date DESC`, [from, to]
  );
  res.json(rows.map((r) => ({ ...r, refunded: Number(r.refunded), forfeited: Number(r.forfeited) })));
}));

// 7) حالة الغرف والتنظيف، و8) سجل التنظيف بمن ومتى.
router.get('/room-status', asyncHandler(async (req, res) => res.json(await listRooms(pool))));
router.get('/housekeeping-log', asyncHandler(async (req, res) => {
  const [from, to] = await range(req);
  res.json(await rowsOf(
    `SELECT k.task_date, k.status, k.done_at, k.inspected_at, k.note, r.room_no, r.floor, e.name AS employee_name, ud.full_name AS done_by_name, ui.full_name AS inspected_by_name
     FROM hotel_housekeeping_tasks k JOIN hotel_rooms r ON r.id = k.room_id LEFT JOIN subledger_entities e ON e.id = k.employee_entity_id LEFT JOIN users ud ON ud.id = k.done_by LEFT JOIN users ui ON ui.id = k.inspected_by
     WHERE k.task_date >= $1 AND k.task_date <= $2 ORDER BY k.task_date DESC, r.floor, r.room_no`, [from, to]));
}));

// 9) إيراد الخدمات الإضافية، ومنها مبيعات الكاشير المحمَّلة على الغرف (إيرادها على 4000).
router.get('/services', asyncHandler(async (req, res) => {
  const [from, to] = await range(req);
  const rows = await rowsOf(
    `SELECT i.name AS label, SUM(CASE WHEN c.discount_of_charge_id IS NULL THEN c.sgn * c.qty ELSE 0 END) AS qty, SUM(c.sgn * c.net_amount) AS net, SUM(c.sgn * c.vat_amount) AS vat, SUM(c.sgn * c.total_amount) AS total
     ${REVENUE_FROM} JOIN items i ON i.id = c.item_id WHERE COALESCE(p.kind, c.kind) IN ('addon','service','utility','damage') AND c.eff_date >= $1 AND c.eff_date <= $2 GROUP BY i.name
     UNION ALL SELECT 'مبيعات الكاشير المحمَّلة على الغرف', COUNT(*), SUM(net_amount), SUM(vat_amount), SUM(total_amount) FROM hotel_folio_charges WHERE kind = 'pos' AND charge_date >= $1 AND charge_date <= $2 HAVING COUNT(*) > 0
     ORDER BY total DESC`, [from, to]
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), net: round2(r.net), vat: round2(r.vat), total: round2(r.total) })));
}));

// 10) المتأخرات: فواتير الفندق المتبقي عليها رصيد بعد استحقاقها.
router.get('/overdue', asyncHandler(async (req, res) => {
  const asOf = (await resolveAsOfFromQuery(req.query)) || new Date().toISOString().slice(0, 10);
  const rows = await rowsOf(
    `SELECT inv.id, inv.number, inv.business_date, inv.due_date, inv.total, e.name AS customer_name, e.code AS customer_code,
       inv.total - COALESCE((SELECT SUM(cn.total) FROM pos_invoices cn WHERE cn.original_invoice_id = inv.id AND cn.doc_type = 'credit_note'),0)
         - COALESCE((SELECT SUM(a.allocated_amount) FROM customer_receipt_allocations a WHERE a.invoice_id = inv.id),0) AS remaining,
       CAST(julianday($1) - julianday(COALESCE(inv.due_date, inv.business_date)) AS INTEGER) AS days_overdue
     FROM pos_invoices inv JOIN subledger_entities e ON e.id = inv.customer_id
     WHERE inv.doc_type = 'sale' AND inv.id IN (SELECT invoice_id FROM hotel_folio_charges) AND COALESCE(inv.due_date, inv.business_date) < $1 ORDER BY days_overdue DESC`, [asOf]
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total), remaining: round2(r.remaining) })).filter((r) => r.remaining > CENT));
}));

// 11) تاريخ النزيل.
router.get('/guest-history', asyncHandler(async (req, res) => {
  if (!req.query.guestId) throw new ApiError(400, 'اختر النزيل');
  await getGuestRow(pool, req.query.guestId);
  const stays = await getStayHistory(pool, req.query.guestId);
  for (const s of stays) {
    const [t] = await rowsOf('SELECT COALESCE(SUM(total_amount),0) AS total FROM hotel_folio_charges WHERE stay_id = $1 AND voided_at IS NULL AND credit_note_id IS NULL', [s.id]);
    s.total = round2(t.total);
  }
  res.json(stays);
}));

// 12) ملخص ضريبة المخرجات للفندق بحسب المعاملة. ضريبة العربون تُستحق عند قبضه؛ عند الفاتورة
// تُطرح لأنها ضمن ضريبة الفاتورة، فلا تُحسب مرتين. يطابق حركة 2100 من مستندات الفندق.
router.get('/output-vat', asyncHandler(async (req, res) => {
  const [from, to] = await range(req);
  const invoiced = await rowsOf(
    `SELECT treatment, SUM(net) AS net, SUM(vat) AS vat FROM (
       SELECT c.tax_treatment AS treatment, c.net_amount AS net, c.vat_amount AS vat, i.business_date AS d FROM hotel_folio_charges c JOIN pos_invoices i ON i.id = c.invoice_id WHERE c.kind != 'pos'
       UNION ALL SELECT c.tax_treatment, -c.net_amount, -c.vat_amount, i.business_date FROM hotel_folio_charges c JOIN pos_invoices i ON i.id = c.credit_note_id WHERE c.kind != 'pos'
     ) WHERE d >= $1 AND d <= $2 GROUP BY treatment ORDER BY treatment`, [from, to]
  );
  const [adv] = await rowsOf(
    `SELECT COALESCE(SUM(CASE WHEN je.source_type = 'deposit_advance' THEN jl.credit END),0) AS collected, COALESCE(SUM(CASE WHEN je.source_type != 'deposit_advance' THEN jl.debit END),0) AS released
     FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id AND a.code = '2100'
     JOIN deposits d ON d.id = je.source_id AND d.ref_type = 'hotel_folio' WHERE je.entry_date >= $1 AND je.entry_date <= $2`, [from, to]
  );
  const labels = { taxable: 'فواتير — خاضع', zero_rated: 'فواتير — نسبة صفرية', exempt: 'فواتير — معفى', out_of_scope: 'فواتير — خارج النطاق' };
  const rows = invoiced.map((r) => ({ label: labels[r.treatment] || r.treatment, net: round2(r.net), vat: round2(r.vat) }));
  rows.push({ label: 'ضريبة عرابين مقبوضة', net: null, vat: round2(adv.collected) }, { label: 'ضريبة عرابين سُوّيت على فواتير أو رُدّت', net: null, vat: round2(-adv.released) });
  res.json({ rows, totalVat: round2(rows.reduce((s, r) => s + r.vat, 0)) });
}));

// 13) مطابقة الأرصدة بميزان المراجعة: 1130 = البنود غير المفوترة، و1100 = مجموع أرصدة العملاء.
router.get('/reconciliation', asyncHandler(async (req, res) => {
  const accountOf = async (code) => (await rowsOf(
    `SELECT a.id, COALESCE(SUM(jl.debit),0) - COALESCE(SUM(jl.credit),0) AS balance FROM accounts a LEFT JOIN journal_lines jl ON jl.account_id = a.id WHERE a.code = $1 GROUP BY a.id`, [code]))[0];
  const accrual = await accountOf('1130');
  const ar = await accountOf('1100');
  const [unbilled] = await rowsOf('SELECT COALESCE(SUM(net_amount),0) AS n FROM hotel_folio_charges WHERE invoice_id IS NULL AND voided_at IS NULL');
  const balances = await getSubledgerBalances(pool, { controlAccountId: ar.id });
  const mine = new Set((await rowsOf('SELECT DISTINCT payer_entity_id AS id FROM hotel_folios')).map((r) => r.id));
  const hotel = round2(balances.filter((b) => mine.has(b.id)).reduce((s, b) => s + b.balance, 0));
  const others = round2(balances.filter((b) => !mine.has(b.id)).reduce((s, b) => s + b.balance, 0));
  const row = (label, ledger, detail) => ({ label, ledger: round2(ledger), detail: round2(detail), difference: round2(ledger - detail) });
  res.json({
    rows: [row('1130 إيراد مستحق غير مفوتر ↔ بنود حسابات النزلاء غير المفوترة', accrual.balance, unbilled.n), row('1100 الذمم المدينة ↔ أرصدة النزلاء والشركات وبقية العملاء', ar.balance, hotel + others)],
    hotelReceivable: hotel, otherReceivable: others,
  });
}));

module.exports = router;
