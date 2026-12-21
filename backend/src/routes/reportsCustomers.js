// تقارير العملاء — reuses the customer-balance architecture (account 1100) and POS invoices'
// own customer_id column (migration 012), so "مبيعات كل عميل" needs no reconstruction from
// journal lines. See services/reportsCommon.js for the balances/aging helper shared with
// reportsSuppliers.js.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { getSubledgerBalances, getSubledgerAging } = require('../services/reportsCommon');
const { resolveRangeFromQuery, resolveAsOfFromQuery } = require('../services/reportRanges');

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

module.exports = router;
