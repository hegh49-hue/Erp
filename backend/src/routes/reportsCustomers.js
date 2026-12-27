// تقارير العملاء — reuses the customer-balance architecture (account 1100) and POS invoices'
// own customer_id column (migration 012), so "مبيعات كل عميل" needs no reconstruction from
// journal lines. See services/reportsCommon.js for the balances/aging helper shared with
// reportsSuppliers.js.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { getSubledgerBalances, getSubledgerAging, bucketAge } = require('../services/reportsCommon');
const { resolveRangeFromQuery, resolveAsOfFromQuery } = require('../services/reportRanges');
const { round2 } = require('../services/money');
const { requirePermission } = require('../middleware/auth');

const router = express.Router();

async function getCustomerControlAccount(client) {
  const { rows } = await client.query("SELECT * FROM accounts WHERE code = '1100'");
  if (!rows[0]) throw new ApiError(500, 'حساب أساسي مفقود: 1100');
  return rows[0];
}

router.get('/balances', asyncHandler(async (req, res) => {
  const asOf = await resolveAsOfFromQuery(req.query);
  const account = await getCustomerControlAccount(pool);
  const rows = await getSubledgerBalances(pool, { controlAccountId: account.id, asOf, activeOnly: req.query.activeOnly === 'true' });
  res.json({ rows, total: rows.reduce((s, r) => s + r.balance, 0) });
}));

router.get('/aging', asyncHandler(async (req, res) => {
  const asOf = await resolveAsOfFromQuery(req.query);
  const account = await getCustomerControlAccount(pool);
  const result = await getSubledgerAging(pool, { controlAccountId: account.id, asOf });
  res.json(result);
}));

router.get('/overdue', asyncHandler(async (req, res) => {
  const thresholdDays = Math.max(0, Number(req.query.thresholdDays) || 30);
  const asOf = await resolveAsOfFromQuery(req.query);
  const account = await getCustomerControlAccount(pool);
  const { rows } = await getSubledgerAging(pool, { controlAccountId: account.id, asOf });
  res.json(rows.filter((r) => r.balance > 0.01 && (r.ageDays == null || r.ageDays >= thresholdDays)));
}));

/** مبيعات كل عميل / العملاء الأكثر شراءً — both read this same aggregate, sorted desc by
 * total; "الأكثر شراءً" is simply this list truncated to a limit by the caller. */
router.get('/sales', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = [];
  let where = "pi.doc_type = 'sale' AND pi.customer_id IS NOT NULL";
  if (from) { params.push(from); where += ` AND pi.business_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND pi.business_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT se.id AS customer_id, se.code, se.name,
       COUNT(*)::int AS invoice_count, SUM(pi.total)::numeric AS total_sales, SUM(pi.vat)::numeric AS total_vat
     FROM pos_invoices pi JOIN subledger_entities se ON se.id = pi.customer_id
     WHERE ${where}
     GROUP BY se.id, se.code, se.name
     ORDER BY total_sales DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_sales: Number(r.total_sales), total_vat: Number(r.total_vat) })));
}));

// كل سندات القبض من العملاء المسجّلة — مرآة reportsSuppliers.js's /payments.
router.get('/payments', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { customerId } = req.query;
  const params = [];
  let where = "je.source_type = 'customer_receipt'";
  if (from) { params.push(from); where += ` AND je.entry_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND je.entry_date <= $${params.length}`; }
  if (customerId) { params.push(customerId); where += ` AND je.source_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT je.id AS entry_id, je.entry_date, je.description, se.code AS customer_code, se.name AS customer_name,
       (SELECT SUM(jl.credit) FROM journal_lines jl WHERE jl.entry_id = je.id AND jl.entity_id = se.id)::numeric AS amount
     FROM journal_entries je JOIN subledger_entities se ON se.id = je.source_id
     WHERE ${where}
     ORDER BY je.entry_date DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, amount: Number(r.amount) })));
}));

// أعمار ديون العملاء حسب تاريخ الاستحقاق الفعلي — real per-invoice due-date aging, mirroring
// reportsSuppliers.js's /invoice-aging; covers only credit-customer pos_invoices (doc_type='sale'
// with a customer_id) since those are the only ones with a real due_date (migration 034). The
// existing /aging above stays as the simplified last-movement approximation for balance that
// predates this feature. Excludes invoice_kind='reservation_deposit' rows (deposits.js's
// recordAdvanceDeposit/recordTrustDeposit/recordPackageDeposit/recordLeaseSecurityDeposit...):
// those never debit AR (Dr cash / Cr liability only), so they were never real open debt — found
// while building Request K, where a lease security-deposit invoice against a real tenant
// subledger entity surfaced here as a false 100%-overdue balance despite being fully paid at
// signing; the same false positive applies to every prior deposit kind whose customerEntityId is
// a genuine AR customer, not just leases.
router.get('/invoice-aging', asyncHandler(async (req, res) => {
  const asOf = (await resolveAsOfFromQuery(req.query)) || new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT inv.id, inv.number, inv.business_date AS invoice_date, inv.due_date, inv.total, se.id AS customer_id, se.code AS customer_code, se.name AS customer_name,
       COALESCE((SELECT SUM(cn.total) FROM pos_invoices cn WHERE cn.original_invoice_id = inv.id AND cn.doc_type = 'credit_note'), 0) AS returned_total,
       COALESCE((SELECT SUM(a.allocated_amount) FROM customer_receipt_allocations a WHERE a.invoice_id = inv.id), 0) AS allocated_total
     FROM pos_invoices inv JOIN subledger_entities se ON se.id = inv.customer_id
     WHERE inv.doc_type = 'sale' AND inv.customer_id IS NOT NULL AND (inv.invoice_kind IS NULL OR inv.invoice_kind <> 'reservation_deposit')`
  );
  const asOfDate = new Date(`${asOf}T00:00:00Z`);
  const buckets = { current: 0, '0-30': 0, '31-60': 0, '61-90': 0, '91-120': 0, '120+': 0 };
  const bySupplier = new Map();
  for (const r of rows) {
    const remaining = round2(Number(r.total) - Number(r.returned_total) - Number(r.allocated_total));
    if (Math.abs(remaining) < 0.01) continue;
    const dueDate = new Date(`${(r.due_date || r.invoice_date)}T00:00:00Z`);
    const days = Math.floor((asOfDate - dueDate) / (1000 * 60 * 60 * 24));
    const bucket = days < 0 ? 'current' : bucketAge(days);
    buckets[bucket] += remaining;
    if (!bySupplier.has(r.customer_id)) {
      bySupplier.set(r.customer_id, { customerId: r.customer_id, code: r.customer_code, name: r.customer_name, invoices: [], buckets: { current: 0, '0-30': 0, '31-60': 0, '61-90': 0, '91-120': 0, '120+': 0 }, total: 0 });
    }
    const s = bySupplier.get(r.customer_id);
    s.invoices.push({ id: r.id, number: r.number, invoiceDate: r.invoice_date, dueDate: r.due_date, total: Number(r.total), remaining, ageDays: days, bucket });
    s.buckets[bucket] += remaining;
    s.total = round2(s.total + remaining);
  }
  res.json({ asOf, buckets, customers: Array.from(bySupplier.values()) });
}));

// تجاوز الحد الائتماني — رصيد العميل الحالي مقابل extra.creditLimit (الحقل موجود في بيانات
// العميل، لكن لا يوجد تطبيق فعلي لهذا الحد عند البيع حالياً — هذا التقرير للمتابعة اليدوية فقط).
router.get('/credit-limit-exposure', asyncHandler(async (req, res) => {
  const account = await getCustomerControlAccount(pool);
  const rows = await getSubledgerBalances(pool, { controlAccountId: account.id, activeOnly: true });
  const withLimits = rows
    .map((r) => ({ id: r.id, code: r.code, name: r.name, balance: r.balance, creditLimit: Number(r.extra?.creditLimit) || 0 }))
    .filter((r) => r.creditLimit > 0)
    .map((r) => ({ ...r, exceeded: r.balance > r.creditLimit, overBy: round2(Math.max(0, r.balance - r.creditLimit)) }));
  res.json(withLimits);
}));

// أوامر البيع المفتوحة والمتأخرة — mirrors reportsSuppliers.js's /open-orders.
router.get('/open-orders', asyncHandler(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT so.id, so.number, so.order_date, so.expected_delivery_date, so.status, se.code AS customer_code, se.name AS customer_name,
       COALESCE((SELECT SUM(l.line_total) FROM sales_order_lines l WHERE l.order_id = so.id),0) AS total
     FROM sales_orders so JOIN subledger_entities se ON se.id = so.customer_entity_id
     WHERE so.status IN ('approved','partially_invoiced')
     ORDER BY so.expected_delivery_date IS NULL, so.expected_delivery_date`
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total), isOverdue: !!(r.expected_delivery_date && r.expected_delivery_date < today) })));
}));

// مقاسات العملاء (متجر الأقمشة والتفصيل) — lists every measurement profile with its
// generic custom-field values (chest/waist/shoulder/sleeve/length/neck), filterable by customer.
// صلاحية دقيقة إضافية (طلب H) — هذا التقرير محتواه بالكامل مقاسات حساسة، فيُغلَق تماماً لمن لا
// يملك "عرض مقاسات العملاء" حتى لو كان دوره admin/accountant أصلاً.
router.get('/measurements', requirePermission('view_customer_measurements'), asyncHandler(async (req, res) => {
  const { customerId } = req.query;
  const params = [];
  let where = 'TRUE';
  if (customerId) { params.push(customerId); where += ` AND p.customer_entity_id = $${params.length}`; }
  const { rows: profiles } = await pool.query(
    `SELECT p.id, p.customer_entity_id, c.name AS customer_name, p.garment_type, p.label, p.notes, p.updated_at
     FROM customer_measurement_profiles p JOIN subledger_entities c ON c.id = p.customer_entity_id
     WHERE ${where} ORDER BY c.name, p.updated_at DESC`,
    params
  );
  if (profiles.length === 0) return res.json([]);
  const ids = profiles.map((p) => p.id);
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
  const { rows: values } = await pool.query(
    `SELECT v.entity_id, d.field_key, d.label, v.value_text, v.value_number, v.value_date
     FROM custom_field_values v JOIN custom_field_defs d ON d.id = v.field_def_id
     WHERE d.entity_type = 'measurement_profile' AND v.entity_id IN (${placeholders})`,
    ids
  );
  const byProfile = {};
  for (const v of values) {
    if (!byProfile[v.entity_id]) byProfile[v.entity_id] = {};
    byProfile[v.entity_id][v.field_key] = v.value_number != null ? Number(v.value_number) : (v.value_text ?? v.value_date);
  }
  res.json(profiles.map((p) => ({ ...p, measurements: byProfile[p.id] || {} })));
}));

module.exports = router;
