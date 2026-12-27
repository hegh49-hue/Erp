// تقارير صالون التجميل (طلب I). نفس نمط كل تقارير هذا التطبيق — JSON عادي، وتصدير Excel/PDF
// يحدث بشكل عام من الواجهة عبر renderGenericReport (لا كود تصدير خاص هنا).
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');

const router = express.Router();

function dateRangeConds(req, params, conds, column) {
  const { from, to } = req.query;
  if (from) { params.push(from); conds.push(`${column} >= $${params.length}`); }
  if (to) { params.push(to); conds.push(`${column} <= $${params.length}`); }
}

// 1) الخدمات بحسب الموظف/الفئة/الفترة.
router.get('/services-by-staff-category', asyncHandler(async (req, res) => {
  const params = []; const conds = [`i.nature = 'service'`];
  dateRangeConds(req, params, conds, 'p.business_date');
  const { rows } = await pool.query(
    `SELECT e.name AS staff_name, i.category, COUNT(*)::int AS service_count,
       COALESCE(SUM(l.unit_price * l.entered_qty), 0) AS revenue
     FROM pos_invoice_lines l
     JOIN pos_invoices p ON p.id = l.invoice_id
     JOIN items i ON i.id = l.item_id
     LEFT JOIN subledger_entities e ON e.id = l.staff_entity_id
     WHERE ${conds.join(' AND ')}
     GROUP BY e.name, i.category ORDER BY e.name, i.category`,
    params
  );
  res.json(rows.map((r) => ({ ...r, revenue: Math.round(Number(r.revenue) * 100) / 100 })));
}));

// 2) العمولات بحسب الموظف/الفترة (من staff_payable_accruals، مربوطة بتاريخ الفاتورة لا تاريخ
// الترحيل حتى تطابق فلترة بقية التقارير بنفس "فترة البيع").
router.get('/commissions-by-staff', asyncHandler(async (req, res) => {
  const params = []; const conds = [`a.kind = 'commission'`];
  dateRangeConds(req, params, conds, 'p.business_date');
  const { rows } = await pool.query(
    `SELECT e.name AS staff_name, COUNT(*)::int AS invoice_count, COALESCE(SUM(a.amount), 0) AS total_commission
     FROM staff_payable_accruals a
     JOIN subledger_entities e ON e.id = a.employee_entity_id
     LEFT JOIN pos_invoices p ON a.source_type = 'pos_invoice' AND p.id = a.source_id
     WHERE ${conds.join(' AND ')}
     GROUP BY e.name ORDER BY total_commission DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_commission: Math.round(Number(r.total_commission) * 100) / 100 })));
}));

// 3) المواعيد الملغاة/لم تحضر خلال فترة.
router.get('/appointments-cancelled-no-show', asyncHandler(async (req, res) => {
  const params = []; const conds = [`a.status IN ('cancelled','no_show')`];
  dateRangeConds(req, params, conds, 'date(a.starts_at)');
  const { rows } = await pool.query(
    `SELECT a.appointment_type, a.status, a.starts_at, e.name AS resource_name, c.name AS customer_name, a.note
     FROM appointments a
     LEFT JOIN subledger_entities e ON e.id = a.resource_id
     LEFT JOIN subledger_entities c ON c.id = a.customer_entity_id
     WHERE ${conds.join(' AND ')} ORDER BY a.starts_at DESC`,
    params
  );
  res.json(rows);
}));

// 4) استهلاك المكوّنات الفعلي مقابل المخطط (معادلة الوصفة الحالية × الكمية المُباعة). المخطط
// يُعاد حسابه من bom_lines الحالية وقت التقرير، لا من وصفة محفوظة وقت البيع — نفس القيد
// المذكور في وصف هذا التقرير أدناه، ولا يحتاج عموداً جديداً لأن الوصفات نادراً ما تتغيّر.
router.get('/consumable-actual-vs-planned', asyncHandler(async (req, res) => {
  const params = []; const conds = [`i.nature = 'service'`];
  dateRangeConds(req, params, conds, 'p.business_date');
  const { rows } = await pool.query(
    `SELECT i.name AS service_name, comp.name AS component_name, p.business_date,
       (bl.qty * l.qty / b.output_qty) AS planned_qty,
       COALESCE((SELECT SUM(sm.qty) FROM stock_moves sm WHERE sm.ref_type = 'pos_sale_bom' AND sm.item_id = comp.id AND sm.move_date = p.business_date), 0) AS actual_qty_same_day_all_lines
     FROM pos_invoice_lines l
     JOIN pos_invoices p ON p.id = l.invoice_id
     JOIN items i ON i.id = l.item_id
     JOIN boms b ON b.output_item_id = i.id AND b.is_active
     JOIN bom_lines bl ON bl.bom_id = b.id
     JOIN items comp ON comp.id = bl.component_item_id
     WHERE ${conds.join(' AND ')}
     ORDER BY p.business_date DESC, i.name`,
    params
  );
  res.json(rows.map((r) => ({ ...r, planned_qty: Math.round(Number(r.planned_qty) * 1000) / 1000 })));
}));

// 5) ربحية كل خدمة (الإيراد الصافي ناقص تكلفة المكوّنات المُستهلَكة فعلياً — unit_cost مسجَّل
// أصلاً على كل سطر فاتورة وقت البيع).
router.get('/service-profitability', asyncHandler(async (req, res) => {
  const params = []; const conds = [`i.nature = 'service'`];
  dateRangeConds(req, params, conds, 'p.business_date');
  const { rows } = await pool.query(
    `SELECT i.name AS service_name, i.category, COUNT(*)::int AS times_sold,
       COALESCE(SUM(CASE WHEN l.taxable THEN l.unit_price / 1.15 ELSE l.unit_price END * l.entered_qty), 0) AS net_revenue,
       COALESCE(SUM(l.unit_cost * l.qty), 0) AS cost
     FROM pos_invoice_lines l
     JOIN pos_invoices p ON p.id = l.invoice_id
     JOIN items i ON i.id = l.item_id
     WHERE ${conds.join(' AND ')}
     GROUP BY i.id, i.name, i.category ORDER BY net_revenue DESC`,
    params
  );
  res.json(rows.map((r) => ({
    ...r, net_revenue: Math.round(Number(r.net_revenue) * 100) / 100, cost: Math.round(Number(r.cost) * 100) / 100,
    profit: Math.round((Number(r.net_revenue) - Number(r.cost)) * 100) / 100,
  })));
}));

// 6) أرصدة التزامات الباقات والقسائم (deposits.kind IN ('package','voucher'), status='open').
router.get('/package-voucher-balances', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.kind, d.voucher_code, d.total_sessions, d.consumed_sessions, d.expires_at, c.name AS customer_name,
       COALESCE((SELECT SUM(amount) FROM deposit_payments WHERE deposit_id = d.id), 0) AS collected,
       COALESCE((SELECT SUM(settled_total) FROM deposit_settlements WHERE deposit_id = d.id), 0) AS settled
     FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE d.kind IN ('package', 'voucher') AND d.status = 'open' ORDER BY d.created_at DESC`
  );
  res.json(rows.map((r) => ({
    ...r, collected: Number(r.collected), settled: Number(r.settled),
    remaining: Math.round((Number(r.collected) - Number(r.settled)) * 100) / 100,
    remaining_sessions: r.total_sessions != null ? r.total_sessions - r.consumed_sessions : null,
  })).filter((r) => r.remaining > 0.009));
}));

// 7) مبيعات المنتجات (أصناف سلعية غير خدمية — تُباع بجانب الخدمات على نفس الفاتورة).
router.get('/product-sales', asyncHandler(async (req, res) => {
  const params = []; const conds = [`i.nature = 'goods'`];
  dateRangeConds(req, params, conds, 'p.business_date');
  const { rows } = await pool.query(
    `SELECT i.name AS item_name, i.category, SUM(l.entered_qty) AS qty_sold,
       COALESCE(SUM(l.unit_price * l.entered_qty), 0) AS revenue
     FROM pos_invoice_lines l
     JOIN pos_invoices p ON p.id = l.invoice_id
     JOIN items i ON i.id = l.item_id
     WHERE ${conds.join(' AND ')}
     GROUP BY i.id, i.name, i.category ORDER BY revenue DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, qty_sold: Number(r.qty_sold), revenue: Math.round(Number(r.revenue) * 100) / 100 })));
}));

// 8) أفضل العملاء بحسب عدد الزيارات/الإنفاق خلال فترة.
router.get('/top-customers', asyncHandler(async (req, res) => {
  const params = []; const conds = [`p.customer_id IS NOT NULL`];
  dateRangeConds(req, params, conds, 'p.business_date');
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const { rows } = await pool.query(
    `SELECT c.id AS customer_id, c.name AS customer_name, COUNT(*)::int AS visit_count, COALESCE(SUM(p.total), 0) AS total_spend
     FROM pos_invoices p JOIN subledger_entities c ON c.id = p.customer_id
     WHERE ${conds.join(' AND ')}
     GROUP BY c.id, c.name ORDER BY total_spend DESC LIMIT ${limit}`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_spend: Math.round(Number(r.total_spend) * 100) / 100 })));
}));

// 9) العملاء المتراجعون (لم تُسجَّل لهم زيارة خلال آخر withinDays يوماً، ولديهم زيارة واحدة
// على الأقل قبل ذلك — عميل لم يزر إطلاقاً ليس "متراجعاً"، فهو ببساطة عميل جديد لم يُحجَز له).
router.get('/lapsed-customers', asyncHandler(async (req, res) => {
  const withinDays = Math.max(1, Number(req.query.withinDays) || 60);
  const { rows } = await pool.query(
    `SELECT c.id AS customer_id, c.name AS customer_name, c.extra->>'phone' AS phone,
       MAX(p.business_date) AS last_visit, COUNT(*)::int AS total_visits
     FROM pos_invoices p JOIN subledger_entities c ON c.id = p.customer_id
     WHERE p.customer_id IS NOT NULL
     GROUP BY c.id, c.name, c.extra
     HAVING date(MAX(p.business_date)) <= date('now', '-' || $1 || ' days')
     ORDER BY last_visit`,
    [withinDays]
  );
  res.json(rows);
}));

module.exports = router;
