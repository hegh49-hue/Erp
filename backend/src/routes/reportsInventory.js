// تقارير الأصناف والمخزون. "الأكثر/الأقل مبيعاً" reuses the existing
// /reports/pos-sales-by-item (already sorted by revenue desc — "الأقل" is the same rows
// read ascending). "تقرير مجموعات الأصناف" groups by items.category, which is a free-text
// column in this schema — there is no formal item-groups/sub-groups table yet, so this
// report is labelled as grouping by that text field, not a real group hierarchy.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { nearExpiryBatches } = require('../services/units');
const { availableQty } = require('../services/stockReservations');
const { round2 } = require('../services/money');

const router = express.Router();

// ---------- أرصدة الدفعات/الرولات (كمية متبقية من أصل) — common-foundations Phase 2 ----------
router.get('/batch-balance', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.*, i.name AS item_name, i.sku, i.unit, e.name AS warehouse_name
     FROM item_batches b JOIN items i ON i.id = b.item_id JOIN subledger_entities e ON e.id = b.warehouse_id
     WHERE b.status = 'in_stock' ORDER BY i.name, b.batch_no`
  );
  res.json(rows.map((r) => ({ ...r, original_qty: Number(r.original_qty), remaining_qty: Number(r.remaining_qty) })));
}));

// ---------- الدفعات القريبة من الانتهاء ----------
router.get('/near-expiry', asyncHandler(async (req, res) => {
  const { rows: companyRows } = await pool.query('SELECT default_expiry_alert_days FROM companies ORDER BY created_at LIMIT 1');
  const threshold = Number(req.query.days) || companyRows[0]?.default_expiry_alert_days || 30;
  const rows = await nearExpiryBatches(pool, threshold);
  res.json(rows.map((r) => ({ ...r, remaining_qty: Number(r.remaining_qty), days_left: Math.floor(Number(r.days_left)) })));
}));

// ---------- تتبع الأرقام التسلسلية ----------
router.get('/serials', asyncHandler(async (req, res) => {
  const { status, itemId } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND s.status = $${params.length}`; }
  if (itemId) { params.push(itemId); where += ` AND s.item_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT s.*, i.name AS item_name, i.sku, e.name AS warehouse_name
     FROM item_serials s JOIN items i ON i.id = s.item_id LEFT JOIN subledger_entities e ON e.id = s.warehouse_id
     WHERE ${where} ORDER BY i.name, s.serial_no`,
    params
  );
  res.json(rows);
}));

// ---------- المحجوز مقابل المتاح ----------
router.get('/reserved-vs-available', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT sb.item_id, sb.warehouse_id, i.name AS item_name, i.sku, e.name AS warehouse_name, sb.qty AS balance
     FROM stock_balances sb JOIN items i ON i.id = sb.item_id JOIN subledger_entities e ON e.id = sb.warehouse_id
     WHERE sb.qty <> 0 OR EXISTS (SELECT 1 FROM stock_reservations r WHERE r.item_id = sb.item_id AND r.warehouse_id = sb.warehouse_id AND r.status = 'active')
     ORDER BY i.name`
  );
  const result = [];
  for (const r of rows) {
    const available = await availableQty(pool, r.item_id, r.warehouse_id, null);
    const balance = Number(r.balance);
    if (balance === available) continue; // nothing reserved for this item+warehouse — not interesting in this report
    result.push({ item_name: r.item_name, sku: r.sku, warehouse_name: r.warehouse_name, balance, reserved: round2(balance - available), available });
  }
  res.json(result);
}));

// ---------- الهالك حسب السبب والصنف ----------
router.get('/waste-by-reason', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const params = [];
  let where = "d.status = 'posted'";
  if (from) { params.push(from); where += ` AND d.doc_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND d.doc_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT r.label AS reason, i.name AS item_name, i.sku, SUM(l.qty) AS qty, SUM(l.line_value) AS value, COUNT(DISTINCT d.id) AS doc_count
     FROM waste_document_lines l JOIN waste_documents d ON d.id = l.doc_id JOIN waste_reasons r ON r.id = d.reason_id JOIN items i ON i.id = l.item_id
     WHERE ${where} GROUP BY r.label, i.name, i.sku ORDER BY r.label, i.name`,
    params
  );
  res.json(rows.map((x) => ({ ...x, qty: Number(x.qty), value: Number(x.value), doc_count: Number(x.doc_count) })));
}));

// ---------- الهالك كنسبة من المشتريات — طلب D (خضار وفواكه). قيمة التالف لكل صنف مقابل
// قيمة ما اشتُري من نفس الصنف في نفس الفترة، بنفس نطاق التاريخ وعلى posted فقط لكلا الطرفين. ----------
router.get('/waste-vs-purchases', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const params = [];
  let wasteWhere = "d.status = 'posted'";
  let purchWhere = "pi.status = 'posted'";
  if (from) { params.push(from); wasteWhere += ` AND d.doc_date >= $${params.length}`; purchWhere += ` AND pi.invoice_date >= $${params.length}`; }
  if (to) { params.push(to); wasteWhere += ` AND d.doc_date <= $${params.length}`; purchWhere += ` AND pi.invoice_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `WITH waste AS (
       SELECT l.item_id, SUM(l.qty) AS waste_qty, SUM(l.line_value) AS waste_value
       FROM waste_document_lines l JOIN waste_documents d ON d.id = l.doc_id
       WHERE ${wasteWhere} GROUP BY l.item_id
     ), purchases AS (
       SELECT l.item_id, SUM(l.qty) AS purchase_qty, SUM(l.line_subtotal) AS purchase_value
       FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.invoice_id
       WHERE ${purchWhere} GROUP BY l.item_id
     )
     SELECT i.id AS item_id, i.name AS item_name, i.sku,
       COALESCE(w.waste_qty, 0) AS waste_qty, COALESCE(w.waste_value, 0) AS waste_value,
       COALESCE(p.purchase_qty, 0) AS purchase_qty, COALESCE(p.purchase_value, 0) AS purchase_value
     FROM items i JOIN waste w ON w.item_id = i.id LEFT JOIN purchases p ON p.item_id = i.id
     ORDER BY waste_value DESC`,
    params
  );
  res.json(rows.map((r) => {
    const wasteValue = Number(r.waste_value), purchaseValue = Number(r.purchase_value);
    return { ...r, waste_qty: Number(r.waste_qty), waste_value: round2(wasteValue), purchase_qty: Number(r.purchase_qty), purchase_value: round2(purchaseValue), waste_percent_of_purchases: purchaseValue > 0 ? round2((wasteValue / purchaseValue) * 100) : null };
  }));
}));

// ---------- بطاقة صنف ----------
router.get('/item-card/:itemId', asyncHandler(async (req, res) => {
  const { itemId } = req.params;
  const { rows: itemRows } = await pool.query('SELECT * FROM items WHERE id = $1', [itemId]);
  const item = itemRows[0];
  const { rows: balances } = await pool.query(
    `SELECT sb.warehouse_id, se.name AS warehouse_name, sb.qty, sb.avg_cost
     FROM stock_balances sb JOIN subledger_entities se ON se.id = sb.warehouse_id
     WHERE sb.item_id = $1 ORDER BY se.name`,
    [itemId]
  );
  const { rows: moves } = await pool.query(
    `SELECT sm.move_date, sm.move_type, sm.qty, sm.unit_cost, sm.ref_type, se.name AS warehouse_name, sm.note
     FROM stock_moves sm JOIN subledger_entities se ON se.id = sm.warehouse_id
     WHERE sm.item_id = $1 ORDER BY sm.move_date DESC, sm.created_at DESC LIMIT 500`,
    [itemId]
  );
  res.json({
    item,
    balances: balances.map((b) => ({ ...b, qty: Number(b.qty), avg_cost: Number(b.avg_cost) })),
    totalQty: balances.reduce((s, b) => s + Number(b.qty), 0),
    moves: moves.map((m) => ({ ...m, qty: Number(m.qty), unit_cost: Number(m.unit_cost) })),
  });
}));

// ---------- أرصدة المخزون وقيمته ----------
router.get('/stock-valuation', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.id AS item_id, i.sku, i.name, i.category, i.unit,
       COALESCE(SUM(sb.qty), 0)::numeric AS qty,
       COALESCE(SUM(sb.qty * sb.avg_cost), 0)::numeric AS value
     FROM items i LEFT JOIN stock_balances sb ON sb.item_id = i.id
     WHERE i.is_stock_tracked
     GROUP BY i.id, i.sku, i.name, i.category, i.unit
     ORDER BY i.name`
  );
  const mapped = rows.map((r) => ({ ...r, qty: Number(r.qty), value: Number(r.value) }));
  res.json({ rows: mapped, totalValue: mapped.reduce((s, r) => s + r.value, 0) });
}));

// ---------- الأصناف الراكدة (لا حركة خلال N يوماً) ----------
router.get('/stale-items', asyncHandler(async (req, res) => {
  const withinDays = Math.max(1, Number(req.query.withinDays) || 90);
  const { rows } = await pool.query(
    `SELECT i.id AS item_id, i.sku, i.name, i.category,
       COALESCE(SUM(sb.qty), 0)::numeric AS qty,
       MAX(sm.move_date) AS last_move_date
     FROM items i
     LEFT JOIN stock_balances sb ON sb.item_id = i.id
     LEFT JOIN stock_moves sm ON sm.item_id = i.id
     WHERE i.is_stock_tracked AND i.is_active
     GROUP BY i.id, i.sku, i.name, i.category
     HAVING MAX(sm.move_date) IS NULL OR date(MAX(sm.move_date)) <= date('now', '-' || $1 || ' days')
     ORDER BY last_move_date`,
    [withinDays]
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty) })));
}));

// ---------- الأصناف تحت حد الطلب ----------
router.get('/under-reorder-point', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.id AS item_id, i.sku, i.name, i.category, i.reorder_point,
       COALESCE(SUM(sb.qty), 0)::numeric AS qty
     FROM items i LEFT JOIN stock_balances sb ON sb.item_id = i.id
     WHERE i.is_stock_tracked AND i.is_active AND i.reorder_point > 0
     GROUP BY i.id, i.sku, i.name, i.category, i.reorder_point
     HAVING COALESCE(SUM(sb.qty), 0) <= i.reorder_point
     ORDER BY i.name`
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), reorder_point: Number(r.reorder_point) })));
}));

// ---------- ربحية الأصناف ----------
router.get('/profitability', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const { rows } = await pool.query(
    `SELECT i.id AS item_id, i.sku, i.name, i.category,
       COALESCE(SUM(CASE WHEN inv.doc_type = 'sale' THEN l.qty ELSE -l.qty END), 0)::numeric AS qty,
       COALESCE(SUM(CASE WHEN inv.doc_type = 'sale' THEN l.qty * l.unit_price ELSE -(l.qty * l.unit_price) END), 0)::numeric AS revenue,
       COALESCE(SUM(CASE WHEN inv.doc_type = 'sale' THEN l.qty * l.unit_cost ELSE -(l.qty * l.unit_cost) END), 0)::numeric AS cost
     FROM pos_invoice_lines l
     JOIN pos_invoices inv ON inv.id = l.invoice_id
     JOIN items i ON i.id = l.item_id
     WHERE ($1::date IS NULL OR inv.business_date >= $1) AND ($2::date IS NULL OR inv.business_date <= $2)
     GROUP BY i.id, i.sku, i.name, i.category
     ORDER BY (SUM(CASE WHEN inv.doc_type = 'sale' THEN l.qty * l.unit_price ELSE -(l.qty * l.unit_price) END)
             - SUM(CASE WHEN inv.doc_type = 'sale' THEN l.qty * l.unit_cost ELSE -(l.qty * l.unit_cost) END)) DESC`,
    [from || null, to || null]
  );
  const mapped = rows.map((r) => {
    const revenue = Number(r.revenue), cost = Number(r.cost);
    const profit = revenue - cost;
    return { ...r, qty: Number(r.qty), revenue, cost, profit, marginPct: revenue !== 0 ? (profit / revenue) * 100 : 0 };
  });
  res.json(mapped);
}));

// ---------- جرد وتسوية المخزون ----------
router.get('/stock-counts', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT sc.id, sc.count_date, sc.status, se.name AS warehouse_name,
       (SELECT COUNT(*) FROM stock_count_lines scl WHERE scl.count_id = sc.id) AS line_count,
       (SELECT COALESCE(SUM((COALESCE(scl.counted_qty, scl.system_qty) - scl.system_qty) * scl.unit_cost), 0) FROM stock_count_lines scl WHERE scl.count_id = sc.id) AS adjustment_value
     FROM stock_counts sc JOIN subledger_entities se ON se.id = sc.warehouse_id
     ORDER BY sc.count_date DESC`
  );
  res.json(rows.map((r) => ({ ...r, line_count: Number(r.line_count), adjustment_value: Number(r.adjustment_value) })));
}));

router.get('/stock-counts/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: lines } = await pool.query(
    `SELECT i.name, i.sku, i.unit, scl.system_qty, scl.counted_qty, scl.unit_cost
     FROM stock_count_lines scl JOIN items i ON i.id = scl.item_id
     WHERE scl.count_id = $1 ORDER BY i.name`,
    [id]
  );
  res.json(lines.map((l) => ({
    ...l, system_qty: Number(l.system_qty), counted_qty: l.counted_qty == null ? null : Number(l.counted_qty), unit_cost: Number(l.unit_cost),
    variance: (l.counted_qty == null ? 0 : Number(l.counted_qty)) - Number(l.system_qty),
  })));
}));

// ---------- رصيد الأقمشة حسب اللون ودفعة الصبغ (بالمتر/الرول) — fabric/tailoring Phase 1.
// Joins the generic item_batches (a roll = one batch; batch_no = roll #, lot_number = dye
// lot, remaining_qty already in the roll's own unit, usually متر) to the generic
// custom_field_values (fabric_color, seeded in migration 035) — no new fabric-specific table
// or column needed, both mechanisms already existed generically. ----------
router.get('/fabric-balance', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.id AS batch_id, i.id AS item_id, i.name AS item_name, i.sku, e.name AS warehouse_name,
       b.batch_no, b.lot_number, b.original_qty, b.remaining_qty, u.code AS unit_code, u.name_ar AS unit_name,
       (SELECT v.value_text FROM custom_field_values v JOIN custom_field_defs d ON d.id = v.field_def_id
        WHERE d.entity_type = 'item' AND d.field_key = 'fabric_color' AND v.entity_id = i.id) AS color
     FROM item_batches b
     JOIN items i ON i.id = b.item_id
     JOIN subledger_entities e ON e.id = b.warehouse_id
     LEFT JOIN units u ON u.id = b.unit_id
     WHERE b.status = 'in_stock'
     ORDER BY color, i.name, b.batch_no`
  );
  const mapped = rows.map((r) => ({ ...r, original_qty: Number(r.original_qty), remaining_qty: Number(r.remaining_qty) }));
  const byColor = new Map();
  for (const r of mapped) {
    const key = r.color || '(بدون لون محدد)';
    const agg = byColor.get(key) || { color: key, roll_count: 0, total_remaining: 0 };
    agg.roll_count += 1; agg.total_remaining = Math.round((agg.total_remaining + r.remaining_qty) * 1000) / 1000;
    byColor.set(key, agg);
  }
  res.json({ rolls: mapped, byColor: [...byColor.values()] });
}));

// ---------- حركة الرولات/الدفعات (كل حركة مخزون مرتبطة برول أو دفعة) ----------
router.get('/roll-movement', asyncHandler(async (req, res) => {
  const { from, to, itemId } = req.query;
  const params = [];
  let where = 'sm.batch_id IS NOT NULL';
  if (from) { params.push(from); where += ` AND sm.move_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND sm.move_date <= $${params.length}`; }
  if (itemId) { params.push(itemId); where += ` AND sm.item_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT sm.move_date, sm.move_type, sm.qty, sm.unit_cost, sm.ref_type, sm.note,
       i.name AS item_name, e.name AS warehouse_name, b.batch_no, b.lot_number
     FROM stock_moves sm
     JOIN items i ON i.id = sm.item_id
     JOIN subledger_entities e ON e.id = sm.warehouse_id
     JOIN item_batches b ON b.id = sm.batch_id
     WHERE ${where}
     ORDER BY sm.move_date DESC, sm.created_at DESC LIMIT 1000`,
    params
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), unit_cost: Number(r.unit_cost) })));
}));

// ---------- تقرير مجموعات الأصناف (بحسب حقل الفئة النصي) ----------
router.get('/by-category', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.category,
       COUNT(*)::int AS item_count,
       COALESCE(SUM(sb.qty), 0)::numeric AS total_qty,
       COALESCE(SUM(sb.qty * sb.avg_cost), 0)::numeric AS total_value
     FROM items i LEFT JOIN stock_balances sb ON sb.item_id = i.id
     WHERE i.is_active
     GROUP BY i.category ORDER BY i.category`
  );
  res.json(rows.map((r) => ({ ...r, total_qty: Number(r.total_qty), total_value: Number(r.total_value) })));
}));

module.exports = router;
