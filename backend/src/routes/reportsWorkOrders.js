// تقارير أوامر العمل العامة — common-foundations Phase 3. Same generic report-engine pattern
// as every other reports/*.js file (plain JSON; Excel/PDF export happens generically on the
// frontend via renderGenericReport).
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { resolveRangeFromQuery } = require('../services/reportRanges');

const router = express.Router();

router.get('/by-stage', asyncHandler(async (req, res) => {
  const { kind } = req.query;
  const params = [];
  let where = 'TRUE';
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT s.label AS stage_label, w.status, COUNT(*)::int AS order_count
     FROM work_orders w LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     WHERE ${where} GROUP BY s.label, w.status ORDER BY s.label`,
    params
  );
  res.json(rows);
}));

router.get('/by-customer', asyncHandler(async (req, res) => {
  const { kind } = req.query;
  const params = [];
  let where = 'TRUE';
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT c.name AS customer_name, COUNT(*)::int AS order_count,
       COALESCE(SUM(w.actual_material_cost + w.actual_labor_cost + w.actual_waste_cost),0) AS total_cost
     FROM work_orders w LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE ${where} GROUP BY c.name ORDER BY order_count DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_cost: Number(r.total_cost) })));
}));

router.get('/by-employee', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { kind } = req.query;
  const params = [];
  let where = 'TRUE';
  if (from) { params.push(from); where += ` AND l.created_at >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND l.created_at <= $${params.length}`; }
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT e.name AS employee_name, e.code AS employee_code, COUNT(*)::int AS entries, SUM(l.hours) AS total_hours, SUM(l.amount) AS total_amount
     FROM work_order_labor l JOIN subledger_entities e ON e.id = l.employee_entity_id
     JOIN work_orders w ON w.id = l.work_order_id
     WHERE ${where} GROUP BY e.id, e.name, e.code ORDER BY total_amount DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_hours: Number(r.total_hours), total_amount: Number(r.total_amount) })));
}));

router.get('/overdue', asyncHandler(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const { kind } = req.query;
  const params = [today];
  let where = 'w.due_date < $1 AND w.status NOT IN (\'completed\',\'cancelled\')';
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT w.*, i.name AS output_item_name, s.label AS stage_label, c.name AS customer_name
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE ${where} ORDER BY w.due_date`,
    params
  );
  res.json(rows);
}));

router.get('/cost-variance', asyncHandler(async (req, res) => {
  const { kind } = req.query;
  const params = [];
  let where = "w.status IN ('in_progress','completed')";
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.kind, i.name AS output_item_name, w.status,
       w.planned_material_cost, w.planned_labor_cost, w.actual_material_cost, w.actual_labor_cost, w.actual_waste_cost
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id
     WHERE ${where} ORDER BY w.created_at DESC`,
    params
  );
  res.json(rows.map((r) => {
    const plannedTotal = Number(r.planned_material_cost) + Number(r.planned_labor_cost);
    const actualTotal = Number(r.actual_material_cost) + Number(r.actual_labor_cost) + Number(r.actual_waste_cost);
    return { ...r, plannedTotal, actualTotal, variance: actualTotal - plannedTotal };
  }));
}));

router.get('/material-consumption', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { kind } = req.query;
  const params = [];
  let where = 'TRUE';
  if (from) { params.push(from); where += ` AND c.created_at >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND c.created_at <= $${params.length}`; }
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT i.name AS item_name, i.sku, COUNT(*)::int AS consume_events, SUM(c.qty) AS total_qty, SUM(c.qty * c.unit_cost) AS total_cost
     FROM work_order_components c JOIN items i ON i.id = c.item_id
     JOIN work_orders w ON w.id = c.work_order_id
     WHERE ${where} GROUP BY i.id, i.name, i.sku ORDER BY total_cost DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_qty: Number(r.total_qty), total_cost: Number(r.total_cost) })));
}));

router.get('/profitability', asyncHandler(async (req, res) => {
  const { kind } = req.query;
  const params = [];
  let where = "w.status = 'completed'";
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.kind, i.name AS output_item_name, c.name AS customer_name, w.produced_qty,
       (w.actual_material_cost + w.actual_labor_cost + w.actual_waste_cost) AS total_cost,
       COALESCE((SELECT SUM(pil.qty * pil.unit_price) FROM pos_invoices pi JOIN pos_invoice_lines pil ON pil.invoice_id = pi.id
                 WHERE (pi.source_order_id = w.ref_id OR pi.source_work_order_id = w.id) AND pi.doc_type = 'sale' AND pil.item_id = w.output_item_id), 0) AS revenue
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE ${where} ORDER BY w.completed_at DESC`,
    params
  );
  res.json(rows.map((r) => {
    const totalCost = Number(r.total_cost);
    const revenue = Number(r.revenue);
    return { ...r, total_cost: totalCost, revenue, profit: revenue - totalCost };
  }));
}));

// أوامر التجميع (مدارس/مصانع) وحالة اكتمالها — percent delivered across all lines of each
// bulk order, reusing bulk_order_lines' own delivered_qty/invoiced_qty columns (no new counters).
router.get('/bulk-orders', asyncHandler(async (req, res) => {
  const { status } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND bo.status = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT bo.id, bo.doc_no, bo.order_date, bo.due_date, bo.status, c.name AS customer_name,
       COALESCE((SELECT SUM(qty) FROM bulk_order_lines WHERE bulk_order_id = bo.id), 0) AS total_qty,
       COALESCE((SELECT SUM(delivered_qty) FROM bulk_order_lines WHERE bulk_order_id = bo.id), 0) AS delivered_qty,
       COALESCE((SELECT SUM(invoiced_qty) FROM bulk_order_lines WHERE bulk_order_id = bo.id), 0) AS invoiced_qty,
       (SELECT COUNT(*)::int FROM bulk_order_lines WHERE bulk_order_id = bo.id) AS line_count
     FROM bulk_orders bo JOIN subledger_entities c ON c.id = bo.customer_entity_id
     WHERE ${where} ORDER BY bo.order_date DESC`,
    params
  );
  res.json(rows.map((r) => {
    const totalQty = Number(r.total_qty);
    const deliveredQty = Number(r.delivered_qty);
    return {
      ...r, total_qty: totalQty, delivered_qty: deliveredQty, invoiced_qty: Number(r.invoiced_qty),
      completionPct: totalQty > 0 ? Math.round((deliveredQty / totalQty) * 10000) / 100 : 0,
    };
  }));
}));

// أوامر العمل بحسب درجة الاستعجال (مشغل نسائي، طلب H).
router.get('/by-urgency', asyncHandler(async (req, res) => {
  const { kind } = req.query;
  const params = [];
  let where = 'TRUE';
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT w.urgency, COUNT(*)::int AS order_count
     FROM work_orders w WHERE ${where} GROUP BY w.urgency ORDER BY CASE w.urgency WHEN 'rush' THEN 1 WHEN 'urgent' THEN 2 ELSE 3 END`,
    params
  );
  res.json(rows);
}));

// أجور العاملين بحسب المرحلة (طلب H) — فلترة لنفس work_order_labor الموجود أصلاً، بحسب
// stage_id بدل التجميع الكلي لكل عامل فقط (الذي يوفّره /by-employee أصلاً).
router.get('/wages-by-stage', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = [];
  let where = 'l.stage_id IS NOT NULL';
  if (from) { params.push(from); where += ` AND l.created_at >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND l.created_at <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT s.label AS stage_label, e.name AS employee_name, COUNT(*)::int AS entries, SUM(l.amount) AS total_amount
     FROM work_order_labor l JOIN work_order_stages s ON s.id = l.stage_id JOIN subledger_entities e ON e.id = l.employee_entity_id
     WHERE ${where} GROUP BY s.id, s.label, e.id, e.name ORDER BY s.sort_order, total_amount DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_amount: Number(r.total_amount) })));
}));

// طلبات التعديل (تعديل ثوب جاهز — order_subtype='alteration') — فلترة لنفس أوامر العمل.
router.get('/alterations', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.status, w.urgency, i.name AS output_item_name, c.name AS customer_name, w.due_date, w.created_at
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE w.order_subtype = 'alteration' ORDER BY w.created_at DESC`
  );
  res.json(rows);
}));

// قماش العملاء المتبقي كأمانة (لم يُرجَع بالكامل بعد) — طلب H، بلا أي صلة بالمخزون عمداً.
router.get('/fabric-bailments', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.*, w.doc_no, c.name AS customer_name
     FROM customer_fabric_bailments b JOIN work_orders w ON w.id = b.work_order_id LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE b.qty > b.returned_qty ORDER BY b.received_at`
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), returned_qty: Number(r.returned_qty), remaining: Number(r.qty) - Number(r.returned_qty) })));
}));

// إيراد المشغل بحسب نوع الخدمة (الصنف المفوتَر) — فواتير أوامر العمل المباشرة فقط
// (pos_invoices.source_work_order_id، الطريقة الأساسية التي تُفوتَر بها أوامر هذا القطاع).
router.get('/revenue-by-service', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = [];
  let where = "pi.doc_type = 'sale' AND pi.source_work_order_id IS NOT NULL";
  if (from) { params.push(from); where += ` AND pi.created_at >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND pi.created_at <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT i.name AS item_name, COUNT(*)::int AS line_count, SUM(pil.qty) AS total_qty, SUM(pil.qty * pil.unit_price) AS total_revenue
     FROM pos_invoice_lines pil JOIN pos_invoices pi ON pi.id = pil.invoice_id JOIN items i ON i.id = pil.item_id
     WHERE ${where} GROUP BY i.id, i.name ORDER BY total_revenue DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_qty: Number(r.total_qty), total_revenue: Number(r.total_revenue) })));
}));

module.exports = router;
