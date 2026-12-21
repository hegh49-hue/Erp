// تقارير الموردين — same balances/aging architecture as reportsCustomers.js, under account
// 2000. "مشتريات كل مورد" has no data source yet (no purchase-invoice/line-item module exists
// — see routes/suppliers.js's own note) and is intentionally NOT exposed here; the reports
// tree shows it as unavailable instead of inventing figures. "مدفوعات الموردين" IS real data
// (every POST /suppliers/:id/payments posts a journal_entries row with source_type
// 'supplier_payment').
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { getSubledgerBalances, getSubledgerAging } = require('../services/reportsCommon');
const { resolveRangeFromQuery, resolveAsOfFromQuery } = require('../services/reportRanges');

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
  const params = [];
  let where = "je.source_type = 'supplier_payment'";
  if (from) { params.push(from); where += ` AND je.entry_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND je.entry_date <= $${params.length}`; }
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

module.exports = router;
