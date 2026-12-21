// تقارير الإدارة. المصروفات (routes/disbursements.js GET /), طلبات الفروع (routes/branchOrders.js),
// أوامر الإنتاج (routes/production.js) والحجوزات (routes/reservations.js) already have their own
// list endpoints with everything a report needs — the reports tree calls those directly, no
// duplicate endpoint here. "الأرباح بحسب الفرع" is the one genuinely new piece: gross profit
// (sales − COGS) per branch, from pos_invoices' own cogs_total column. It does NOT allocate
// other operating expenses (disbursements, overhead) to a branch — nothing in this schema
// attributes those to one branch — so it is labelled as a gross-profit-by-branch report, not
// full branch net income.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { resolveRangeFromQuery } = require('../services/reportRanges');

const router = express.Router();

router.get('/profit-by-branch', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT se.id AS warehouse_id, se.name AS warehouse_name,
       COALESCE(SUM(CASE WHEN pi.doc_type = 'sale' THEN pi.subtotal ELSE -pi.subtotal END), 0)::numeric AS revenue,
       COALESCE(SUM(CASE WHEN pi.doc_type = 'sale' THEN pi.cogs_total ELSE -pi.cogs_total END), 0)::numeric AS cogs
     FROM pos_invoices pi JOIN subledger_entities se ON se.id = pi.warehouse_id
     WHERE ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY se.id, se.name ORDER BY se.name`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => {
    const revenue = Number(r.revenue), cogs = Number(r.cogs);
    return { ...r, revenue, cogs, grossProfit: revenue - cogs, marginPct: revenue !== 0 ? ((revenue - cogs) / revenue) * 100 : 0 };
  }));
}));

module.exports = router;
