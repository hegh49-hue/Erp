// طلب R — تقارير شركة إدارة الأملاك للغير (بند 13). كشف حساب المستأجر وأعماره وملخص ضريبة
// المخرجات مُعاد استخدامها من "تقارير العملاء" العامة تماماً كما في طلب K — لا تكرار هنا.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { round2 } = require('../services/money');
const ownerTrust = require('../services/ownerTrust');
const owners = require('../services/owners');
const { getSubledgerBalances } = require('../services/reportsCommon');
const { resolveRangeFromQuery, resolveAsOfFromQuery } = require('../services/reportRanges');

const router = express.Router();

// يقبل periodId (فترة السنة المالية) أو from/to، عبر نفس المحلّل المشترك لبقية التقارير.
async function dateRangeParams(req) {
  const { from, to } = await resolveRangeFromQuery(req.query);
  if (!from || !to) throw new ApiError(400, 'النطاق الزمني (from/to) مطلوب');
  return [from, to];
}

// 1) كشف حساب مالك تفصيلي لفترة.
router.get('/owners/:ownerEntityId/statement', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
  const { ownerEntityId } = req.params;
  const [owner] = await owners.redactOwnerBankInfo(pool, req.user, [await owners.getOwner(pool, ownerEntityId)]);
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
  // الحركات نفسها من دفتر الأستاذ (2310 لهذا المالك) لا من جداول المستندات، فيُقفِل الكشف دائماً:
  // افتتاحي + الحركات = ختامي، شاملاً عمولات التأجير وعكس الشيكات المرتجعة.
  const trustAccount = await owners.getOwnerControlAccount(pool);
  const { rows: openingRows } = await pool.query(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0) AS balance FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
     WHERE jl.account_id = $1 AND jl.entity_id = $2 AND je.entry_date < $3`,
    [trustAccount.id, ownerEntityId, from]
  );
  const { rows: ledgerRows } = await pool.query(
    `SELECT je.entry_date, je.description, je.source_type, jl.debit, jl.credit FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
     WHERE jl.account_id = $1 AND jl.entity_id = $2 AND je.entry_date >= $3 AND je.entry_date <= $4 ORDER BY je.entry_date, je.created_at`,
    [trustAccount.id, ownerEntityId, from, to]
  );
  const openingBalance = round2(Number(openingRows[0].balance));
  let running = openingBalance;
  const movements = ledgerRows.map((r) => {
    running = round2(running + Number(r.credit) - Number(r.debit));
    return { ...r, debit: Number(r.debit), credit: Number(r.credit), running };
  });
  const totalCommissions = round2(movements.filter((m) => m.source_type === 'owner_leasing_commission').reduce((s, m) => s + m.debit - m.credit, 0));
  const balance = await ownerTrust.getOwnerTrustBalance(pool, ownerEntityId);
  const totalCollected = round2(collections.reduce((s, c) => s + Number(c.owner_share), 0));
  const totalFees = round2(collections.reduce((s, c) => s + Number(c.fee_amount) + Number(c.fee_vat), 0));
  const totalExpenses = round2(expenses.reduce((s, e) => s + Number(e.amount), 0));
  const totalPaidOut = round2(payouts.reduce((s, p) => s + Number(p.amount), 0));
  res.json({
    owner, from, to, openingBalance, movements, closingBalance: running, balance,
    collections, expenses, payouts, pendingCheques, totalCollected, totalFees, totalCommissions, totalExpenses, totalPaidOut,
  });
}));

// 2) أرصدة الملّاك (التزام الأمانات) — يجب أن يساوي مجموعها رصيد حساب 2310 في ميزان المراجعة.
router.get('/owners/balances', asyncHandler(async (req, res) => {
  const account = await owners.getOwnerControlAccount(pool);
  // مالك موقوف برصيد قائم يجب أن يبقى ظاهراً، وإلا لن يساوي المجموع رصيد 2310.
  const rows = (await getSubledgerBalances(pool, { controlAccountId: account.id, asOf: await resolveAsOfFromQuery(req.query) }))
    .filter((r) => r.is_active || Math.abs(r.balance) > 0.005);
  res.json(rows.map((r) => ({ id: r.id, code: r.code, name: r.name, balance: r.balance })));
}));

// 3) إيراد الشركة من الأتعاب بحسب العقار والمالك.
router.get('/fee-revenue', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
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

// 4) التحصيل والمتأخرات بحسب المالك والعقار. collected_amount في كل صف تسوية هو كامل المُحصَّل من
// المستأجر (مكرَّر لكل شريك في العقار)، فيُنسَب لكل مالك بقدر حصته لا كاملاً — وإلا تضاعف في
// الملكية المشتركة. المتأخرات: المتبقي **حالياً** على فواتير الإيجار المستحقة حتى نهاية الفترة
// (نفس حساب /customers/:id/open-invoices)، موزَّعاً بنِسَب الملكية.
router.get('/collections-by-owner', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
  const { rows: collected } = await pool.query(
    `SELECT s.owner_entity_id, s.property_id, se.name AS owner_name, p.name AS property_name,
       SUM(s.collected_amount * s.owner_share / t.total_share) AS collected, SUM(s.owner_share) AS owner_net
     FROM owner_collection_settlements s
     JOIN (SELECT reclass_journal_entry_id, SUM(owner_share) AS total_share FROM owner_collection_settlements GROUP BY reclass_journal_entry_id) t
       ON t.reclass_journal_entry_id = s.reclass_journal_entry_id
     JOIN properties p ON p.id = s.property_id JOIN subledger_entities se ON se.id = s.owner_entity_id
     WHERE s.entry_date >= $1 AND s.entry_date <= $2 AND s.reversed = false
     GROUP BY s.owner_entity_id, s.property_id, se.name, p.name`,
    [from, to]
  );
  const { rows: invoices } = await pool.query(
    `SELECT inv.id, inv.total,
       (SELECT u.property_id FROM lease_units lu JOIN property_units u ON u.id = lu.unit_id WHERE lu.lease_id = l.id LIMIT 1) AS property_id,
       COALESCE((SELECT SUM(cn.total) FROM pos_invoices cn WHERE cn.original_invoice_id = inv.id AND cn.doc_type = 'credit_note'), 0) AS returned_total,
       COALESCE((SELECT SUM(a.allocated_amount) FROM customer_receipt_allocations a WHERE a.invoice_id = inv.id), 0) AS allocated_total
     FROM recurring_contract_runs r JOIN leases l ON l.recurring_contract_id = r.contract_id JOIN pos_invoices inv ON inv.id = r.invoice_id
     WHERE r.due_date <= $1`,
    [to]
  );
  const { rows: links } = await pool.query(
    `SELECT po.property_id, po.owner_entity_id, po.ownership_percent, se.name AS owner_name, p.name AS property_name
     FROM property_owners po JOIN subledger_entities se ON se.id = po.owner_entity_id JOIN properties p ON p.id = po.property_id`
  );
  const byKey = new Map();
  const rowFor = (r) => {
    const key = `${r.owner_entity_id}|${r.property_id}`;
    if (!byKey.has(key)) byKey.set(key, { owner_name: r.owner_name, property_name: r.property_name, collected: 0, owner_net: 0, outstanding: 0 });
    return byKey.get(key);
  };
  collected.forEach((r) => Object.assign(rowFor(r), { collected: round2(Number(r.collected)), owner_net: round2(Number(r.owner_net)) }));
  for (const inv of invoices) {
    const remaining = round2(Number(inv.total) - Number(inv.returned_total) - Number(inv.allocated_total));
    if (remaining <= 0.01) continue;
    links.filter((l) => l.property_id === inv.property_id).forEach((l) => {
      const row = rowFor(l);
      row.outstanding = round2(row.outstanding + remaining * Number(l.ownership_percent) / 100);
    });
  }
  res.json([...byKey.values()].sort((x, y) => x.owner_name.localeCompare(y.owner_name, 'ar') || x.property_name.localeCompare(y.property_name, 'ar')));
}));

// 5) الصيانة المفتوحة وتكلفتها (إعادة استخدام work_orders العام). العقار يُحَلّ من الوحدة المرتبطة
// بالطلب نفسه (ref_type='property_unit')، والتكلفة من المصروفات المُرحَّلة عليه + تكلفته الفعلية.
router.get('/maintenance-open', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT wo.*, p.name AS property_name, u.code AS unit_code, st.label AS stage_label,
       COALESCE((SELECT SUM(oe.amount) FROM owner_expenses oe WHERE oe.work_order_id = wo.id AND oe.status = 'posted'), 0) AS owner_expenses_total
     FROM work_orders wo
     LEFT JOIN property_units u ON wo.ref_type = 'property_unit' AND u.id = wo.ref_id
     LEFT JOIN properties p ON p.id = u.property_id
     LEFT JOIN work_order_stages st ON st.id = wo.current_stage_id
     WHERE wo.status NOT IN ('completed', 'cancelled') AND wo.kind = 'maintenance'
     ORDER BY wo.created_at DESC`
  );
  res.json(rows.map((r) => ({
    ...r, owner_expenses_total: Number(r.owner_expenses_total),
    total_cost: round2(Number(r.owner_expenses_total) + Number(r.actual_material_cost) + Number(r.actual_labor_cost) + Number(r.actual_waste_cost)),
  })));
}));

// 6) المحصَّل والمصروف والمحوَّل للملّاك (ملخص عام للفترة).
router.get('/cash-flow-summary', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
  const { rows: collected } = await pool.query(
    // كل تحصيل مرة واحدة مهما كان عدد ملّاك العقار (صف تسوية لكل مالك يحمل نفس collected_amount).
    `SELECT COALESCE(SUM(amount), 0) AS total FROM (
       SELECT MAX(collected_amount) AS amount FROM owner_collection_settlements
       WHERE entry_date >= $1 AND entry_date <= $2 AND reversed = false GROUP BY reclass_journal_entry_id)`,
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
  // الفترة اختيارية هنا (بحسب تاريخ تسجيل العميل المحتمل) — بلا فترة: كل القائمة.
  const { from, to } = await resolveRangeFromQuery(req.query);
  const params = []; let where = '1=1';
  if (from) { params.push(from); where += ` AND date(created_at) >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND date(created_at) <= $${params.length}`; }
  const { rows } = await pool.query(`SELECT status, COUNT(*)::int AS n FROM leads WHERE ${where} GROUP BY status`, params);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const contracted = rows.find((r) => r.status === 'contract')?.n || 0;
  res.json({ byStatus: rows, total, contracted, conversionRate: total > 0 ? round2((contracted / total) * 100) : 0 });
}));

// 8) عمولات التأجير والبيع (البيع مؤجَّل — انظر تعليق migration 055؛ هذا التقرير لعمولات التأجير/التجديد فقط الآن).
router.get('/leasing-commissions', asyncHandler(async (req, res) => {
  const [from, to] = await dateRangeParams(req);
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
