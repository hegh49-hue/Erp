// الفندق — العقد الشهري للشقق. فوق recurring_contracts/recurring_contract_runs ومولِّد جدول
// الاستحقاقات في services/leases.js كما هما؛ الجديد فقط أن اعتماد الدفعة يمر عبر حساب النزيل، فتُفوتَر
// معها قراءات الكهرباء/الماء والخدمات غير المفوترة في فاتورة واحدة.
const { ApiError } = require('../middleware/asyncHandler');
const { generateLeaseSchedule } = require('./leases');
const folio = require('./hotelFolio');
const { addDays, getSettings, nonNegative } = require('./hotelRooms');

async function insertSchedule(client, { contractId, startDate, endDate, amount, payTiming }) {
  for (const l of generateLeaseSchedule({ startDate, endDate, periodType: 'monthly', rentAmount: amount, gracePeriodDays: 0, payTiming })) {
    await client.query('INSERT INTO recurring_contract_runs (contract_id, period_start, period_end, amount, due_date) VALUES ($1,$2,$3,$4,$5)', [contractId, l.periodStart, l.periodEnd, l.amount, l.dueDate]);
  }
}
async function createContract(client, { stay, monthly, payerEntityId, user }) {
  const { rows } = await client.query('SELECT * FROM hotel_room_types WHERE id = $1', [stay.room_type_id]);
  const type = rows[0];
  const amount = monthly.amount == null || monthly.amount === '' ? Number(type.monthly_rate) : nonNegative(monthly.amount, 'الإيجار الشهري');
  if (!(amount > 0)) throw new ApiError(400, 'لا يوجد سعر شهري لهذا النوع — أدخله في نوع الغرفة أو في العقد');
  if (amount !== Number(type.monthly_rate)) {
    await folio.requirePermissionFor(client, user, 'hotel_rate_override', 'سعر شهري يخالف سعر النوع يحتاج صلاحية تعديل الأسعار');
    if (!monthly.reason) throw new ApiError(400, 'سبب تعديل السعر مطلوب');
  }
  const payTiming = monthly.payTiming === 'arrears' ? 'arrears' : 'advance';
  // next_invoice_date بعد نهاية العقد: الجدول مولَّد كاملاً هنا، فلا يلتقطه مولِّد مكتب الخدمات (نفس حيلة leases.js).
  const { rows: contractRows } = await client.query(
    `INSERT INTO recurring_contracts (customer_entity_id, ref_type, ref_id, description, period_type, amount, revenue_account_id, tax_treatment, start_date, end_date, next_invoice_date, pay_timing, created_by)
     VALUES ($1,'hotel_stay',$2,$3,'monthly',$4,$5,$6,$7,$8,'9999-12-31',$9,$10) RETURNING id`,
    [payerEntityId, stay.id, `إقامة شهرية — ${type.name}`, amount, await folio.roomRevenueAccount(client, type), type.tax_treatment, stay.arrival_date, stay.departure_date, payTiming, user.id]
  );
  const contractId = contractRows[0].id;
  await insertSchedule(client, { contractId, startDate: stay.arrival_date, endDate: stay.departure_date, amount, payTiming });
  await client.query('UPDATE hotel_stays SET recurring_contract_id = $1 WHERE id = $2', [contractId, stay.id]);
}
async function listRuns(client, contractId) {
  const { rows } = await client.query('SELECT r.*, i.number AS invoice_number FROM recurring_contract_runs r LEFT JOIN pos_invoices i ON i.id = r.invoice_id WHERE r.contract_id = $1 ORDER BY r.period_start', [contractId]);
  return rows;
}

/** تغيّر تواريخ العقد: الدفعات المفوترة ثابتة، والمسودات يُعاد توليدها من نهاية آخر دفعة مفوترة. */
async function resizeContract(client, { stay }) {
  const { rows } = await client.query('SELECT * FROM recurring_contracts WHERE id = $1', [stay.recurring_contract_id]);
  const contract = rows[0];
  const { rows: last } = await client.query("SELECT MAX(period_end) AS d FROM recurring_contract_runs WHERE contract_id = $1 AND status = 'approved'", [contract.id]);
  const start = last[0].d || stay.arrival_date;
  if (stay.departure_date < start) throw new ApiError(409, `فُوترت الإقامة حتى ${start} — أصدر إشعاراً دائناً قبل تقصيرها`);
  await client.query("DELETE FROM recurring_contract_runs WHERE contract_id = $1 AND status = 'draft'", [contract.id]);
  await insertSchedule(client, { contractId: contract.id, startDate: start, endDate: stay.departure_date, amount: contract.amount, payTiming: contract.pay_timing });
  await client.query('UPDATE recurring_contracts SET start_date=$1, end_date=$2 WHERE id=$3', [stay.arrival_date, stay.departure_date, contract.id]);
}

async function getDraftRun(client, runId) {
  const { rows } = await client.query(
    `SELECT r.*, s.id AS stay_id, rc.tax_treatment, rc.revenue_account_id FROM recurring_contract_runs r JOIN recurring_contracts rc ON rc.id = r.contract_id
     JOIN hotel_stays s ON s.recurring_contract_id = rc.id WHERE r.id = $1`, [runId]
  );
  if (!rows[0]) throw new ApiError(404, 'الدفعة غير موجودة');
  if (rows[0].status !== 'draft') throw new ApiError(409, 'الدفعة مفوترة أو ملغاة');
  return rows[0];
}
async function adjustRun(client, { runId, amount, reason, user }) {
  await folio.requirePermissionFor(client, user, 'hotel_rate_override', 'تعديل دفعة شهرية يحتاج صلاحية تعديل الأسعار');
  if (!reason) throw new ApiError(400, 'سبب التعديل مطلوب');
  const run = await getDraftRun(client, runId);
  await client.query('UPDATE recurring_contract_runs SET amount = $1 WHERE id = $2', [nonNegative(amount, 'المبلغ'), runId]);
  return { ...run, amount: Number(amount) };
}
async function approveRun(client, { runId, cashierId, isFullTaxInvoice, user }) {
  const run = await getDraftRun(client, runId);
  const stay = await folio.getStayForPosting(client, run.stay_id);
  if (stay.status !== 'checked_in') throw new ApiError(409, 'فوترة الدفعة متاحة بعد تسجيل الدخول');
  const { businessDate } = await getSettings(client);
  const target = await folio.routeFolio(client, stay, 'monthly');
  await folio.postCharge(client, {
    folioId: target.id, stayId: stay.id, kind: 'monthly', chargeDate: businessDate, itemId: stay.room_item_id, amount: Number(run.amount),
    description: `إيجار شهري — غرفة ${stay.room_no} (${run.period_start} إلى ${addDays(run.period_end, -1)})`,
    taxTreatment: run.tax_treatment, accountId: run.revenue_account_id, meta: { runId, periodStart: run.period_start, periodEnd: run.period_end }, createdBy: user.id,
  });
  const invoice = await folio.issueInvoice(client, { folioIds: [target.id], cashierId, isFullTaxInvoice, user });
  await client.query("UPDATE recurring_contract_runs SET status='approved', invoice_id=$1, approved_by=$2, approved_at=now() WHERE id=$3", [invoice.id, user.id, runId]);
  return invoice;
}
/** إنهاء العقد: دفعة بدأت فترتها ولم تُفوتَر تمنع المغادرة (تُفوتَر أو تُعدَّل)، وما بعدها يُلغى. */
async function endContract(client, { contractId, asOf, cancelAll }) {
  if (!cancelAll) {
    const { rows } = await client.query("SELECT period_start FROM recurring_contract_runs WHERE contract_id = $1 AND status = 'draft' AND period_start < $2 AND amount > 0 LIMIT 1", [contractId, asOf]);
    if (rows[0]) throw new ApiError(409, `دفعة الفترة التي تبدأ ${rows[0].period_start} غير مفوترة — اعتمدها أو عدّل مبلغها قبل المغادرة`);
  }
  await client.query("UPDATE recurring_contract_runs SET status = 'cancelled' WHERE contract_id = $1 AND status = 'draft'", [contractId]);
  await client.query("UPDATE recurring_contracts SET status = $1 WHERE id = $2", [cancelAll ? 'cancelled' : 'ended', contractId]);
}

module.exports = { createContract, listRuns, resizeContract, adjustRun, approveRun, endContract };
