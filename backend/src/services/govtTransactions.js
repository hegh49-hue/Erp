// مكتب خدمات وتعقيب معاملات (طلب G)، المرحلة 1 — منطق المعاملة نفسها: الإنشاء (أمر عمل عام
// دون صنف/BOM)، الرسوم المتَّفَق عليها، الفوترة المزدوجة المكوّنات، المصروفات نيابة عن العميل،
// عهدة المستندات، ومستندات العميل المنتهية. انظر رأس migration 049 لتبرير كل قرار تصميم هنا —
// الأهم: فاتورة المعاملة لا يمكن أن تمرّ عبر performCheckout (ذلك المسار يُرحِّل كل سطر لحساب
// الإيراد الثابت 4000 فقط)، فتُبنى هنا يدوياً تماماً كما تبني services/deposits.js فواتير
// الدفعات المقدمة والقسائم، بنفس اصطلاحات الترقيم/QR المكرَّرة عمداً بدل ربط وحدات جديدة.
const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const { getAccountByCode } = require('./inventory');
const { computeBusinessDate } = require('./businessDay');
const { round2 } = require('./money');
const { createWorkOrder, advanceStage } = require('./workOrders');
const { splitVatInclusive, drawdownTrustDeposit } = require('./deposits');
const { computeTransactionCommission } = require('./commissions');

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

/** VAT-inclusive-amount split for a given tax treatment. Only 'taxable' actually carries VAT —
 * zero_rated/exempt/out_of_scope all collect zero VAT (the three-way distinction is preserved
 * on the stored row for the facility's own records/reports; this app's tax-invoice engine only
 * distinguishes taxable-at-15% vs not, same as every other sector). */
function splitByTreatment(amount, treatment) {
  if (treatment === 'taxable') return splitVatInclusive(amount);
  return { netAmount: round2(amount), vatAmount: 0 };
}

async function getGovtService(client, id) {
  const { rows } = await client.query('SELECT * FROM govt_services WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'خدمة غير موجودة في الكتالوج');
  return rows[0];
}

/** Creates the transaction file — a plain generic work order (kind='govt_transaction', no
 * output item, no BOM, no warehouse) carrying the service/agent links and reference-number
 * custom fields (entity_type='work_order', handled by the existing custom-fields routes, not
 * here). office_fee_amount is the one agreed figure for this specific case (the catalog's own
 * default is only a planning aid); govt_fee is NOT fixed here at all — its real, billable
 * amount is whatever onbehalf_expenses actually get paid before invoicing (see invoiceTransaction). */
async function createTransaction(client, { customerEntityId, govtServiceId, agentEntityId, officeFeeAmount, dueDate, note, createdBy }) {
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');
  const service = await getGovtService(client, govtServiceId);
  const workOrder = await createWorkOrder(client, {
    kind: 'govt_transaction', customerEntityId, plannedQty: 1, dueDate, note, createdBy,
  });
  await client.query('UPDATE work_orders SET govt_service_id = $1, agent_entity_id = $2 WHERE id = $3', [govtServiceId, agentEntityId || null, workOrder.id]);

  const amount = officeFeeAmount != null ? Number(officeFeeAmount) : Number(service.office_fee_default_amount) || 0;
  if (amount > 0) {
    await client.query(
      `INSERT INTO govt_transaction_fees (work_order_id, component, amount, tax_treatment, account_id)
       VALUES ($1,'office_fee',$2,$3,$4)`,
      [workOrder.id, amount, service.office_fee_tax_treatment, service.office_fee_account_id]
    );
  }
  return { ...workOrder, govt_service_id: govtServiceId, agent_entity_id: agentEntityId || null };
}

/** Records an expense paid on the client's behalf (a government authority fee, paid now, not
 * yet invoiced) as a receivable against account 1160 — never an expense of the facility's own,
 * since it will be recovered at cost from the customer. */
async function recordOnbehalfExpense(client, { workOrderId, customerEntityId, authority, amount, referenceNo, payMethodLabel, cashierId, businessDateOverride, user, createdBy }) {
  if (!(Number(amount) > 0)) throw new ApiError(400, 'المبلغ يجب أن يكون أكبر من صفر');
  if (!authority) throw new ApiError(400, 'الجهة الحكومية مطلوبة');
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير الذي سدَّد المبلغ');
  if (businessDateOverride && user?.role !== 'admin') throw new ApiError(403, 'تأريخ المصروف يدوياً صلاحية مدير فقط');
  createdBy = createdBy || user?.id;

  const receivableAccount = await getAccountByCode(client, '1160');
  const cashAccount = await getAccountByCode(client, '1000');

  const entry = await postJournalEntry(client, {
    entryDate: businessDateOverride || new Date().toISOString().slice(0, 10),
    description: `مصروف نيابة عن عميل - ${authority}`,
    sourceType: 'onbehalf_expense',
    createdBy,
    lines: [
      { accountId: receivableAccount.id, debit: Number(amount), credit: 0 },
      { accountId: cashAccount.id, debit: 0, credit: Number(amount), entityId: cashierId },
    ],
  });

  const { rows } = await client.query(
    `INSERT INTO onbehalf_expenses (work_order_id, customer_entity_id, authority, amount, reference_no, pay_method_label, pay_account_id, pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [workOrderId || null, customerEntityId, authority, amount, referenceNo || null, payMethodLabel || 'نقدي', cashAccount.id, cashierId, entry.id, createdBy]
  );
  return rows[0];
}

/** Builds the transaction's own tax invoice (office fee + accumulated unbilled on-behalf
 * expenses, "at cost", as its own separate line) and posts ONE custom journal entry that
 * routes each component to its own account — office fee to its configured revenue account,
 * government fee to the SAME 1160 receivable it was originally debited to (clearing it, not a
 * second expense). Optionally draws down an open trust deposit against the same invoice
 * (drawdownTrustDeposit — unmodified, reused as-is). */
async function invoiceTransaction(client, { workOrderId, cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice, drawFromTrustDepositId, businessDateOverride, user, createdBy, company }) {
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير');
  // businessDateOverride (طلب F، أداة البيانات التجريبية): نفس نمط تجاوز المدير فقط الموجود
  // أصلاً في posCheckout.js — يسمح بتوزيع فواتير العرض التوضيحي على عدة أشهر بدل "اليوم" فقط.
  if (businessDateOverride && user?.role !== 'admin') throw new ApiError(403, 'تأريخ الفاتورة يدوياً صلاحية مدير فقط');
  createdBy = createdBy || user?.id;
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1', [workOrderId]);
  const workOrder = woRows[0];
  if (!workOrder) throw new ApiError(404, 'المعاملة غير موجودة');
  if (!workOrder.customer_entity_id) throw new ApiError(400, 'المعاملة بلا عميل محدَّد');
  if (workOrder.status === 'cancelled') throw new ApiError(409, 'لا يمكن فوترة معاملة مُلغاة');

  const { rows: feeRows } = await client.query(
    `SELECT * FROM govt_transaction_fees WHERE work_order_id = $1 AND component = 'office_fee' AND is_invoiced = false`,
    [workOrderId]
  );
  const officeFeeRow = feeRows[0] || null;

  const { rows: expenseRows } = await client.query(
    `SELECT * FROM onbehalf_expenses WHERE work_order_id = $1 AND is_invoiced = false`,
    [workOrderId]
  );
  const govtFeeTotal = round2(expenseRows.reduce((s, e) => s + Number(e.amount), 0));

  if (!officeFeeRow && govtFeeTotal <= 0) throw new ApiError(400, 'لا توجد رسوم مكتب أو مصروفات غير مفوترة لهذه المعاملة');

  const service = workOrder.govt_service_id ? await getGovtService(client, workOrder.govt_service_id) : null;

  const components = [];
  if (officeFeeRow) {
    const { netAmount, vatAmount } = splitByTreatment(Number(officeFeeRow.amount), officeFeeRow.tax_treatment);
    // لم يحدِّد الكتالوج حساباً لرسم المكتب (اختياري في شاشة الكتالوج) — نفس الحساب الافتراضي
    // (4000) الذي يستخدمه كل قطاع آخر في هذا التطبيق لم يُحدَّد له حساب إيراد خاص، وليس خطأً.
    const officeAccountId = officeFeeRow.account_id || (await getAccountByCode(client, '4000')).id;
    components.push({
      kind: 'office_fee', label: 'رسوم المكتب', gross: Number(officeFeeRow.amount), net: netAmount, vat: vatAmount,
      treatment: officeFeeRow.tax_treatment, accountId: officeAccountId,
    });
  }
  if (govtFeeTotal > 0) {
    const treatment = service?.govt_fee_tax_treatment || 'out_of_scope';
    const accountId = service?.govt_fee_account_id || (await getAccountByCode(client, '1160')).id;
    const { netAmount, vatAmount } = splitByTreatment(govtFeeTotal, treatment);
    components.push({ kind: 'govt_fee', label: 'رسوم جهة حكومية (بالتكلفة)', gross: govtFeeTotal, net: netAmount, vat: vatAmount, treatment, accountId });
  }

  const subtotal = round2(components.reduce((s, c) => s + c.net, 0));
  const vat = round2(components.reduce((s, c) => s + c.vat, 0));
  const total = round2(subtotal + vat);

  const now = businessDateOverride ? new Date(`${businessDateOverride}T12:00:00.000Z`) : new Date();
  const isoTs = now.toISOString();
  const businessDate = businessDateOverride || computeBusinessDate(now, company?.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company?.name, company?.vat_number, isoTs, total, vat);
  const number = await nextInvoiceNumber(client);

  const officeFeeComponent = components.find((c) => c.kind === 'office_fee');
  let commissionAmount = 0;
  if (workOrder.agent_entity_id && officeFeeComponent) {
    commissionAmount = await computeTransactionCommission(client, {
      serviceCode: service?.code, feeNetAmount: officeFeeComponent.net,
    });
  }

  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, customer_id, is_full_tax_invoice, source_work_order_id,
       salesperson_id, commission_amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12,'sale',$13,$14,$15,$16,$17) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'آجل - عميل', (await getAccountByCode(client, '1100')).id, payEntityId || null,
      subtotal, vat, total, qrBase64, createdBy, workOrder.customer_entity_id, !!isFullTaxInvoice, workOrderId,
      workOrder.agent_entity_id || null, commissionAmount]
  );
  const invoice = invRows[0];

  const arAccount = await getAccountByCode(client, '1100');
  const vatAccount = await getAccountByCode(client, '2100');
  const lines = [{ accountId: arAccount.id, debit: total, credit: 0, entityId: workOrder.customer_entity_id }];
  for (const c of components) {
    lines.push({ accountId: c.accountId, debit: 0, credit: c.net });
  }
  if (vat > 0) lines.push({ accountId: vatAccount.id, debit: 0, credit: vat });

  const entry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `فاتورة معاملة "${workOrder.doc_no}"`,
    sourceType: 'govt_transaction_invoice',
    sourceId: workOrderId,
    createdBy,
    lines,
  });
  await client.query('UPDATE pos_invoices SET journal_entry_id = $1 WHERE id = $2', [entry.id, invoice.id]);

  for (const c of components) {
    await client.query(
      `INSERT INTO govt_invoice_components (invoice_id, work_order_id, component, label, net_amount, vat_amount, tax_treatment, account_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [invoice.id, workOrderId, c.kind, c.label, c.net, c.vat, c.treatment, c.accountId]
    );
  }
  if (officeFeeRow) await client.query('UPDATE govt_transaction_fees SET is_invoiced = true WHERE id = $1', [officeFeeRow.id]);
  if (expenseRows.length) {
    await client.query(`UPDATE onbehalf_expenses SET is_invoiced = true, invoice_id = $1 WHERE id = ANY($2::uuid[])`, [invoice.id, expenseRows.map((e) => e.id)]);
  }

  let depositSettlement = null;
  if (drawFromTrustDepositId) {
    depositSettlement = await drawdownTrustDeposit(client, {
      depositId: drawFromTrustDepositId, customerEntityId: workOrder.customer_entity_id, invoiceId: invoice.id, invoiceTotal: total, createdBy,
    });
  }

  return { invoice: { ...invoice, total: total }, components, depositSettled: depositSettlement?.settledTotal || 0 };
}

// ---------- عهدة المستندات الأصلية ----------
async function receiveDocumentCustody(client, { customerEntityId, workOrderId, docType, docNumber, note, createdBy }) {
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');
  if (!docType) throw new ApiError(400, 'نوع المستند مطلوب');
  const { rows } = await client.query(
    `INSERT INTO document_custody (customer_entity_id, work_order_id, doc_type, doc_number, received_by, note)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [customerEntityId, workOrderId || null, docType, docNumber || null, createdBy, note || null]
  );
  return rows[0];
}

async function returnDocumentCustody(client, { id, returnedTo, createdBy }) {
  const { rows } = await client.query(
    `UPDATE document_custody SET status = 'returned', returned_at = now(), returned_to = $1, returned_by = $2 WHERE id = $3 AND status = 'held' RETURNING *`,
    [returnedTo || null, createdBy, id]
  );
  if (!rows[0]) throw new ApiError(409, 'هذا المستند ليس في العهدة (أُعيد مسبقاً أو غير موجود)');
  return rows[0];
}

// ---------- عقود متكررة (مبنية بشكل عام — انظر ملاحظة migration 049 حول إعادة استخدامها
// لاحقاً من إدارة الأملاك). توليد "مسودة" دورة فوترة لكل عقد نشط موعده الآن أو قبل الآن،
// واعتمادها لاحقاً كفاتورة فعلية بنفس أسلوب فاتورة المعاملة (مكوّن واحد لا اثنين، إذ لا يوجد
// هنا تمييز رسم مكتب/رسم جهة). ----------

function addPeriod(dateStr, periodType) {
  const d = new Date(dateStr + 'T00:00:00Z');
  if (periodType === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else if (periodType === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Creates one draft run per still-overdue period for every active contract (bounded at 36
 * iterations per contract so bad data can't loop forever), advancing next_invoice_date past
 * each period created. Draft runs need a separate approval step before becoming a real invoice
 * — nothing here touches the GL. */
async function generateDueRecurringRuns(client, { asOfDate }) {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  const { rows: contracts } = await client.query(`SELECT * FROM recurring_contracts WHERE status = 'active' AND next_invoice_date <= $1`, [today]);
  const created = [];
  for (const contract of contracts) {
    let periodStart = contract.next_invoice_date;
    let guard = 0;
    while (periodStart <= today && guard < 36) {
      const periodEnd = addPeriod(periodStart, contract.period_type);
      const { rows } = await client.query(
        `INSERT INTO recurring_contract_runs (contract_id, period_start, period_end, amount) VALUES ($1,$2,$3,$4) RETURNING *`,
        [contract.id, periodStart, periodEnd, contract.amount]
      );
      created.push(rows[0]);
      periodStart = periodEnd;
      guard += 1;
    }
    await client.query('UPDATE recurring_contracts SET next_invoice_date = $1 WHERE id = $2', [periodStart, contract.id]);
  }
  return created;
}

/** Approves a draft run into a real tax invoice — same manual pos_invoices/QR construction as
 * invoiceTransaction, but with a single component (no office-fee/government-fee split, since a
 * recurring contract has no such distinction). */
async function approveRecurringRun(client, { runId, cashierId, payMethodLabel, isFullTaxInvoice, createdBy, company }) {
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير');
  const { rows: runRows } = await client.query('SELECT * FROM recurring_contract_runs WHERE id = $1 AND status = $2', [runId, 'draft']);
  const run = runRows[0];
  if (!run) throw new ApiError(404, 'دورة الفوترة غير موجودة أو أُلغيت/اعتُمدت مسبقاً');
  const { rows: contractRows } = await client.query('SELECT * FROM recurring_contracts WHERE id = $1', [run.contract_id]);
  const contract = contractRows[0];

  const { netAmount, vatAmount } = splitByTreatment(Number(run.amount), contract.tax_treatment);
  const total = round2(netAmount + vatAmount);
  const revenueAccount = contract.revenue_account_id ? { id: contract.revenue_account_id } : await getAccountByCode(client, '4000');

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company?.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company?.name, company?.vat_number, isoTs, total, vatAmount);
  const number = await nextInvoiceNumber(client);
  const arAccount = await getAccountByCode(client, '1100');
  const vatAccount = await getAccountByCode(client, '2100');

  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, created_by, invoice_kind, customer_id, is_full_tax_invoice)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'sale',$13,$14) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'آجل - عميل', arAccount.id, contract.customer_entity_id,
      netAmount, vatAmount, total, qrBase64, createdBy, contract.customer_entity_id, !!isFullTaxInvoice]
  );
  const invoice = invRows[0];

  const lines = [{ accountId: arAccount.id, debit: total, credit: 0, entityId: contract.customer_entity_id }, { accountId: revenueAccount.id, debit: 0, credit: netAmount }];
  if (vatAmount > 0) lines.push({ accountId: vatAccount.id, debit: 0, credit: vatAmount });
  const entry = await postJournalEntry(client, {
    entryDate: businessDate, description: `فاتورة عقد متكرر - ${contract.description} (${run.period_start} - ${run.period_end})`,
    sourceType: 'recurring_contract_invoice', sourceId: run.id, createdBy, lines,
  });
  await client.query('UPDATE pos_invoices SET journal_entry_id = $1 WHERE id = $2', [entry.id, invoice.id]);
  await client.query('UPDATE recurring_contract_runs SET status = $1, invoice_id = $2, approved_by = $3, approved_at = now() WHERE id = $4', ['approved', invoice.id, createdBy, run.id]);

  return { ...invoice, total };
}

module.exports = {
  getGovtService, createTransaction, recordOnbehalfExpense, invoiceTransaction,
  receiveDocumentCustody, returnDocumentCustody, splitByTreatment,
  generateDueRecurringRuns, approveRecurringRun,
};
