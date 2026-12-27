// عمولات البائعين (طلب E، مرحلة 2) — أول آلية عمولة عامة في التطبيق (تأكَّد بالبحث: لا شيء
// مشابه موجود)، أعاده طلب G (مكتب الخدمات) بنطاق ثالث، وهذا استخدامها الثالث (طلب I، الصالون).
// قاعدة واحدة تنطبق إما عالمياً (scope_type='global') أو على نطاق أدق (قسم/نوع معاملة/موظف)
// — النطاق الأدق يَغلب العالمية عند وجود تطابق. كل قاعدة إما نسبة (rate_percent، على صافي قيمة
// السطر قبل الضريبة) أو مبلغ ثابت (fixed_amount، لكل وحدة مُباعة بالسطر — fixed_amount × qty،
// تفسير مُفصَح عنه: الطلب الأصلي لم يحدّد هل الثابت لكل سطر أو لكل فاتورة، واخترتُ "لكل وحدة"
// لأنه يتّسق مع كيفية تعامل rate_percent مع السطر، ويجنّب خلط منطقين مختلفين لتجميع العمولة).
const { round2 } = require('./money');
const { getAccountByCode } = require('./inventory');
const { postJournalEntry } = require('./accounting');

async function getActiveCommissionRules(client) {
  const { rows } = await client.query(`SELECT * FROM commission_rules WHERE is_active`);
  return rows;
}

/** Generic priority-ordered scope resolver (طلب I، تعميم بدل ثلاث دوال شبه متطابقة): tries
 * each candidate scope in order (most specific first), falls back to the single global rule.
 * `orderedCandidates` is [{scopeType, scopeValue}, ...]; a candidate with no scopeValue is
 * skipped (so callers can pass an always-same-shaped array even when one scope doesn't apply
 * to this call, e.g. no department known for this line). */
function resolveRule(rules, orderedCandidates) {
  for (const c of orderedCandidates || []) {
    if (!c || !c.scopeValue) continue;
    const specific = rules.find((r) => r.scope_type === c.scopeType && r.scope_value === c.scopeValue);
    if (specific) return specific;
  }
  return rules.find((r) => r.scope_type === 'global') || null;
}

function resolveRuleForDepartment(rules, department) {
  return resolveRule(rules, [{ scopeType: 'department', scopeValue: department }]);
}

/** `lineDetails` is performCheckout's own per-line array ({item, unitPrice, taxable,
 * enteredQty, ...}); `scopeByItem` is the SAME bulk brand/season/department map
 * services/promotions.js already fetches for the same cart, reused here instead of a second
 * query. Returns the total commission for the invoice (0 if no salesperson or no active
 * rules match anything). */
async function computeInvoiceCommission(client, lineDetails, scopeByItem) {
  if (!Array.isArray(lineDetails) || lineDetails.length === 0) return 0;
  const rules = await getActiveCommissionRules(client);
  if (rules.length === 0) return 0;
  let total = 0;
  for (const d of lineDetails) {
    const department = scopeByItem.get(d.item.id)?.department;
    const rule = resolveRuleForDepartment(rules, department);
    if (!rule) continue;
    const lineTotal = Number(d.unitPrice) * Number(d.enteredQty);
    const lineNet = d.taxable ? lineTotal / 1.15 : lineTotal;
    if (rule.rate_percent != null) total += lineNet * Number(rule.rate_percent) / 100;
    else if (rule.fixed_amount != null) total += Number(rule.fixed_amount) * Number(d.enteredQty);
  }
  return round2(total);
}

// ---------- Second entry point (government-services office request): commission per
// transaction type instead of per POS cart line — same table, same rate_percent/fixed_amount
// resolution logic, not a rebuilt engine. scope_value matches the service catalog's `code`
// (migration 049's govt_services.code), the same free-text-match convention
// resolveRuleForDepartment already uses for a custom field's string value. ----------

function resolveRuleForTransactionType(rules, serviceCode) {
  return resolveRule(rules, [{ scopeType: 'transaction_type', scopeValue: serviceCode }]);
}

/** `feeNetAmount` is the office-fee component's own net (pre-VAT) amount — commission is
 * computed on the office fee only, never on the government fee (that is a pass-through
 * reimbursement, not revenue, so there is nothing to pay a commission on). */
async function computeTransactionCommission(client, { serviceCode, feeNetAmount }) {
  if (!(Number(feeNetAmount) > 0)) return 0;
  const rules = await getActiveCommissionRules(client);
  if (rules.length === 0) return 0;
  const rule = resolveRuleForTransactionType(rules, serviceCode);
  if (!rule) return 0;
  if (rule.rate_percent != null) return round2(Number(feeNetAmount) * Number(rule.rate_percent) / 100);
  if (rule.fixed_amount != null) return round2(Number(rule.fixed_amount));
  return 0;
}

// ---------- Third entry point (beauty salon request): commission per invoice LINE,
// attributed to whichever staff member executed that line (not one salesperson for the whole
// invoice like apparel/govt) — resolved staff-specific first, then by service category (the
// item's own `category` column, same free-text-match convention as apparel's department
// custom field), then the global rule. ----------

function resolveRuleForStaffService(rules, { staffEntityId, category }) {
  return resolveRule(rules, [
    { scopeType: 'staff', scopeValue: staffEntityId },
    { scopeType: 'department', scopeValue: category },
  ]);
}

/** UNLIKE the other two entry points above (which only store a reporting number on the
 * invoice, per apparel/govt's own precedent — confirmed by reading posCheckout.js/
 * govtTransactions.js: commission_amount is never posted to the GL in either case), this one
 * actually accrues a real liability (Dr 5200 رواتب وأجور / Cr 2250, one aggregate line — see
 * below for why not per-staff). Closing the "2250 has no payout path" gap only matters if
 * there is a real balance to pay down, and a per-staff commission that's never posted would
 * leave the new "تسوية مستحقات موظف" screen empty for exactly the staff this request is about.
 * Apparel/govt commissions are deliberately left informational-only, unchanged — retrofitting
 * them to post to the GL is a separate, bigger decision outside this phase's scope (flagged to
 * the coordinator).
 *
 * The 2250 credit is ONE aggregate line, not one per staff member with entityId: confirmed by
 * reading services/accounting.js that postJournalEntry rejects any entityId whose own
 * control_account_id doesn't match the line's account, and employee entities belong to 1500,
 * not 2250 (exactly why 2250 was given has_subledger=false — migration 037's header). The
 * per-staff breakdown instead goes into staff_payable_accruals (migration 051) — the SAME
 * "side table outside the journal's entity system" convention migration 037's own
 * work_order_labor table already established for this same account. */
async function computeAndAccrueStaffCommissions(client, { lineDetails, invoiceId, createdBy, entryDate }) {
  if (!Array.isArray(lineDetails) || lineDetails.length === 0) return { total: 0, byStaff: [] };
  const rules = await getActiveCommissionRules(client);
  const totalsByStaff = new Map();
  if (rules.length > 0) {
    for (const d of lineDetails) {
      if (!d.staffEntityId) continue;
      const rule = resolveRuleForStaffService(rules, { staffEntityId: d.staffEntityId, category: d.item.category });
      if (!rule) continue;
      const lineTotal = Number(d.unitPrice) * Number(d.enteredQty);
      const lineNet = d.taxable ? lineTotal / 1.15 : lineTotal;
      let amount = 0;
      if (rule.rate_percent != null) amount = lineNet * Number(rule.rate_percent) / 100;
      else if (rule.fixed_amount != null) amount = Number(rule.fixed_amount) * Number(d.enteredQty);
      if (amount > 0) totalsByStaff.set(d.staffEntityId, (totalsByStaff.get(d.staffEntityId) || 0) + amount);
    }
  }
  const byStaff = Array.from(totalsByStaff.entries()).map(([staffEntityId, amount]) => ({ staffEntityId, amount: round2(amount) })).filter((s) => s.amount > 0);
  const total = round2(byStaff.reduce((s, b) => s + b.amount, 0));
  if (total <= 0) return { total: 0, byStaff: [] };

  const expenseAccount = await getAccountByCode(client, '5200');
  const wagesPayableAccount = await getAccountByCode(client, '2250');
  const entry = await postJournalEntry(client, {
    entryDate,
    description: 'استحقاق عمولة خدمة على الفاتورة',
    sourceType: 'salon_commission_accrual',
    sourceId: invoiceId,
    createdBy,
    lines: [
      { accountId: expenseAccount.id, debit: total, credit: 0 },
      { accountId: wagesPayableAccount.id, debit: 0, credit: total },
    ],
  });
  for (const s of byStaff) {
    await client.query(
      `INSERT INTO staff_payable_accruals (employee_entity_id, kind, amount, source_type, source_id, journal_entry_id, created_by)
       VALUES ($1,'commission',$2,'pos_invoice',$3,$4,$5)`,
      [s.staffEntityId, s.amount, invoiceId, entry.id, createdBy]
    );
  }
  return { total, byStaff, journalEntry: entry };
}

module.exports = {
  getActiveCommissionRules, resolveRule, resolveRuleForDepartment, computeInvoiceCommission,
  resolveRuleForTransactionType, computeTransactionCommission,
  resolveRuleForStaffService, computeAndAccrueStaffCommissions,
};
