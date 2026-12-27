// تقارير محطة الوقود (طلب J) — JSON فقط؛ تصدير Excel/PDF عام بالكامل عبر js/export.js
// (renderExportButtons/exportReport) تماماً كبقية تقارير النظام، لا كود تصدير هنا إطلاقاً.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');

const router = express.Router();

function dateRangeParams(req) {
  const { from, to } = req.query;
  if (!from || !to) throw new ApiError(400, 'النطاق الزمني (from/to) مطلوب');
  return [from, to];
}

// 1) مبيعات الوقود حسب الطرمبة/المضخة/الخزان/الشفت/الكاشير خلال فترة — من pos_invoice_lines
// المرتبطة بطرمبة فعلياً (نقطة 11)، وليست من قراءات العدّاد (تلك مقارَنة منفصلة أدناه).
router.get('/sales-by-nozzle', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT n.code AS nozzle_code, p.code AS pump_code, w.name AS tank_name, e.name AS cashier_name,
            i.name AS fuel_item_name, SUM(l.qty) AS total_liters, SUM(l.line_total) AS total_amount, COUNT(DISTINCT l.invoice_id) AS invoice_count
     FROM pos_invoice_lines l
     JOIN pos_invoices inv ON inv.id = l.invoice_id
     JOIN fuel_nozzles n ON n.id = l.nozzle_id
     JOIN fuel_pumps p ON p.id = n.pump_id
     JOIN fuel_tanks t ON t.id = n.tank_id
     JOIN subledger_entities w ON w.id = t.warehouse_id
     JOIN items i ON i.id = l.item_id
     LEFT JOIN subledger_entities e ON e.id = inv.cashier_id
     WHERE l.nozzle_id IS NOT NULL AND inv.issued_at >= $1 AND inv.issued_at < $2
     GROUP BY n.code, p.code, w.name, e.name, i.name ORDER BY p.code, n.code`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, total_liters: Number(r.total_liters), total_amount: Number(r.total_amount) })));
}));

// 2) مقارنة المبيعات المقيسة بالعدّاد مقابل المفوترة فعلياً لكل شفت/طرمبة — يكشف فروقاً
// تشغيلية (تسجيل ناقص/زائد) لا تظهر في محاسبة النقدية وحدها.
router.get('/metered-vs-invoiced', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT r.id AS reading_id, n.code AS nozzle_code, p.code AS pump_code, cs.business_date,
            r.liters_sold AS metered_liters, r.price_per_liter,
            COALESCE((SELECT SUM(l.qty) FROM pos_invoice_lines l JOIN pos_invoices inv ON inv.id = l.invoice_id
                      WHERE l.nozzle_id = r.nozzle_id AND inv.issued_at >= cs.opened_at AND inv.issued_at <= COALESCE(cs.closed_at, r.closed_at)), 0) AS invoiced_liters
     FROM fuel_nozzle_readings r
     JOIN fuel_nozzles n ON n.id = r.nozzle_id JOIN fuel_pumps p ON p.id = n.pump_id
     JOIN cashier_shifts cs ON cs.id = r.cashier_shift_id
     WHERE r.closing_reading IS NOT NULL AND cs.business_date >= $1 AND cs.business_date < $2
     ORDER BY cs.business_date DESC, p.code, n.code`,
    [from, to]
  );
  res.json(rows.map((r) => {
    const metered = Number(r.metered_liters); const invoiced = Number(r.invoiced_liters);
    return { ...r, metered_liters: metered, invoiced_liters: invoiced, variance_liters: Number((metered - invoiced).toFixed(3)) };
  }));
}));

// 3) تسويات المطابقة اليومية للخزانات — الفرق ونسبته وتجاوز الحد المسموح.
router.get('/daily-gauge-reconciliation', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT g.*, w.name AS tank_name, t.tolerance_percent
     FROM fuel_daily_gauges g JOIN fuel_tanks t ON t.id = g.tank_id JOIN subledger_entities w ON w.id = t.warehouse_id
     WHERE g.gauge_date >= $1 AND g.gauge_date < $2 ORDER BY g.gauge_date DESC`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, exceeded_tolerance: r.tolerance_percent != null && r.variance_percent != null && Math.abs(Number(r.variance_percent)) > Number(r.tolerance_percent) })));
}));

// 4) استلام الوايتات والفرق عن الفاتورة.
router.get('/tanker-receipts', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT r.*, w.name AS tank_name, s.name AS supplier_name, pi.number AS invoice_number
     FROM fuel_tanker_receipts r JOIN fuel_tanks t ON t.id = r.tank_id JOIN subledger_entities w ON w.id = t.warehouse_id
     JOIN purchase_invoices pi ON pi.id = r.purchase_invoice_id LEFT JOIN subledger_entities s ON s.id = pi.supplier_entity_id
     WHERE r.created_at >= $1 AND r.created_at < $2 ORDER BY r.created_at DESC`,
    [from, to]
  );
  res.json(rows);
}));

// 5) ملخص يومي/شهري للمبيعات مقابل حالياً المخزون — إجمالي اللترات والمبلغ يومياً.
router.get('/daily-summary', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT date(inv.issued_at) AS sale_date, i.name AS fuel_item_name, SUM(l.qty) AS total_liters, SUM(l.line_total) AS total_amount
     FROM pos_invoice_lines l JOIN pos_invoices inv ON inv.id = l.invoice_id JOIN items i ON i.id = l.item_id
     WHERE l.nozzle_id IS NOT NULL AND inv.issued_at >= $1 AND inv.issued_at < $2
     GROUP BY date(inv.issued_at), i.name ORDER BY sale_date DESC`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, total_liters: Number(r.total_liters), total_amount: Number(r.total_amount) })));
}));

// 6) هامش الربح حسب نوع الوقود (السعر الحالي مقابل متوسط التكلفة المرجَّح الفعلي بكل خزان).
router.get('/margin-by-fuel-type', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.name AS fuel_item_name, i.price, sb.avg_cost, w.name AS tank_name, sb.qty AS current_liters
     FROM fuel_tanks t JOIN items i ON i.id = t.fuel_item_id JOIN subledger_entities w ON w.id = t.warehouse_id
     LEFT JOIN stock_balances sb ON sb.item_id = t.fuel_item_id AND sb.warehouse_id = t.warehouse_id
     ORDER BY i.name`
  );
  res.json(rows.map((r) => {
    const price = Number(r.price); const cost = Number(r.avg_cost) || 0;
    return { ...r, price, avg_cost: cost, margin_per_liter: Number((price - cost).toFixed(4)), margin_percent: cost > 0 ? Number((((price - cost) / cost) * 100).toFixed(2)) : null };
  }));
}));

module.exports = router;
