// تقارير أوامر العمل العامة — common-foundations Phase 3. Same generic report-engine pattern
// as every other reports/*.js file (plain JSON; Excel/PDF export happens generically on the
// frontend via renderGenericReport).
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { resolveRangeFromQuery } = require('../services/reportRanges');

const router = express.Router();

router.get('/by-stage', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.label AS stage_label, w.status, COUNT(*)::int AS order_count
     FROM work_orders w LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     GROUP BY s.label, w.status ORDER BY s.label`
  );
  res.json(rows);
}));

router.get('/by-employee', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = [];
  let where = 'TRUE';
  if (from) { params.push(from); where += ` AND l.created_at >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND l.created_at <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT e.name AS employee_name, e.code AS employee_code, COUNT(*)::int AS entries, SUM(l.hours) AS total_hours, SUM(l.amount) AS total_amount
     FROM work_order_labor l JOIN subledger_entities e ON e.id = l.employee_entity_id
     WHERE ${where} GROUP BY e.id, e.name, e.code ORDER BY total_amount DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_hours: Number(r.total_hours), total_amount: Number(r.total_amount) })));
}));

router.get('/overdue', asyncHandler(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT w.*, i.name AS output_item_name, s.label AS stage_label, c.name AS customer_name
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE w.due_date < $1 AND w.status NOT IN ('completed','cancelled') ORDER BY w.due_date`,
    [today]
  );
  res.json(rows);
}));

router.get('/cost-variance', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.kind, i.name AS output_item_name, w.status,
       w.planned_material_cost, w.planned_labor_cost, w.actual_material_cost, w.actual_labor_cost, w.actual_waste_cost
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id
     WHERE w.status IN ('in_progress','completed') ORDER BY w.created_at DESC`
  );
  res.json(rows.map((r) => {
    const plannedTotal = Number(r.planned_material_cost) + Number(r.planned_labor_cost);
    const actualTotal = Number(r.actual_material_cost) + Number(r.actual_labor_cost) + Number(r.actual_waste_cost);
    return { ...r, plannedTotal, actualTotal, variance: actualTotal - plannedTotal };
  }));
}));

router.get('/material-consumption', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = [];
  let where = 'TRUE';
  if (from) { params.push(from); where += ` AND c.created_at >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND c.created_at <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT i.name AS item_name, i.sku, COUNT(*)::int AS consume_events, SUM(c.qty) AS total_qty, SUM(c.qty * c.unit_cost) AS total_cost
     FROM work_order_components c JOIN items i ON i.id = c.item_id
     WHERE ${where} GROUP BY i.id, i.name, i.sku ORDER BY total_cost DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_qty: Number(r.total_qty), total_cost: Number(r.total_cost) })));
}));

router.get('/profitability', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.kind, i.name AS output_item_name, c.name AS customer_name, w.produced_qty,
       (w.actual_material_cost + w.actual_labor_cost + w.actual_waste_cost) AS total_cost,
       COALESCE((SELECT SUM(pil.qty * pil.unit_price) FROM pos_invoices pi JOIN pos_invoice_lines pil ON pil.invoice_id = pi.id
                 WHERE pi.source_order_id = w.ref_id AND pi.doc_type = 'sale' AND pil.item_id = w.output_item_id), 0) AS revenue
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE w.status = 'completed' ORDER BY w.completed_at DESC`
  );
  res.json(rows.map((r) => {
    const totalCost = Number(r.total_cost);
    const revenue = Number(r.revenue);
    return { ...r, total_cost: totalCost, revenue, profit: revenue - totalCost };
  }));
}));

module.exports = router;
