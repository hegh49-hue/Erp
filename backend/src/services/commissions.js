// عمولات البائعين (طلب E، مرحلة 2) — أول آلية عمولة عامة في التطبيق (تأكَّد بالبحث: لا شيء
// مشابه موجود)، مبنية لتُعاد لاحقاً من الصالون/المركز الطبي/المختبر بنفس الشكل دون تعديل.
// قاعدة واحدة تنطبق إما عالمياً (scope_type='global') أو على قسم محدَّد (scope_type=
// 'department'، مطابقة بقيمة الحقل المخصص النصي "department" من مرحلة 1 لهذا الطلب) — قاعدة
// القسم تَغلب العالمية عند وجودها لذلك السطر. كل قاعدة إما نسبة (rate_percent، على صافي قيمة
// السطر قبل الضريبة) أو مبلغ ثابت (fixed_amount، لكل وحدة مُباعة بالسطر — fixed_amount × qty،
// تفسير مُفصَح عنه: الطلب الأصلي لم يحدّد هل الثابت لكل سطر أو لكل فاتورة، واخترتُ "لكل وحدة"
// لأنه يتّسق مع كيفية تعامل rate_percent مع السطر، ويجنّب خلط منطقين مختلفين لتجميع العمولة).
const { round2 } = require('./money');

async function getActiveCommissionRules(client) {
  const { rows } = await client.query(`SELECT * FROM commission_rules WHERE is_active`);
  return rows;
}

function resolveRuleForDepartment(rules, department) {
  if (department) {
    const specific = rules.find((r) => r.scope_type === 'department' && r.scope_value === department);
    if (specific) return specific;
  }
  return rules.find((r) => r.scope_type === 'global') || null;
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

module.exports = { getActiveCommissionRules, resolveRuleForDepartment, computeInvoiceCommission };
