// تقارير المبيعات. Sales-by-item/category/cashier/payment-method already exist in
// routes/reports.js (pos-sales-by-item, cashier-control, pos-by-payment) and sales-by-customer
// lives in routes/reportsCustomers.js — this file adds only the pieces that aren't covered
// anywhere yet: period summaries with YoY comparison, sales by branch (warehouse), the
// detailed line-level listing, returns listing, and the output-VAT summary. "بحسب مندوب"
// (sales rep) has no data source in this schema (no sales-rep field anywhere on an invoice)
// and is intentionally not exposed here.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { resolveRangeFromQuery, shiftRangeOneYearBack } = require('../services/reportRanges');
const { round2 } = require('../services/money');

const router = express.Router();

async function salesTotals(from, to) {
  const { rows } = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN subtotal ELSE 0 END), 0)::numeric AS subtotal,
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat ELSE 0 END), 0)::numeric AS vat,
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN total ELSE 0 END), 0)::numeric AS total,
       COUNT(*) FILTER (WHERE doc_type = 'sale') AS invoice_count,
       COALESCE(SUM(CASE WHEN doc_type = 'credit_note' THEN total ELSE 0 END), 0)::numeric AS returns_total,
       COUNT(*) FILTER (WHERE doc_type = 'credit_note') AS returns_count
     FROM pos_invoices WHERE ($1::date IS NULL OR business_date >= $1) AND ($2::date IS NULL OR business_date <= $2)`,
    [from || null, to || null]
  );
  const t = rows[0];
  return {
    subtotal: Number(t.subtotal), vat: Number(t.vat), total: Number(t.total),
    invoiceCount: Number(t.invoice_count), returnsTotal: Number(t.returns_total), returnsCount: Number(t.returns_count),
    netTotal: Number(t.total) - Number(t.returns_total),
  };
}

// ---------- يومية/شهرية/سنوية مع مقارنة بنفس الفترة من السنة السابقة ----------
router.get('/period-summary', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const groupBy = ['day', 'month', 'year'].includes(req.query.groupBy) ? req.query.groupBy : 'day';
  const dateTrunc = { day: 'business_date', month: "substr(business_date,1,7)", year: "substr(business_date,1,4)" }[groupBy];
  const { rows } = await pool.query(
    `SELECT ${dateTrunc} AS period,
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN total ELSE -total END), 0)::numeric AS net_total,
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat ELSE -vat END), 0)::numeric AS net_vat,
       COUNT(*) FILTER (WHERE doc_type = 'sale') AS invoice_count
     FROM pos_invoices
     WHERE ($1::date IS NULL OR business_date >= $1) AND ($2::date IS NULL OR business_date <= $2)
     GROUP BY period ORDER BY period`,
    [from || null, to || null]
  );
  const current = rows.map((r) => ({ ...r, net_total: Number(r.net_total), net_vat: Number(r.net_vat) }));
  let comparison = null;
  if (req.query.compare === 'true' && from && to) {
    comparison = await salesTotals(...Object.values(shiftRangeOneYearBack({ from, to })));
  }
  res.json({ rows: current, currentTotals: await salesTotals(from, to), comparison });
}));

// ---------- المبيعات بحسب الفرع ----------
router.get('/by-branch', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT se.id AS warehouse_id, se.name AS warehouse_name,
       COALESCE(SUM(CASE WHEN pi.doc_type = 'sale' THEN pi.total ELSE -pi.total END), 0)::numeric AS net_total,
       COUNT(*) FILTER (WHERE pi.doc_type = 'sale') AS invoice_count
     FROM pos_invoices pi JOIN subledger_entities se ON se.id = pi.warehouse_id
     WHERE ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY se.id, se.name ORDER BY net_total DESC`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => ({ ...r, net_total: Number(r.net_total) })));
}));

// ---------- المبيعات المفصّلة (كل سطر فاتورة) ----------
router.get('/detailed', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT pi.number, pi.issued_at, pi.business_date, pi.pay_method_label, se.name AS warehouse_name,
       i.name AS item_name, l.qty, l.unit_price, (l.qty * l.unit_price)::numeric AS line_total
     FROM pos_invoice_lines l
     JOIN pos_invoices pi ON pi.id = l.invoice_id
     JOIN items i ON i.id = l.item_id
     LEFT JOIN subledger_entities se ON se.id = pi.warehouse_id
     WHERE pi.doc_type = 'sale' AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     ORDER BY pi.issued_at DESC LIMIT 5000`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), unit_price: Number(r.unit_price), line_total: Number(r.line_total) })));
}));

// ---------- مرتجعات المبيعات ----------
router.get('/returns', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT pi.number, pi.issued_at, pi.business_date, pi.total, orig.number AS original_invoice_number, u.full_name AS created_by_name
     FROM pos_invoices pi
     LEFT JOIN pos_invoices orig ON orig.id = pi.original_invoice_id
     LEFT JOIN users u ON u.id = pi.created_by
     WHERE pi.doc_type = 'credit_note' AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     ORDER BY pi.issued_at DESC`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total) })));
}));

// ---------- ملخص ضريبة المخرجات ----------
router.get('/output-vat-summary', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT substr(business_date,1,7) AS month,
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN subtotal ELSE -subtotal END), 0)::numeric AS taxable_sales,
       COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat ELSE -vat END), 0)::numeric AS output_vat
     FROM pos_invoices
     WHERE ($1::date IS NULL OR business_date >= $1) AND ($2::date IS NULL OR business_date <= $2)
     GROUP BY month ORDER BY month`,
    [from || null, to || null]
  );
  const mapped = rows.map((r) => ({ ...r, taxable_sales: Number(r.taxable_sales), output_vat: Number(r.output_vat) }));
  res.json({ rows: mapped, totalOutputVat: mapped.reduce((s, r) => s + r.output_vat, 0) });
}));

// ---------- مبيعات الجملة مقابل التجزئة — fabric/tailoring Phase 1, but generic for any
// business using multiple price lists. Groups by which price_lists.kind resolved each line's
// price (migration 039's new pos_invoice_lines.price_list_id); a line whose price came from
// an order override or the plain catalog price (no price list matched) falls under "أخرى/غير
// محدد" rather than being silently dropped. ----------
router.get('/wholesale-vs-retail', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT COALESCE(pl.kind, 'unspecified') AS kind, COALESCE(pl.name, 'أخرى/غير محدد') AS price_list_name,
       COUNT(DISTINCT l.invoice_id)::int AS invoice_count, SUM(l.qty) AS qty, SUM(l.qty * l.unit_price) AS revenue
     FROM pos_invoice_lines l
     JOIN pos_invoices pi ON pi.id = l.invoice_id
     LEFT JOIN price_lists pl ON pl.id = l.price_list_id
     WHERE pi.doc_type = 'sale' AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY kind, price_list_name ORDER BY revenue DESC`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), revenue: Number(r.revenue) })));
}));

// ---------- هامش الربح اليومي لكل صنف — طلب D (خضار وفواكه). إعادة استخدام unit_cost
// المخزَّن أصلاً على كل سطر فاتورة كاشير (pos_invoice_lines.unit_cost، منذ migration 004) —
// التكلفة الفعلية وقت البيع بالضبط، لا تقدير جديد ولا منطق تسعير إضافي. ----------
router.get('/daily-margin', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT pi.business_date AS date, i.name AS item_name, i.sku,
       SUM(l.qty) AS qty, SUM(l.qty * l.unit_price) AS revenue, SUM(l.qty * l.unit_cost) AS cost
     FROM pos_invoice_lines l JOIN pos_invoices pi ON pi.id = l.invoice_id JOIN items i ON i.id = l.item_id
     WHERE pi.doc_type = 'sale' AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY pi.business_date, i.id, i.name, i.sku ORDER BY pi.business_date DESC, i.name`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => {
    const revenue = Number(r.revenue), cost = Number(r.cost), margin = round2(revenue - cost);
    return { ...r, qty: Number(r.qty), revenue: round2(revenue), cost: round2(cost), margin, marginPercent: revenue > 0 ? round2((margin / revenue) * 100) : 0 };
  }));
}));

// ---------- المبيعات بالوزن — طلب D. أي صنف وحدة بيعه الفعلية (sell_unit أو stock_unit
// كبديل) كجم/جم يُعتبر "يُباع بالوزن"، بنفس المعيار المستخدم في نقطة البيع
// (frontend/js/pos.js's posItemIsWeightBased) — لا علم جديد على الصنف. ----------
router.get('/weight-based', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT i.name AS item_name, i.sku, COALESCE(su.code, ssu.code) AS unit_code,
       SUM(l.qty) AS qty, SUM(l.qty * l.unit_price) AS revenue, COUNT(DISTINCT l.invoice_id)::int AS invoice_count
     FROM pos_invoice_lines l JOIN pos_invoices pi ON pi.id = l.invoice_id JOIN items i ON i.id = l.item_id
       LEFT JOIN units su ON su.id = i.sell_unit_id LEFT JOIN units ssu ON ssu.id = i.stock_unit_id
     WHERE pi.doc_type = 'sale' AND COALESCE(su.code, ssu.code) IN ('kg', 'g')
       AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY i.id, i.name, i.sku, unit_code ORDER BY revenue DESC`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), revenue: round2(Number(r.revenue)) })));
}));

module.exports = router;
