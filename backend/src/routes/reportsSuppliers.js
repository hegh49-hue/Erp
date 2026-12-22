// تقارير الموردين — same balances/aging architecture as reportsCustomers.js, under account
// 2000. "aging" below is the original simplified last-movement-age approximation (kept for
// balance that comes from manual journal activity, not from this module's invoices). Now
// that routes/purchaseInvoices.js exists with real per-invoice due_date and remaining
// amounts, "invoice-aging" below gives the real due-date aging the user asked for ("أعمار
// ديون الموردين ... حسب تاريخ الاستحقاق"); it covers only posted purchase invoices with a
// remaining balance, each matched to its own due date — the standard AP-aging approach, and
// more accurate than folding ad-hoc manual journal entries into the same bucket set.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { getSubledgerBalances, getSubledgerAging, bucketAge } = require('../services/reportsCommon');
const { resolveRangeFromQuery, resolveAsOfFromQuery } = require('../services/reportRanges');
const { round2 } = require('../services/money');

const router = express.Router();

async function getSupplierControlAccount(client) {
  const { rows } = await client.query("SELECT * FROM accounts WHERE code = '2000'");
  if (!rows[0]) throw new ApiError(500, 'حساب أساسي مفقود: 2000');
  return rows[0];
}

router.get('/balances', asyncHandler(async (req, res) => {
  const asOf = await resolveAsOfFromQuery(req.query);
  const account = await getSupplierControlAccount(pool);
  const rows = await getSubledgerBalances(pool, { controlAccountId: account.id, asOf, activeOnly: req.query.activeOnly === 'true' });
  res.json({ rows, total: rows.reduce((s, r) => s + r.balance, 0) });
}));

router.get('/aging', asyncHandler(async (req, res) => {
  const asOf = await resolveAsOfFromQuery(req.query);
  const account = await getSupplierControlAccount(pool);
  const result = await getSubledgerAging(pool, { controlAccountId: account.id, asOf });
  res.json(result);
}));

router.get('/payments', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { supplierId } = req.query;
  const params = [];
  let where = "je.source_type = 'supplier_payment'";
  if (from) { params.push(from); where += ` AND je.entry_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND je.entry_date <= $${params.length}`; }
  if (supplierId) { params.push(supplierId); where += ` AND je.source_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT je.id AS entry_id, je.entry_date, je.description, se.code AS supplier_code, se.name AS supplier_name,
       (SELECT SUM(jl.debit) FROM journal_lines jl WHERE jl.entry_id = je.id AND jl.entity_id = se.id)::numeric AS amount
     FROM journal_entries je JOIN subledger_entities se ON se.id = je.source_id
     WHERE ${where}
     ORDER BY je.entry_date DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, amount: Number(r.amount) })));
}));

// أعمار ديون الموردين حسب تاريخ الاستحقاق — real per-invoice due-date aging (see header note).
router.get('/invoice-aging', asyncHandler(async (req, res) => {
  const asOf = (await resolveAsOfFromQuery(req.query)) || new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT pi.id, pi.number, pi.invoice_date, pi.due_date, pi.total, se.id AS supplier_id, se.code AS supplier_code, se.name AS supplier_name,
       COALESCE((SELECT SUM(pr.total) FROM purchase_returns pr WHERE pr.source_invoice_id = pi.id AND pr.status = 'posted'), 0) AS returned_total,
       COALESCE((SELECT SUM(spa.allocated_amount) FROM supplier_payment_allocations spa WHERE spa.invoice_id = pi.id), 0) AS allocated_total
     FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id
     WHERE pi.status = 'posted'`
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
    if (!bySupplier.has(r.supplier_id)) {
      bySupplier.set(r.supplier_id, { supplierId: r.supplier_id, code: r.supplier_code, name: r.supplier_name, invoices: [], buckets: { current: 0, '0-30': 0, '31-60': 0, '61-90': 0, '91-120': 0, '120+': 0 }, total: 0 });
    }
    const s = bySupplier.get(r.supplier_id);
    s.invoices.push({ id: r.id, number: r.number, invoiceDate: r.invoice_date, dueDate: r.due_date, total: Number(r.total), remaining, ageDays: days, bucket });
    s.buckets[bucket] += remaining;
    s.total = round2(s.total + remaining);
  }
  res.json({ asOf, buckets, suppliers: Array.from(bySupplier.values()) });
}));

// فواتير المشتريات (تفصيلي/إجمالي) — supplierId/itemId/warehouseId/status/from/to filters;
// summary=true groups by supplier instead of listing each invoice.
router.get('/invoices', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { supplierId, itemId, warehouseId, status, summary } = req.query;
  const params = [];
  let where = 'TRUE';
  if (from) { params.push(from); where += ` AND pi.invoice_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND pi.invoice_date <= $${params.length}`; }
  if (supplierId) { params.push(supplierId); where += ` AND pi.supplier_entity_id = $${params.length}`; }
  if (warehouseId) { params.push(warehouseId); where += ` AND pi.warehouse_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND pi.status = $${params.length}`; } else { where += " AND pi.status != 'draft'"; }
  if (itemId) { params.push(itemId); where += ` AND EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.invoice_id = pi.id AND l.item_id = $${params.length})`; }

  if (summary === 'true') {
    const { rows } = await pool.query(
      `SELECT se.id AS supplier_id, se.code AS supplier_code, se.name AS supplier_name,
         COUNT(*) AS invoice_count, COALESCE(SUM(pi.subtotal),0) AS subtotal, COALESCE(SUM(pi.tax_total),0) AS tax_total, COALESCE(SUM(pi.total),0) AS total
       FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id
       WHERE ${where}
       GROUP BY se.id, se.code, se.name ORDER BY se.name`,
      params
    );
    return res.json(rows.map((r) => ({ ...r, invoice_count: Number(r.invoice_count), subtotal: Number(r.subtotal), tax_total: Number(r.tax_total), total: Number(r.total) })));
  }
  const { rows } = await pool.query(
    `SELECT pi.id, pi.number, pi.invoice_date, pi.due_date, pi.status, pi.subtotal, pi.tax_total, pi.total,
       se.code AS supplier_code, se.name AS supplier_name
     FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id
     WHERE ${where} ORDER BY pi.invoice_date DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), tax_total: Number(r.tax_total), total: Number(r.total) })));
}));

// فواتير مردود المشتريات
router.get('/returns', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { supplierId, status } = req.query;
  const params = [];
  let where = 'TRUE';
  if (from) { params.push(from); where += ` AND pr.return_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND pr.return_date <= $${params.length}`; }
  if (supplierId) { params.push(supplierId); where += ` AND pr.supplier_entity_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND pr.status = $${params.length}`; } else { where += " AND pr.status != 'draft'"; }
  const { rows } = await pool.query(
    `SELECT pr.id, pr.number, pr.return_date, pr.status, pr.settlement, pr.reason, pr.subtotal, pr.tax_total, pr.total,
       se.code AS supplier_code, se.name AS supplier_name, spi.number AS source_invoice_number
     FROM purchase_returns pr JOIN subledger_entities se ON se.id = pr.supplier_entity_id
     LEFT JOIN purchase_invoices spi ON spi.id = pr.source_invoice_id
     WHERE ${where} ORDER BY pr.return_date DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), tax_total: Number(r.tax_total), total: Number(r.total) })));
}));

// صافي المشتريات = فواتير - مردودات، بحسب مورد/صنف/شهر/مستودع (فرع)، قبل وبعد الضريبة.
router.get('/net-purchases', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { groupBy } = req.query; // 'supplier' | 'item' | 'month' | 'warehouse' (default 'supplier')
  const params = [];
  let dateFilterInv = 'TRUE', dateFilterRet = 'TRUE';
  if (from) { params.push(from); dateFilterInv += ` AND pi.invoice_date >= $${params.length}`; }
  if (to) { params.push(to); dateFilterInv += ` AND pi.invoice_date <= $${params.length}`; }
  const retParams = [];
  if (from) { retParams.push(from); dateFilterRet += ` AND pr.return_date >= $${retParams.length}`; }
  if (to) { retParams.push(to); dateFilterRet += ` AND pr.return_date <= $${retParams.length}`; }

  if (groupBy === 'item') {
    const { rows: invRows } = await pool.query(
      `SELECT l.item_id AS key, i.name AS label, COALESCE(SUM(l.line_subtotal),0) AS subtotal, COALESCE(SUM(l.line_tax),0) AS tax
       FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.invoice_id JOIN items i ON i.id = l.item_id
       WHERE pi.status = 'posted' AND ${dateFilterInv} GROUP BY l.item_id, i.name`,
      params
    );
    const { rows: retRows } = await pool.query(
      `SELECT l.item_id AS key, COALESCE(SUM(l.line_subtotal),0) AS subtotal, COALESCE(SUM(l.line_tax),0) AS tax
       FROM purchase_return_lines l JOIN purchase_returns pr ON pr.id = l.return_id
       WHERE pr.status = 'posted' AND ${dateFilterRet} GROUP BY l.item_id`,
      retParams
    );
    return res.json(mergeNetPurchases(invRows, retRows, 'key', 'key', true));
  }
  if (groupBy === 'month') {
    const { rows: invRows } = await pool.query(
      `SELECT substr(pi.invoice_date,1,7) AS key, COALESCE(SUM(pi.subtotal),0) AS subtotal, COALESCE(SUM(pi.tax_total),0) AS tax
       FROM purchase_invoices pi WHERE pi.status = 'posted' AND ${dateFilterInv} GROUP BY key`,
      params
    );
    const { rows: retRows } = await pool.query(
      `SELECT substr(pr.return_date,1,7) AS key, COALESCE(SUM(pr.subtotal),0) AS subtotal, COALESCE(SUM(pr.tax_total),0) AS tax
       FROM purchase_returns pr WHERE pr.status = 'posted' AND ${dateFilterRet} GROUP BY key`,
      retParams
    );
    return res.json(mergeNetPurchases(invRows, retRows, 'key', 'key'));
  }
  if (groupBy === 'warehouse') {
    const { rows: invRows } = await pool.query(
      `SELECT pi.warehouse_id AS key, wh.name AS label, COALESCE(SUM(pi.subtotal),0) AS subtotal, COALESCE(SUM(pi.tax_total),0) AS tax
       FROM purchase_invoices pi LEFT JOIN subledger_entities wh ON wh.id = pi.warehouse_id WHERE pi.status = 'posted' AND ${dateFilterInv} GROUP BY pi.warehouse_id, wh.name`,
      params
    );
    const { rows: retRows } = await pool.query(
      `SELECT pr.warehouse_id AS key, COALESCE(SUM(pr.subtotal),0) AS subtotal, COALESCE(SUM(pr.tax_total),0) AS tax
       FROM purchase_returns pr WHERE pr.status = 'posted' AND ${dateFilterRet} GROUP BY pr.warehouse_id`,
      retParams
    );
    return res.json(mergeNetPurchases(invRows, retRows, 'key', 'key', true));
  }
  // default: supplier
  const { rows: invRows } = await pool.query(
    `SELECT se.id AS key, se.name AS label, COALESCE(SUM(pi.subtotal),0) AS subtotal, COALESCE(SUM(pi.tax_total),0) AS tax
     FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id WHERE pi.status = 'posted' AND ${dateFilterInv} GROUP BY se.id, se.name`,
    params
  );
  const { rows: retRows } = await pool.query(
    `SELECT pr.supplier_entity_id AS key, COALESCE(SUM(pr.subtotal),0) AS subtotal, COALESCE(SUM(pr.tax_total),0) AS tax
     FROM purchase_returns pr WHERE pr.status = 'posted' AND ${dateFilterRet} GROUP BY pr.supplier_entity_id`,
    retParams
  );
  res.json(mergeNetPurchases(invRows, retRows, 'key', 'key', true));
}));

function mergeNetPurchases(invRows, retRows, invKey, retKey, withLabel) {
  const map = new Map();
  for (const r of invRows) {
    map.set(r[invKey], { key: r[invKey], label: withLabel ? r.label : r[invKey], invSubtotal: Number(r.subtotal), invTax: Number(r.tax), retSubtotal: 0, retTax: 0 });
  }
  for (const r of retRows) {
    const existing = map.get(r[retKey]) || { key: r[retKey], label: withLabel ? null : r[retKey], invSubtotal: 0, invTax: 0, retSubtotal: 0, retTax: 0 };
    existing.retSubtotal = Number(r.subtotal); existing.retTax = Number(r.tax);
    map.set(r[retKey], existing);
  }
  return Array.from(map.values()).map((r) => ({
    ...r,
    netBeforeTax: round2(r.invSubtotal - r.retSubtotal),
    netAfterTax: round2((r.invSubtotal + r.invTax) - (r.retSubtotal + r.retTax)),
  }));
}
// أوامر الشراء المفتوحة والمتأخرة
router.get('/open-orders', asyncHandler(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT po.id, po.number, po.order_date, po.expected_date, po.status, se.code AS supplier_code, se.name AS supplier_name,
       COALESCE((SELECT SUM(l.line_total) FROM purchase_order_lines l WHERE l.order_id = po.id),0) AS total
     FROM purchase_orders po JOIN subledger_entities se ON se.id = po.supplier_entity_id
     WHERE po.status IN ('approved','partially_invoiced')
     ORDER BY po.expected_date IS NULL, po.expected_date`
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total), isOverdue: !!(r.expected_date && r.expected_date < today) })));
}));

// مقارنة عروض الأسعار لطلب عرض سعر واحد
router.get('/quote-comparison/:requestId', asyncHandler(async (req, res) => {
  const { requestId } = req.params;
  const { rows: reqRows } = await pool.query('SELECT * FROM purchase_quote_requests WHERE id = $1', [requestId]);
  if (!reqRows[0]) throw new ApiError(404, 'طلب عرض السعر غير موجود');
  const { rows: reqLines } = await pool.query(
    `SELECT l.*, i.name AS item_name, i.unit FROM purchase_quote_request_lines l JOIN items i ON i.id = l.item_id WHERE l.request_id = $1`,
    [requestId]
  );
  const { rows: quotes } = await pool.query(
    `SELECT q.*, se.name AS supplier_name FROM supplier_quotes q JOIN subledger_entities se ON se.id = q.supplier_entity_id WHERE q.request_id = $1 ORDER BY q.created_at`,
    [requestId]
  );
  for (const q of quotes) {
    const { rows: lines } = await pool.query(
      `SELECT l.*, i.name AS item_name FROM supplier_quote_lines l JOIN items i ON i.id = l.item_id WHERE l.quote_id = $1`,
      [q.id]
    );
    q.lines = lines.map((l) => ({ ...l, qty: Number(l.qty), unit_price: Number(l.unit_price), discount_percent: Number(l.discount_percent), line_subtotal: Number(l.line_subtotal), line_tax: Number(l.line_tax), line_total: Number(l.line_total) }));
    q.total = round2(q.lines.reduce((s, l) => s + l.line_total, 0));
  }
  res.json({ request: reqRows[0], requestLines: reqLines.map((l) => ({ ...l, qty: Number(l.qty) })), quotes });
}));

// ضريبة المدخلات — نشاط حساب 1300 الفعلي عبر فواتير/مردودات المشتريات المرحَّلة (يتوافق مع
// إقرار القيمة المضافة: مدخلات الفترة = ضريبة الفواتير - ضريبة المردودات).
router.get('/input-vat', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = [];
  let whereInv = "pi.status = 'posted'";
  if (from) { params.push(from); whereInv += ` AND pi.invoice_date >= $${params.length}`; }
  if (to) { params.push(to); whereInv += ` AND pi.invoice_date <= $${params.length}`; }
  const { rows: invRows } = await pool.query(
    `SELECT pi.number, pi.invoice_date, pi.tax_total, se.name AS supplier_name FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id WHERE ${whereInv} AND pi.tax_total > 0 ORDER BY pi.invoice_date`,
    params
  );
  const retParams = [];
  let whereRet = "pr.status = 'posted'";
  if (from) { retParams.push(from); whereRet += ` AND pr.return_date >= $${retParams.length}`; }
  if (to) { retParams.push(to); whereRet += ` AND pr.return_date <= $${retParams.length}`; }
  const { rows: retRows } = await pool.query(
    `SELECT pr.number, pr.return_date, pr.tax_total, se.name AS supplier_name FROM purchase_returns pr JOIN subledger_entities se ON se.id = pr.supplier_entity_id WHERE ${whereRet} AND pr.tax_total > 0 ORDER BY pr.return_date`,
    retParams
  );
  const invoicesVat = invRows.reduce((s, r) => s + Number(r.tax_total), 0);
  const returnsVat = retRows.reduce((s, r) => s + Number(r.tax_total), 0);
  res.json({
    invoices: invRows.map((r) => ({ ...r, tax_total: Number(r.tax_total) })),
    returns: retRows.map((r) => ({ ...r, tax_total: Number(r.tax_total) })),
    invoicesVatTotal: round2(invoicesVat),
    returnsVatTotal: round2(returnsVat),
    netInputVat: round2(invoicesVat - returnsVat),
  });
}));

module.exports = router;
