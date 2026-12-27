// طلب K (إدارة الأملاك والإيجارات)، المرحلة 1 — منطق العقد وجدول الاستحقاقات والفوترة الدورية.
// يُبنى فوق recurring_contracts/recurring_contract_runs العامّين (migration 049، وسِّعا هنا في
// migration 054 خصيصاً لهذا الطلب كما وعد تعليقهما) بدل جدول جدولة موازٍ: دورة الفوترة هي نفسها
// تماماً (مسودة ← اعتماد ← فاتورة ضريبية فعلية بترقيم متسلسل)، فقط الجدول الكامل يُولَّد دفعة
// واحدة عند التوقيع (لا بالتدريج كما تفعل generateDueRecurringRuns لعقود مكتب الخدمات) حتى تظهر
// كل الاستحقاقات المستقبلية فوراً (البند 4). لا تُلمَس دالتا services/govtTransactions.js
// الأصليتان بأي تعديل.
const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const { getAccountByCode } = require('./inventory');
const { computeBusinessDate } = require('./businessDay');
const { round2 } = require('./money');
const { splitVatInclusive, recordLeaseSecurityDeposit, settleLeaseSecurityDeposit, refundLeaseSecurityDeposit } = require('./deposits');
const { setUnitStatus } = require('./properties');

function toTLV(tag, value) {
  const valBytes = Buffer.from(String(value), 'utf8');
  return Buffer.concat([Buffer.from([tag, valBytes.length]), valBytes]);
}
function buildZatcaQR(sellerName, vatNumber, isoTimestamp, total, vatAmount) {
  const buf = Buffer.concat([
    toTLV(1, sellerName || '-'), toTLV(2, vatNumber || '-'), toTLV(3, isoTimestamp),
    toTLV(4, total.toFixed(2)), toTLV(5, vatAmount.toFixed(2)),
  ]);
  return buf.toString('base64');
}
async function nextInvoiceNumber(client) {
  const { rows } = await client.query("UPDATE seq_counters SET value = value + 1 WHERE name = 'pos_invoice_seq' RETURNING value AS n");
  return String(rows[0].n).padStart(6, '0');
}
/** نفس splitByTreatment في services/govtTransactions.js حرفياً — لم تُستورَد من هناك لتجنُّب
 * تبعية بين قطاعين غير مرتبطين؛ المعادلة نفسها (الثلاثة أنواع غير الخاضعة تُحصَّل بصفر ضريبة
 * فعلياً، التصنيف الدقيق يبقى محفوظاً على السجل نفسه فقط). */
function splitByTreatment(amount, treatment) {
  if (treatment === 'taxable') return splitVatInclusive(amount);
  return { netAmount: round2(amount), vatAmount: 0 };
}

function addPeriod(dateStr, periodType) {
  const d = new Date(dateStr + 'T00:00:00Z');
  if (periodType === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else if (periodType === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
  else if (periodType === 'semi_annual') d.setUTCMonth(d.getUTCMonth() + 6);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
}
function yearsElapsed(startDate, periodStart) {
  return new Date(periodStart + 'T00:00:00Z').getUTCFullYear() - new Date(startDate + 'T00:00:00Z').getUTCFullYear()
    - (new Date(periodStart + 'T00:00:00Z').getUTCMonth() < new Date(startDate + 'T00:00:00Z').getUTCMonth() ? 1 : 0);
}

/** توليد جدول الاستحقاقات الكامل (بند 4) — دالة صِرفة بلا أي أثر جانبي، قابلة للاختبار مباشرة.
 * الزيادة (نسبة أو مبلغ، أحدهما) تُطبَّق مرة واحدة لكل سنة مرّت منذ بداية العقد (مركَّبة للنسبة،
 * مضافة للمبلغ الثابت) — هذه الصيغة افتراض صريح يحتاج مراجعة المنسّق (قد تُحتسَب بدلاً من ذلك من
 * تاريخ تقويمي ثابت كل سنة، أو بلا تركيب) وليست مأخوذة من أي قاعدة نظامية. فترة السماح تُخصَم من
 * أول أيام العقد: أي قسط يتداخل جزئياً أو كلياً مع نافذة السماح يُنقَص بنسبة الأيام المشمولة
 * بالسماح (تناسبية، لا صفر/كامل فقط). لا يتجاوز 600 قسط احتياطاً من بيانات خاطئة (مدة طويلة جداً
 * مع دورية قصيرة). */
function generateLeaseSchedule({ startDate, endDate, periodType, rentAmount, escalationPercent, escalationAmount, gracePeriodDays, payTiming }) {
  const grace = Math.max(0, Number(gracePeriodDays) || 0);
  const graceEndDate = new Date(startDate + 'T00:00:00Z');
  graceEndDate.setUTCDate(graceEndDate.getUTCDate() + grace);
  const graceEndStr = graceEndDate.toISOString().slice(0, 10);

  const lines = [];
  let periodStart = startDate;
  let guard = 0;
  while (periodStart < endDate && guard < 600) {
    const periodEnd = addPeriod(periodStart, periodType) > endDate ? endDate : addPeriod(periodStart, periodType);
    const years = yearsElapsed(startDate, periodStart);
    let baseAmount = round2(Number(rentAmount));
    let escalationApplied = 0;
    if (years > 0) {
      if (escalationPercent != null) {
        const escalated = round2(Number(rentAmount) * Math.pow(1 + Number(escalationPercent) / 100, years));
        escalationApplied = round2(escalated - baseAmount);
        baseAmount = escalated;
      } else if (escalationAmount != null) {
        escalationApplied = round2(Number(escalationAmount) * years);
        baseAmount = round2(Number(rentAmount) + escalationApplied);
      }
    }

    const periodDays = Math.max(1, daysBetween(periodStart, periodEnd));
    let graceDaysInPeriod = 0;
    if (periodStart < graceEndStr) {
      const overlapEnd = periodEnd < graceEndStr ? periodEnd : graceEndStr;
      graceDaysInPeriod = Math.max(0, daysBetween(periodStart, overlapEnd));
    }
    const isGrace = graceDaysInPeriod > 0;
    const payableRatio = Math.max(0, (periodDays - graceDaysInPeriod) / periodDays);
    const amount = round2(baseAmount * payableRatio);
    const dueDate = payTiming === 'arrears' ? periodEnd : periodStart;

    lines.push({ periodStart, periodEnd, dueDate, baseAmount, escalationApplied, isGrace, amount });
    periodStart = periodEnd;
    guard += 1;
  }
  return lines;
}

async function createLease(client, {
  propertyUnitIds, tenantEntityId, startDate, endDate, rentAmount, periodType, payTiming,
  escalationPercent, escalationAmount, gracePeriodDays, securityDepositAmount, leaseNo, leaseRegisteredAt,
  renewalTerms, lateFeePercent, lateFeeAmount, percentageRentPercent, percentageRentMin,
  taxTreatment, revenueRecognitionMethod, invoiceIssuer, cashierId, payMethodLabel, company, createdBy,
}) {
  if (!Array.isArray(propertyUnitIds) || propertyUnitIds.length === 0) throw new ApiError(400, 'يرجى اختيار وحدة واحدة على الأقل');
  if (!tenantEntityId) throw new ApiError(400, 'يرجى تحديد المستأجر');
  if (!startDate || !endDate || !(endDate > startDate)) throw new ApiError(400, 'تاريخا البداية والنهاية غير صحيحين');
  if (!(Number(rentAmount) > 0)) throw new ApiError(400, 'قيمة الإيجار يجب أن تكون أكبر من صفر');
  if (escalationPercent != null && escalationAmount != null) throw new ApiError(400, 'الزيادة إما نسبة أو مبلغ، وليس كلاهما');

  const { rows: unitRows } = await client.query(`SELECT * FROM property_units WHERE id = ANY($1::uuid[])`, [propertyUnitIds]);
  if (unitRows.length !== propertyUnitIds.length) throw new ApiError(404, 'إحدى الوحدات غير موجودة');
  if (unitRows.some((u) => u.status !== 'vacant')) throw new ApiError(409, 'إحدى الوحدات المختارة ليست شاغرة');

  const schedule = generateLeaseSchedule({
    startDate, endDate, periodType, rentAmount, escalationPercent, escalationAmount,
    gracePeriodDays: gracePeriodDays || 0, payTiming: payTiming || 'advance',
  });
  if (schedule.length === 0) throw new ApiError(400, 'تعذَّر توليد جدول استحقاقات من هذه البيانات');

  const revenueAccount = await getAccountByCode(client, '4100');
  const { rows: contractRows } = await client.query(
    `INSERT INTO recurring_contracts (customer_entity_id, ref_type, ref_id, description, period_type, amount, revenue_account_id,
       tax_treatment, start_date, end_date, next_invoice_date, escalation_percent, escalation_amount, grace_period_days, pay_timing, created_by)
     VALUES ($1,'lease',NULL,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [tenantEntityId, `عقد إيجار ${leaseNo || ''}`.trim(), periodType, Number(rentAmount), revenueAccount.id,
      taxTreatment || 'taxable', startDate, endDate, addPeriod(endDate, periodType),
      escalationPercent ?? null, escalationAmount ?? null, gracePeriodDays || 0, payTiming || 'advance', createdBy]
  );
  const contract = contractRows[0];

  const { rows: leaseRows } = await client.query(
    `INSERT INTO leases (recurring_contract_id, lease_no, lease_registered_at, tenant_entity_id, start_date, end_date,
       security_deposit_amount, late_fee_percent, late_fee_amount, percentage_rent_percent, percentage_rent_min,
       renewal_terms, revenue_recognition_method, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14) RETURNING *`,
    [contract.id, leaseNo || null, leaseRegisteredAt || null, tenantEntityId, startDate, endDate,
      Number(securityDepositAmount) || 0, lateFeePercent ?? null, lateFeeAmount ?? null, percentageRentPercent ?? null, percentageRentMin ?? null,
      renewalTerms || null, revenueRecognitionMethod || 'accrual', createdBy]
  );
  let lease = leaseRows[0];
  await client.query('UPDATE recurring_contracts SET ref_id = $1 WHERE id = $2', [lease.id, contract.id]);
  // طلب R — جهة إصدار فاتورة الإيجار على الورق (بند 5: قابلة للضبط، افتراضها 'company' فلا يتغيّر
  // أي سلوك لعقود طلب K التي لا تمر هنا أصلاً بهذا المعامل).
  if (invoiceIssuer === 'owner') {
    const { rows } = await client.query(`UPDATE leases SET invoice_issuer = 'owner' WHERE id = $1 RETURNING *`, [lease.id]);
    lease = rows[0];
  }

  for (const unitId of propertyUnitIds) {
    await client.query('INSERT INTO lease_units (lease_id, unit_id) VALUES ($1,$2)', [lease.id, unitId]);
    await setUnitStatus(client, unitId, 'leased');
  }

  for (const line of schedule) {
    await client.query(
      `INSERT INTO recurring_contract_runs (contract_id, period_start, period_end, amount, due_date, is_grace)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [contract.id, line.periodStart, line.periodEnd, line.amount, line.dueDate, line.isGrace]
    );
  }

  let securityDeposit = null;
  if (Number(securityDepositAmount) > 0) {
    if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لاستلام التأمين');
    const result = await recordLeaseSecurityDeposit(client, {
      refType: 'lease', refId: lease.id, customerEntityId: tenantEntityId, amount: Number(securityDepositAmount),
      payMethodLabel, cashierId, createdBy, company, note: `تأمين عقد ${leaseNo || lease.id}`,
    });
    await client.query('UPDATE leases SET security_deposit_id = $1 WHERE id = $2', [result.deposit.id, lease.id]);
    securityDeposit = result;
  }

  return { lease, contract, schedule, securityDeposit };
}

async function getLease(client, id) {
  const { rows } = await client.query(
    `SELECT l.*, rc.description, rc.period_type, rc.amount AS base_rent, rc.tax_treatment, rc.escalation_percent, rc.escalation_amount,
       rc.grace_period_days, rc.pay_timing, rc.id AS contract_id, c.name AS tenant_name, c.code AS tenant_code
     FROM leases l JOIN recurring_contracts rc ON rc.id = l.recurring_contract_id JOIN subledger_entities c ON c.id = l.tenant_entity_id
     WHERE l.id = $1`,
    [id]
  );
  const lease = rows[0];
  if (!lease) throw new ApiError(404, 'عقد الإيجار غير موجود');
  const { rows: units } = await client.query(
    `SELECT u.*, p.name AS property_name, p.code AS property_code FROM lease_units lu
     JOIN property_units u ON u.id = lu.unit_id JOIN properties p ON p.id = u.property_id WHERE lu.lease_id = $1`,
    [id]
  );
  const { rows: schedule } = await client.query(
    `SELECT * FROM recurring_contract_runs WHERE contract_id = $1 ORDER BY period_start`,
    [lease.contract_id]
  );
  return { ...lease, units, schedule };
}

async function listLeases(client, { status, tenantId } = {}) {
  const params = [];
  let where = '1=1';
  if (status) { params.push(status); where += ` AND l.status = $${params.length}`; }
  if (tenantId) { params.push(tenantId); where += ` AND l.tenant_entity_id = $${params.length}`; }
  const { rows } = await client.query(
    `SELECT l.*, rc.amount AS base_rent, rc.period_type, c.name AS tenant_name,
       (SELECT GROUP_CONCAT(p.code || '/' || u.code, ', ') FROM lease_units lu JOIN property_units u ON u.id = lu.unit_id JOIN properties p ON p.id = u.property_id WHERE lu.lease_id = l.id) AS units_label
     FROM leases l JOIN recurring_contracts rc ON rc.id = l.recurring_contract_id JOIN subledger_entities c ON c.id = l.tenant_entity_id
     WHERE ${where} ORDER BY l.created_at DESC`,
    params
  );
  return rows;
}

/** تعديل يدوي لمبلغ استحقاق لم يُفوتَر بعد — يحتاج صلاحية lease_financial_adjustment_approve
 * (تُفحَص في routes/leases.js)، ويُسجَّل في lease_amendments. */
async function adjustScheduleRun(client, { runId, newAmount, reason, changedBy }) {
  const { rows } = await client.query('SELECT * FROM recurring_contract_runs WHERE id = $1', [runId]);
  const run = rows[0];
  if (!run) throw new ApiError(404, 'الاستحقاق غير موجود');
  if (run.status !== 'draft') throw new ApiError(409, 'لا يمكن تعديل استحقاق سبقت فوترته');
  const { rows: leaseRows } = await client.query('SELECT * FROM leases WHERE recurring_contract_id = $1', [run.contract_id]);
  const lease = leaseRows[0];
  if (!reason) throw new ApiError(400, 'سبب التعديل مطلوب');

  await client.query('UPDATE recurring_contract_runs SET amount = $1 WHERE id = $2', [Number(newAmount), runId]);
  await client.query(
    `INSERT INTO lease_amendments (lease_id, changes_json, reason, changed_by) VALUES ($1,$2,$3,$4)`,
    [lease.id, JSON.stringify({ scheduleRunId: runId, oldAmount: Number(run.amount), newAmount: Number(newAmount) }), reason, changedBy]
  );
  return { ...run, amount: Number(newAmount) };
}

/** مسودة غرامة تأخير أو إيجار نسبي — صفّ جديد في recurring_contract_runs بعلامة مناسبة، تمرّ
 * عبر نفس خطوة الاعتماد (approveScheduleRun) لتصبح فاتورة فعلية، موجَّهة لحساب 4900 (إيرادات
 * أخرى) بدل 4100 (إيراد الإيجار الاعتيادي) — كلاهما "مسودة اعتماد" كما طلبت المواصفة صراحةً، لا
 * حساب تلقائي يُرحَّل دون مراجعة. */
async function computeLateFeeDraft(client, { leaseId, overdueAsOf, createdBy }) {
  const lease = await getLease(client, leaseId);
  const asOf = overdueAsOf || new Date().toISOString().slice(0, 10);
  if (lease.late_fee_percent == null && lease.late_fee_amount == null) throw new ApiError(400, 'لا توجد غرامة تأخير محدَّدة في هذا العقد');
  const { rows: overdueRuns } = await client.query(
    `SELECT * FROM recurring_contract_runs WHERE contract_id = $1 AND status = 'draft' AND due_date < $2 AND is_late_fee = false AND is_percentage_rent = false`,
    [lease.contract_id, asOf]
  );
  if (overdueRuns.length === 0) throw new ApiError(400, 'لا توجد استحقاقات متأخرة على هذا العقد');
  const overdueTotal = round2(overdueRuns.reduce((s, r) => s + Number(r.amount), 0));
  const fee = lease.late_fee_percent != null
    ? round2(overdueTotal * Number(lease.late_fee_percent) / 100)
    : round2(Number(lease.late_fee_amount));
  if (!(fee > 0)) throw new ApiError(400, 'قيمة الغرامة المحسوبة صفر');

  const { rows } = await client.query(
    `INSERT INTO recurring_contract_runs (contract_id, period_start, period_end, amount, due_date, is_late_fee)
     VALUES ($1,$2,$2,$3,$2,true) RETURNING *`,
    [lease.contract_id, asOf, fee]
  );
  return { run: rows[0], overdueTotal, basedOnRuns: overdueRuns.map((r) => r.id) };
}

async function recordPercentageRentDraft(client, { leaseId, periodStart, periodEnd, reportedSales, createdBy }) {
  const lease = await getLease(client, leaseId);
  if (lease.percentage_rent_percent == null) throw new ApiError(400, 'لا يوجد إيجار نسبي محدَّد في هذا العقد');
  if (!(Number(reportedSales) >= 0)) throw new ApiError(400, 'مبيعات مُبلَّغة غير صحيحة');
  let amount = round2(Number(reportedSales) * Number(lease.percentage_rent_percent) / 100);
  if (lease.percentage_rent_min != null) amount = Math.max(amount, Number(lease.percentage_rent_min));
  const { rows } = await client.query(
    `INSERT INTO recurring_contract_runs (contract_id, period_start, period_end, amount, due_date, is_percentage_rent)
     VALUES ($1,$2,$3,$4,$3,true) RETURNING *`,
    [lease.contract_id, periodStart, periodEnd, amount]
  );
  return rows[0];
}

/** اعتماد استحقاق (إيجار عادي أو غرامة/إيجار نسبي) إلى فاتورة ضريبية فعلية — يجوز تضمين رسوم
 * مرافق مسودة لنفس العقد في نفس الفاتورة (مكوّنات متعددة بنفس أسلوب فاتورة معاملة مكتب الخدمات)
 * أو اعتمادها منفردة لاحقاً (بند 5/9: "تُفوتَر مع الإيجار أو مستقلة" — كلا الخيارين متاحان هنا). */
async function approveScheduleRun(client, { runId, utilityChargeIds, cashierId, payMethodLabel, isFullTaxInvoice, businessDateOverride, createdBy, company, user }) {
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير');
  if (businessDateOverride && user?.role !== 'admin') throw new ApiError(403, 'تأريخ الفاتورة يدوياً صلاحية مدير فقط');
  const { rows: runRows } = await client.query(`SELECT * FROM recurring_contract_runs WHERE id = $1 AND status = 'draft'`, [runId]);
  const run = runRows[0];
  if (!run) throw new ApiError(404, 'الاستحقاق غير موجود أو اعتُمد مسبقاً');
  const { rows: contractRows } = await client.query('SELECT * FROM recurring_contracts WHERE id = $1', [run.contract_id]);
  const contract = contractRows[0];
  const { rows: leaseRows } = await client.query('SELECT * FROM leases WHERE recurring_contract_id = $1', [contract.id]);
  const lease = leaseRows[0];

  const components = [];
  const label = run.is_late_fee ? 'غرامة تأخير' : run.is_percentage_rent ? 'إيجار نسبي من المبيعات' : contract.description;
  const treatment = run.is_late_fee || run.is_percentage_rent ? 'taxable' : contract.tax_treatment;
  const { netAmount, vatAmount } = splitByTreatment(Number(run.amount), treatment);
  const revenueAccountId = run.is_late_fee
    ? (await getAccountByCode(client, '4900')).id
    : (contract.revenue_account_id || (await getAccountByCode(client, '4100')).id);
  components.push({ kind: 'rent', label, net: netAmount, vat: vatAmount, accountId: revenueAccountId, runId: run.id });

  if (Array.isArray(utilityChargeIds)) {
    for (const chargeId of utilityChargeIds) {
      const { rows: chargeRows } = await client.query(
        `SELECT uc.*, ct.name AS charge_name, ct.tax_treatment AS charge_treatment, ct.revenue_account_id AS charge_account_id
         FROM lease_utility_charges uc JOIN utility_charge_types ct ON ct.id = uc.charge_type_id
         WHERE uc.id = $1 AND uc.lease_id = $2 AND uc.status = 'draft'`,
        [chargeId, lease.id]
      );
      const charge = chargeRows[0];
      if (!charge) throw new ApiError(400, 'أحد رسوم المرافق غير موجود أو مفوتَر مسبقاً');
      const split = splitByTreatment(Number(charge.computed_amount), charge.charge_treatment);
      const accountId = charge.charge_account_id || (await getAccountByCode(client, '4900')).id;
      components.push({ kind: 'utility', label: charge.charge_name, net: split.netAmount, vat: split.vatAmount, accountId, chargeId });
    }
  }

  const subtotal = round2(components.reduce((s, c) => s + c.net, 0));
  const vat = round2(components.reduce((s, c) => s + c.vat, 0));
  const total = round2(subtotal + vat);

  const now = businessDateOverride ? new Date(`${businessDateOverride}T12:00:00.000Z`) : new Date();
  const isoTs = now.toISOString();
  const businessDate = businessDateOverride || computeBusinessDate(now, company?.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company?.name, company?.vat_number, isoTs, total, vat);
  const number = await nextInvoiceNumber(client);
  const arAccount = await getAccountByCode(client, '1100');
  const vatAccount = await getAccountByCode(client, '2100');

  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, created_by, invoice_kind, customer_id, is_full_tax_invoice, due_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'sale',$13,$14,$15) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'آجل - عميل', arAccount.id, lease.tenant_entity_id,
      subtotal, vat, total, qrBase64, createdBy, lease.tenant_entity_id, !!isFullTaxInvoice, run.due_date || businessDate]
  );
  const invoice = invRows[0];

  const lines = [{ accountId: arAccount.id, debit: total, credit: 0, entityId: lease.tenant_entity_id }];
  for (const c of components) lines.push({ accountId: c.accountId, debit: 0, credit: c.net });
  if (vat > 0) lines.push({ accountId: vatAccount.id, debit: 0, credit: vat });

  const entry = await postJournalEntry(client, {
    entryDate: businessDate, description: `فاتورة إيجار - ${contract.description} (${run.period_start} إلى ${run.period_end})`,
    sourceType: 'lease_invoice', sourceId: run.id, createdBy, lines,
  });
  await client.query('UPDATE pos_invoices SET journal_entry_id = $1 WHERE id = $2', [entry.id, invoice.id]);
  await client.query(`UPDATE recurring_contract_runs SET status = 'approved', invoice_id = $1, approved_by = $2, approved_at = now() WHERE id = $3`, [invoice.id, createdBy, runId]);
  if (Array.isArray(utilityChargeIds) && utilityChargeIds.length) {
    await client.query(`UPDATE lease_utility_charges SET status = 'invoiced', invoice_id = $1 WHERE id = ANY($2::uuid[])`, [invoice.id, utilityChargeIds]);
  }

  return { ...invoice, total, components };
}

/** إنهاء/إخلاء (بند 10) — يُسوَّى أي مبلغ مستحق (متأخرات/أضرار/رسوم) أولاً من التأمين عبر
 * settlementInvoiceId/settlementInvoiceTotal (فاتورة تسوية نهائية يُنشئها المستخدم يدوياً بالطرق
 * العادية قبل استدعاء هذه الدالة)، ثم يُرَد المتبقي نقداً كاملاً — "يُسترد كلياً أو يُخصم منه ما
 * يستحق" كما ورد في المواصفة بالضبط. */
async function terminateLease(client, { leaseId, terminatedAt, note, cashierId, settlementInvoiceId, settlementInvoiceTotal, createdBy }) {
  const lease = await getLease(client, leaseId);
  if (lease.status !== 'active') throw new ApiError(409, 'العقد ليس نشطاً');
  await client.query(`UPDATE leases SET status = 'terminated', terminated_at = $1, termination_note = $2, updated_at = now() WHERE id = $3`, [terminatedAt || new Date().toISOString().slice(0, 10), note || null, leaseId]);
  await client.query(`UPDATE recurring_contracts SET status = 'ended' WHERE id = $1`, [lease.contract_id]);
  for (const u of lease.units) await setUnitStatus(client, u.id, 'vacant');

  let securityDepositSettlement = null;
  let securityDepositRefund = null;
  if (lease.security_deposit_id) {
    if (settlementInvoiceId) {
      securityDepositSettlement = await settleLeaseSecurityDeposit(client, {
        refType: 'lease', refId: leaseId, invoiceId: settlementInvoiceId, invoiceTotal: settlementInvoiceTotal, createdBy,
      });
    }
    const remaining = await client.query('SELECT status FROM deposits WHERE id = $1', [lease.security_deposit_id]);
    if (remaining.rows[0]?.status === 'open' && cashierId) {
      securityDepositRefund = await refundLeaseSecurityDeposit(client, { refType: 'lease', refId: leaseId, cashierId, createdBy, reason: 'إخلاء/إنهاء عقد' });
    }
  }
  return { lease, securityDepositSettlement, securityDepositRefund };
}

/** تجديد: ينسخ عقداً منتهياً/قارب على الانتهاء بشروط جديدة (إيجار/مدة جديدين)، وينهي الأصلي —
 * بناء فوق createLease/terminateLease الموجودتين بلا أي منطق مكرَّر. */
async function renewLease(client, { leaseId, newStartDate, newEndDate, newRentAmount, cashierId, payMethodLabel, company, createdBy }) {
  const oldLease = await getLease(client, leaseId);
  if (oldLease.status !== 'active') throw new ApiError(409, 'لا يمكن تجديد عقد غير نشط');
  await terminateLease(client, { leaseId, terminatedAt: newStartDate, note: 'إنهاء تلقائي عند التجديد', createdBy });
  const result = await createLease(client, {
    propertyUnitIds: oldLease.units.map((u) => u.id), tenantEntityId: oldLease.tenant_entity_id,
    startDate: newStartDate, endDate: newEndDate, rentAmount: newRentAmount ?? oldLease.base_rent,
    periodType: oldLease.period_type, payTiming: oldLease.pay_timing,
    escalationPercent: oldLease.escalation_percent, escalationAmount: oldLease.escalation_amount,
    gracePeriodDays: 0, securityDepositAmount: 0, leaseNo: oldLease.lease_no, renewalTerms: oldLease.renewal_terms,
    lateFeePercent: oldLease.late_fee_percent, lateFeeAmount: oldLease.late_fee_amount,
    percentageRentPercent: oldLease.percentage_rent_percent, percentageRentMin: oldLease.percentage_rent_min,
    taxTreatment: oldLease.tax_treatment, revenueRecognitionMethod: oldLease.revenue_recognition_method,
    cashierId, payMethodLabel, company, createdBy,
  });
  await client.query('UPDATE leases SET renewed_from_lease_id = $1 WHERE id = $2', [leaseId, result.lease.id]);
  await client.query(`UPDATE leases SET status = 'renewed' WHERE id = $1`, [leaseId]);
  return result;
}

module.exports = {
  generateLeaseSchedule, createLease, getLease, listLeases, adjustScheduleRun,
  computeLateFeeDraft, recordPercentageRentDraft, approveScheduleRun,
  terminateLease, renewLease, splitByTreatment,
};
