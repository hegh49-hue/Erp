// تقارير مكتب خدمات وتعقيب معاملات (طلب G). نفس نمط كل تقارير هذا التطبيق — JSON عادي، وتصدير
// Excel/PDF يحدث بشكل عام من الواجهة عبر renderGenericReport (لا كود تصدير خاص هنا).
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');

const router = express.Router();

router.get('/transactions', asyncHandler(async (req, res) => {
  const { status, agentId, customerId, serviceId, from, to } = req.query;
  const conds = [`w.kind = 'govt_transaction'`];
  const params = [];
  if (status) { params.push(status); conds.push(`w.status = $${params.length}`); }
  if (agentId) { params.push(agentId); conds.push(`w.agent_entity_id = $${params.length}`); }
  if (customerId) { params.push(customerId); conds.push(`w.customer_entity_id = $${params.length}`); }
  if (serviceId) { params.push(serviceId); conds.push(`w.govt_service_id = $${params.length}`); }
  if (from) { params.push(from); conds.push(`date(w.created_at) >= $${params.length}`); }
  if (to) { params.push(to); conds.push(`date(w.created_at) <= $${params.length}`); }
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.status, date(w.created_at) AS created_date, w.due_date,
       s.label AS stage_label, c.name AS customer_name, a.name AS agent_name, g.name AS service_name, g.code AS service_code
     FROM work_orders w
     LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     LEFT JOIN subledger_entities a ON a.id = w.agent_entity_id
     LEFT JOIN govt_services g ON g.id = w.govt_service_id
     WHERE ${conds.join(' AND ')} ORDER BY w.created_at DESC`,
    params
  );
  res.json(rows);
}));

router.get('/overdue', asyncHandler(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT w.doc_no, w.due_date, CAST(julianday($1) - julianday(w.due_date) AS INTEGER) AS days_overdue,
       s.label AS stage_label, c.name AS customer_name, a.name AS agent_name, g.name AS service_name
     FROM work_orders w
     LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     LEFT JOIN subledger_entities a ON a.id = w.agent_entity_id
     LEFT JOIN govt_services g ON g.id = w.govt_service_id
     WHERE w.kind = 'govt_transaction' AND w.status NOT IN ('completed','cancelled') AND w.due_date IS NOT NULL AND w.due_date < $1
     ORDER BY w.due_date`,
    [today]
  );
  res.json(rows);
}));

// كشف تسوية أموال الأمانة (مُستلَم/مسحوب موزَّع على المعاملات/متبقٍ) لكل أمانة مفتوحة أو
// مُسوَّاة — يعيد استخدام نفس استعلام services/deposits.js's trustFundStatement لكل صف بدل
// استعلام SQL موازٍ.
router.get('/trust-balances', asyncHandler(async (req, res) => {
  const dep = require('../services/deposits');
  const { rows: deposits } = await pool.query(
    `SELECT d.*, c.name AS customer_name FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id WHERE d.kind = 'trust' ORDER BY d.created_at DESC`
  );
  const detailed = await Promise.all(deposits.map(async (d) => {
    const statement = await dep.trustFundStatement(pool, d.id);
    return { customer_name: d.customer_name, status: d.status, received: statement.received, remaining: statement.remaining, transactions_count: statement.byTransaction.length };
  }));
  res.json(detailed);
}));

router.get('/uninvoiced-expenses', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT e.authority, e.amount, e.reference_no, date(e.created_at) AS paid_date, c.name AS customer_name, w.doc_no
     FROM onbehalf_expenses e JOIN subledger_entities c ON c.id = e.customer_entity_id LEFT JOIN work_orders w ON w.id = e.work_order_id
     WHERE e.is_invoiced = false ORDER BY e.created_at`
  );
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  res.json({ rows, total: Math.round(total * 100) / 100 });
}));

router.get('/revenue-by-service', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const conds = [`gic.component = 'office_fee'`];
  const params = [];
  if (from) { params.push(from); conds.push(`date(pi.issued_at) >= $${params.length}`); }
  if (to) { params.push(to); conds.push(`date(pi.issued_at) <= $${params.length}`); }
  const { rows } = await pool.query(
    `SELECT g.name AS service_name, g.code AS service_code, COUNT(*)::int AS invoice_count, SUM(gic.net_amount) AS net_revenue, SUM(gic.vat_amount) AS vat
     FROM govt_invoice_components gic
     JOIN pos_invoices pi ON pi.id = gic.invoice_id
     JOIN work_orders w ON w.id = gic.work_order_id
     LEFT JOIN govt_services g ON g.id = w.govt_service_id
     WHERE ${conds.join(' AND ')} GROUP BY g.id, g.name, g.code ORDER BY net_revenue DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, net_revenue: Number(r.net_revenue), vat: Number(r.vat) })));
}));

router.get('/recurring-contracts-due', asyncHandler(async (req, res) => {
  const days = Math.max(0, Number(req.query.days) || 30);
  const { rows } = await pool.query(
    `SELECT rc.description, rc.period_type, rc.amount, rc.next_invoice_date, rc.end_date, rc.status, c.name AS customer_name,
       CAST(julianday(rc.next_invoice_date) - julianday(date('now')) AS INTEGER) AS days_until_due
     FROM recurring_contracts rc JOIN subledger_entities c ON c.id = rc.customer_entity_id
     WHERE rc.status = 'active' AND julianday(rc.next_invoice_date) - julianday(date('now')) <= $1
     ORDER BY rc.next_invoice_date`,
    [days]
  );
  res.json(rows);
}));

// تقرير شهري للإنتاجية والعمولة لكل معقّب — عمولة محسوبة فقط على معاملات هذا القطاع (مرتبطة
// بأمر عمل kind='govt_transaction'، وليس أي فاتورة أخرى قد تحمل commission_amount من آلية
// عمولات البائعين في طلب الملابس).
router.get('/agent-commissions', asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const conds = [`w.kind = 'govt_transaction'`, `pi.salesperson_id IS NOT NULL`];
  const params = [];
  if (from) { params.push(from); conds.push(`date(pi.issued_at) >= $${params.length}`); }
  if (to) { params.push(to); conds.push(`date(pi.issued_at) <= $${params.length}`); }
  const { rows } = await pool.query(
    `SELECT a.name AS agent_name, COUNT(*)::int AS transaction_count, SUM(pi.total) AS total_billed, SUM(pi.commission_amount) AS total_commission
     FROM pos_invoices pi
     JOIN work_orders w ON w.id = pi.source_work_order_id
     JOIN subledger_entities a ON a.id = pi.salesperson_id
     WHERE ${conds.join(' AND ')} GROUP BY a.id, a.name ORDER BY total_commission DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_billed: Number(r.total_billed), total_commission: Number(r.total_commission) })));
}));

module.exports = router;
