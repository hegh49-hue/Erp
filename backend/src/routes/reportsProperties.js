// تقارير إدارة الأملاك (طلب K) — JSON فقط؛ تصدير Excel/PDF عام تماماً عبر js/export.js كبقية
// تقارير النظام. أعمار الديون وكشف حساب المستأجر وملخص ضريبة المخرجات مُعاد استخدامها حرفياً من
// تقارير العملاء العامة (invoice-aging/statement/output-vat) — لا تكرار هنا لتلك الثلاثة.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { round2 } = require('../services/money');
const { resolveRangeFromQuery } = require('../services/reportRanges');

const router = express.Router();

// يقبل periodId (فترة السنة المالية) أو from/to، عبر نفس المحلّل المشترك لبقية التقارير (كما في
// routes/reportsOwners.js) — كانت هذه الدالة تقرأ from/to مباشرة فقط، فتُرفَض أي محاولة فتح
// بفترة مالية (periodId) بخطأ 400، ولا تفتح الشاشة أصلاً من قائمة التقارير (التي تُرسِل periodId
// فقط عند اختيار فترة). عُثر على هذا أثناء التحقق من ملاحظات طلب R.
async function dateRangeParams(req) {
  const { from, to } = await resolveRangeFromQuery(req.query);
  if (!from || !to) throw new ApiError(400, 'النطاق الزمني (from/to) مطلوب');
  return [from, to];
}

// 1) قائمة العقود (Rent Roll) بحالتها.
router.get('/rent-roll', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.*, rc.amount AS base_rent, rc.period_type, c.name AS tenant_name,
       (SELECT GROUP_CONCAT(p.code || '/' || u.code, ', ') FROM lease_units lu JOIN property_units u ON u.id = lu.unit_id JOIN properties p ON p.id = u.property_id WHERE lu.lease_id = l.id) AS units_label
     FROM leases l JOIN recurring_contracts rc ON rc.id = l.recurring_contract_id JOIN subledger_entities c ON c.id = l.tenant_entity_id
     ORDER BY l.status, l.end_date`
  );
  res.json(rows.map((r) => ({ ...r, base_rent: Number(r.base_rent) })));
}));

// 2) الإشغال والشواغر ونسبته.
router.get('/occupancy', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.id AS property_id, p.name AS property_name,
       COUNT(u.id) AS total_units, SUM(CASE WHEN u.status = 'leased' THEN 1 ELSE 0 END) AS leased_units,
       SUM(CASE WHEN u.status = 'vacant' THEN 1 ELSE 0 END) AS vacant_units, SUM(CASE WHEN u.status = 'maintenance' THEN 1 ELSE 0 END) AS maintenance_units
     FROM properties p LEFT JOIN property_units u ON u.property_id = p.id AND u.is_active
     WHERE p.is_active GROUP BY p.id, p.name ORDER BY p.name`
  );
  const mapped = rows.map((r) => ({
    ...r, total_units: Number(r.total_units), leased_units: Number(r.leased_units), vacant_units: Number(r.vacant_units), maintenance_units: Number(r.maintenance_units),
    occupancy_percent: Number(r.total_units) > 0 ? round2((Number(r.leased_units) / Number(r.total_units)) * 100) : null,
  }));
  const totals = mapped.reduce((acc, r) => ({ total: acc.total + r.total_units, leased: acc.leased + r.leased_units }), { total: 0, leased: 0 });
  res.json({ properties: mapped, overallOccupancyPercent: totals.total > 0 ? round2((totals.leased / totals.total) * 100) : null });
}));

// 3) الإيراد المستحق مقابل المحصَّل خلال فترة (استحقاقات الإيجار من recurring_contract_runs —
// ليست كل فاتورة مبيعات، إذ pos_invoices عام لكل القطاعات).
router.get('/income-due-vs-collected', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT r.due_date, r.amount, r.status, r.is_late_fee, r.is_percentage_rent, r.invoice_id, l.lease_no, c.name AS tenant_name,
       COALESCE((SELECT SUM(a.allocated_amount) FROM customer_receipt_allocations a WHERE a.invoice_id = r.invoice_id), 0) AS collected
     FROM recurring_contract_runs r
     JOIN recurring_contracts rc ON rc.id = r.contract_id
     JOIN leases l ON l.recurring_contract_id = rc.id
     JOIN subledger_entities c ON c.id = rc.customer_entity_id
     WHERE r.due_date >= $1 AND r.due_date <= $2`,
    [from, to]
  );
  const mapped = rows.map((r) => ({ ...r, amount: Number(r.amount), collected: round2(Number(r.collected)) }));
  const totalDue = round2(mapped.reduce((s, r) => s + (r.status !== 'draft' ? r.amount : 0), 0));
  const totalCollected = round2(mapped.reduce((s, r) => s + r.collected, 0));
  res.json({ rows: mapped, totalDue, totalCollected, totalOutstanding: round2(totalDue - totalCollected) });
}));

// 4) الشيكات المستحقة قريباً.
router.get('/cheques-due', asyncHandler(async (req, res) => {
  const days = Math.max(1, Number(req.query.days) || 30);
  const { rows } = await pool.query(
    `SELECT c.*, t.name AS tenant_name, l.lease_no, CAST(julianday(c.due_date) - julianday(date('now')) AS INTEGER) AS days_left
     FROM cheques c JOIN subledger_entities t ON t.id = c.customer_entity_id LEFT JOIN leases l ON l.id = c.lease_id
     WHERE c.status IN ('in_hand', 'deposited') AND julianday(c.due_date) - julianday(date('now')) <= $1
     ORDER BY c.due_date`,
    [days]
  );
  res.json(rows);
}));

// 5) الشيكات المرتجعة.
router.get('/cheques-bounced', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT c.*, t.name AS tenant_name, l.lease_no FROM cheques c JOIN subledger_entities t ON t.id = c.customer_entity_id
     LEFT JOIN leases l ON l.id = c.lease_id WHERE c.status = 'bounced' AND date(c.updated_at) >= $1 AND date(c.updated_at) <= $2 ORDER BY c.updated_at DESC`,
    [from, to]
  );
  res.json(rows);
}));

// 6) العقود المنتهية قريباً (30/60/90 يوماً — بارامتر قابل للضبط).
router.get('/expiring-soon', asyncHandler(async (req, res) => {
  const days = Math.max(1, Number(req.query.days) || 90);
  const { rows } = await pool.query(
    `SELECT l.*, c.name AS tenant_name, CAST(julianday(l.end_date) - julianday(date('now')) AS INTEGER) AS days_left
     FROM leases l JOIN subledger_entities c ON c.id = l.tenant_entity_id
     WHERE l.status = 'active' AND julianday(l.end_date) - julianday(date('now')) <= $1
     ORDER BY l.end_date`,
    [days]
  );
  res.json(rows);
}));

// 7) الإيجار النسبي المستحق من المبيعات.
router.get('/percentage-rent', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT r.*, l.lease_no, c.name AS tenant_name FROM recurring_contract_runs r
     JOIN recurring_contracts rc ON rc.id = r.contract_id JOIN leases l ON l.recurring_contract_id = rc.id
     JOIN subledger_entities c ON c.id = rc.customer_entity_id
     WHERE r.is_percentage_rent = true AND r.period_start >= $1 AND r.period_start <= $2 ORDER BY r.period_start DESC`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, amount: Number(r.amount) })));
}));

module.exports = router;
