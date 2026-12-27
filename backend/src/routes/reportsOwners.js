// طلب R — تقارير شركة إدارة الأملاك للغير (بند 13). كشف حساب المستأجر وأعماره وملخص ضريبة
// المخرجات مُعاد استخدامها من "تقارير العملاء" العامة تماماً كما في طلب K — لا تكرار هنا.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { round2 } = require('../services/money');
const ownerTrust = require('../services/ownerTrust');
const owners = require('../services/owners');
const { getSubledgerBalances } = require('../services/reportsCommon');

const router = express.Router();

function dateRangeParams(req) {
  const { from, to } = req.query;
  if (!from || !to) throw new ApiError(400, 'النطاق الزمني (from/to) مطلوب');
  return [from, to];
}

// 1) كشف حساب مالك تفصيلي لفترة.
router.get('/owners/:ownerEntityId/statement', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { ownerEntityId } = req.params;
  const owner = await owners.getOwner(pool, ownerEntityId);
  const { rows: collections } = await pool.query(
    `SELECT s.*, p.name AS property_name, l.lease_no, inv.number AS invoice_number
     FROM owner_collection_settlements s JOIN properties p ON p.id = s.property_id
     LEFT JOIN leases l ON l.id = s.lease_id LEFT JOIN pos_invoices inv ON inv.id = s.invoice_id
     WHERE s.owner_entity_id = $1 AND s.entry_date >= $2 AND s.entry_date <= $3 AND s.reversed = false
     ORDER BY s.entry_date`,
    [ownerEntityId, from, to]
  );
  const { rows: expenses } = await pool.query(
    `SELECT oe.*, p.name AS property_name FROM owner_expenses oe JOIN properties p ON p.id = oe.property_id
     WHERE oe.owner_entity_id = $1 AND oe.status = 'posted' AND date(oe.created_at) >= $2 AND date(oe.created_at) <= $3 ORDER BY oe.created_at`,
    [ownerEntityId, from, to]
  );
  const { rows: payouts } = await pool.query(
    `SELECT * FROM owner_payouts WHERE owner_entity_id = $1 AND status = 'paid' AND payout_date >= $2 AND payout_date <= $3 ORDER BY payout_date`,
    [ownerEntityId, from, to]
  );
  const { rows: pendingCheques } = await pool.query(
    `SELECT c.*, l.lease_no FROM cheques c LEFT JOIN leases l ON l.id = c.lease_id
     JOIN lease_units lu ON lu.lease_id = l.id JOIN property_units u ON u.id = lu.unit_id
     JOIN property_owners po ON po.property_id = u.property_id
     WHERE po.owner_entity_id = $1 AND c.status IN ('in_hand', 'deposited') GROUP BY c.id`,
    [ownerEntityId]
  );
  const balance = await ownerTrust.getOwnerTrustBalance(pool, ownerEntityId);
  const totalCollected = round2(collections.reduce((s, c) => s + Number(c.owner_share), 0));
  const totalFees = round2(collections.reduce((s, c) => s + Number(c.fee_amount) + Number(c.fee_vat), 0));
  const totalExpenses = round2(expenses.reduce((s, e) => s + Number(e.amount), 0));
  const totalPaidOut = round2(payouts.reduce((s, p) => s + Number(p.amount), 0));
  res.json({ owner, from, to, collections, expenses, payouts, pendingCheques, balance, totalCollected, totalFees, totalExpenses, totalPaidOut });
}));

// 2) أرصدة الملّاك (التزام الأمانات) — يجب أن يساوي مجموعها رصيد حساب 2310 في ميزان المراجعة.
router.get('/owners/balances', asyncHandler(async (req, res) => {
  const account = await owners.getOwnerControlAccount(pool);
  const rows = await getSubledgerBalances(pool, { controlAccountId: account.id, activeOnly: true });
  res.json(rows.map((r) => ({ id: r.id, code: r.code, name: r.name, balance: r.balance })));
}));

// 3) إيراد الشركة من الأتعاب بحسب العقار والمالك.
router.get('/fee-revenue', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT p.name AS property_name, se.name AS owner_name,
       SUM(s.fee_amount) AS fee_total, SUM(s.fee_vat) AS vat_total, COUNT(*) AS collections_count
     FROM owner_collection_settlements s JOIN properties p ON p.id = s.property_id JOIN subledger_entities se ON se.id = s.owner_entity_id
     WHERE s.entry_date >= $1 AND s.entry_date <= $2 AND s.reversed = false
     GROUP BY p.id, p.name, se.id, se.name ORDER BY fee_total DESC`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, fee_total: Number(r.fee_total), vat_total: Number(r.vat_total), collections_count: Number(r.collections_count) })));
}));

// 4) التحصيل والمتأخرات بحسب المالك والعقار.
router.get('/collections-by-owner', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT se.name AS owner_name, p.name AS property_name, SUM(s.collected_amount) AS collected, SUM(s.owner_share) AS owner_net
     FROM owner_collection_settlements s JOIN properties p ON p.id = s.property_id JOIN subledger_entities se ON se.id = s.owner_entity_id
     WHERE s.entry_date >= $1 AND s.entry_date <= $2 AND s.reversed = false
     GROUP BY se.id, se.name, p.id, p.name ORDER BY se.name`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, collected: Number(r.collected), owner_net: Number(r.owner_net) })));
}));

// 5) الصيانة المفتوحة وتكلفتها (إعادة استخدام work_orders العام مع تصفية property_id).
router.get('/maintenance-open', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT wo.*, p.name AS property_name FROM work_orders wo
     LEFT JOIN owner_expenses oe ON oe.work_order_id = wo.id
     LEFT JOIN properties p ON p.id = oe.property_id
     WHERE wo.status NOT IN ('completed', 'cancelled') AND wo.kind = 'maintenance'
     ORDER BY wo.created_at DESC`
  );
  res.json(rows);
}));

// 6) المحصَّل والمصروف والمحوَّل للملّاك (ملخص عام للفترة).
router.get('/cash-flow-summary', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows: collected } = await pool.query(
    `SELECT COALESCE(SUM(collected_amount), 0) AS total FROM owner_collection_settlements WHERE entry_date >= $1 AND entry_date <= $2 AND reversed = false`,
    [from, to]
  );
  const { rows: expensed } = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM owner_expenses WHERE status = 'posted' AND date(created_at) >= $1 AND date(created_at) <= $2`,
    [from, to]
  );
  const { rows: paidOut } = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM owner_payouts WHERE status = 'paid' AND payout_date >= $1 AND payout_date <= $2`,
    [from, to]
  );
  res.json({ from, to, totalCollected: Number(collected[0].total), totalExpensed: Number(expensed[0].total), totalPaidOut: Number(paidOut[0].total) });
}));

// 7) قوائم العملاء المحتملين ومعدل التحويل.
router.get('/leads-conversion', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(`SELECT status, COUNT(*)::int AS n FROM leads GROUP BY status`);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const contracted = rows.find((r) => r.status === 'contract')?.n || 0;
  res.json({ byStatus: rows, total, contracted, conversionRate: total > 0 ? round2((contracted / total) * 100) : 0 });
}));

// 8) عمولات التأجير والبيع (البيع مؤجَّل — انظر تعليق migration 055؛ هذا التقرير لعمولات التأجير/التجديد فقط الآن).
router.get('/leasing-commissions', asyncHandler(async (req, res) => {
  const [from, to] = dateRangeParams(req);
  const { rows } = await pool.query(
    `SELECT je.entry_date, je.description, je.source_type, jl.credit AS commission_amount
     FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id
     JOIN accounts a ON a.id = jl.account_id
     WHERE je.source_type = 'owner_leasing_commission' AND a.code = '4210' AND je.entry_date >= $1 AND je.entry_date <= $2
     ORDER BY je.entry_date DESC`,
    [from, to]
  );
  res.json(rows.map((r) => ({ ...r, commission_amount: Number(r.commission_amount) })));
}));

module.exports = router;
