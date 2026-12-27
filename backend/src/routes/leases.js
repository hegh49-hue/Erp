// طلب K (إدارة الأملاك والإيجارات) — عقود الإيجار، جدول الاستحقاقات، الفوترة الدورية، التحصيل
// والشيكات، التأمين المسترد. انظر رأس migration 054 وservices/leases.js لتبرير كل قرار تصميم.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, hasPermission } = require('../middleware/auth');
const { getAccountByCode } = require('../services/inventory');
const { postJournalEntry } = require('../services/accounting');
const leases = require('../services/leases');
const ownerTrust = require('../services/ownerTrust');
const customFields = require('../services/customFields');
const { getAttachments, mountAttachmentRoutes } = require('../services/tailoringAttachments');
const recovery = require('../services/recovery');

async function getCompany(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  return rows[0];
}

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

router.get('/', staff, asyncHandler(async (req, res) => res.json(await leases.listLeases(pool, { status: req.query.status, tenantId: req.query.tenantId }))));

// يجب تعريف هذين المسارين الثابتين قبل '/:id' أدناه، وإلا التقطهما Express كمعرِّف عقد
// ("utility-charge-types" يصبح :id) فيعيد 404 (عُثر على هذا فعلياً أثناء اختبار المتصفح الحي).
router.get('/utility-charge-types', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM utility_charge_types WHERE is_active ORDER BY name');
  res.json(rows);
}));

router.post('/utility-charge-types', adminOnly, asyncHandler(async (req, res) => {
  const { code, name, billingMode, unitPrice, revenueAccountId, taxTreatment } = req.body;
  if (!code || !name || !billingMode) throw new ApiError(400, 'الرمز والاسم ونمط الفوترة مطلوبة');
  const { rows } = await pool.query(
    `INSERT INTO utility_charge_types (code, name, billing_mode, unit_price, revenue_account_id, tax_treatment, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [code, name, billingMode, unitPrice || null, revenueAccountId || null, taxTreatment || 'taxable', req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const lease = await leases.getLease(pool, req.params.id);
  const customFieldValues = await customFields.getValues(pool, 'lease', req.params.id);
  const attachments = await getAttachments(pool, 'lease', req.params.id);
  res.json({ ...lease, customFieldValues, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const {
    propertyUnitIds, tenantEntityId, startDate, endDate, rentAmount, periodType, payTiming,
    escalationPercent, escalationAmount, gracePeriodDays, securityDepositAmount, leaseNo, leaseRegisteredAt,
    renewalTerms, lateFeePercent, lateFeeAmount, percentageRentPercent, percentageRentMin,
    taxTreatment, revenueRecognitionMethod, invoiceIssuer, cashierId, payMethodLabel, customFieldValues,
  } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    const r = await leases.createLease(client, {
      propertyUnitIds, tenantEntityId, startDate, endDate, rentAmount, periodType, payTiming,
      escalationPercent, escalationAmount, gracePeriodDays, securityDepositAmount, leaseNo, leaseRegisteredAt,
      renewalTerms, lateFeePercent, lateFeeAmount, percentageRentPercent, percentageRentMin,
      taxTreatment, revenueRecognitionMethod, invoiceIssuer, cashierId, payMethodLabel, company, createdBy: req.user.id,
    });
    // طلب R — عمولة تأجير جديد إن كان عقار العقد تحت عقد إدارة فعّال؛ لا أثر غير ذلك.
    await ownerTrust.postLeasingCommission(client, { leaseId: r.lease.id, kind: 'new', createdBy: req.user.id, entryDate: startDate });
    if (customFieldValues) await customFields.setValues(client, 'lease', r.lease.id, customFieldValues);
    return r;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'lease_created', userId: req.user.id, email: req.user.username, detail: `عقد إيجار جديد (${result.lease.lease_no || result.lease.id})` });
  res.status(201).json(result);
}));

// تعديل يدوي لاستحقاق لم يُفوتَر بعد — يحتاج صلاحية دقيقة (نقطة 4 بالمواصفة: "قابل للتعديل
// اليدوي باعتماد").
router.put('/schedule-runs/:runId', staff, asyncHandler(async (req, res) => {
  if (!(await hasPermission(pool, req.user, 'lease_financial_adjustment_approve'))) {
    throw new ApiError(403, 'تعديل استحقاق عقد إيجار يحتاج صلاحية "اعتماد تعديل مالي على استحقاق/غرامة عقد إيجار"');
  }
  const { newAmount, reason } = req.body;
  const result = await withTransaction((client) => leases.adjustScheduleRun(client, { runId: req.params.runId, newAmount, reason, changedBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'lease_schedule_adjusted', userId: req.user.id, email: req.user.username, detail: `تعديل استحقاق عقد إيجار إلى ${newAmount}` });
  res.json(result);
}));

router.post('/:id/late-fee-draft', staff, asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => leases.computeLateFeeDraft(client, { leaseId: req.params.id, overdueAsOf: req.body.overdueAsOf, createdBy: req.user.id }));
  res.status(201).json(result);
}));

router.post('/:id/percentage-rent', staff, asyncHandler(async (req, res) => {
  const { periodStart, periodEnd, reportedSales } = req.body;
  const result = await withTransaction((client) => leases.recordPercentageRentDraft(client, { leaseId: req.params.id, periodStart, periodEnd, reportedSales, createdBy: req.user.id }));
  res.status(201).json(result);
}));

// اعتماد غرامة/إيجار نسبي (أي صفّ is_late_fee/is_percentage_rent) يحتاج نفس الصلاحية الدقيقة؛
// اعتماد استحقاق إيجار عادي لا يحتاجها (فوترة دورية اعتيادية، كأي فاتورة آجلة أخرى في النظام).
router.post('/schedule-runs/:runId/approve', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT is_late_fee, is_percentage_rent FROM recurring_contract_runs WHERE id = $1', [req.params.runId]);
  if (!rows[0]) throw new ApiError(404, 'الاستحقاق غير موجود');
  if ((rows[0].is_late_fee || rows[0].is_percentage_rent) && !(await hasPermission(pool, req.user, 'lease_financial_adjustment_approve'))) {
    throw new ApiError(403, 'اعتماد غرامة تأخير/إيجار نسبي يحتاج صلاحية "اعتماد تعديل مالي على استحقاق/غرامة عقد إيجار"');
  }
  const { utilityChargeIds, cashierId, payMethodLabel, isFullTaxInvoice, businessDateOverride } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return leases.approveScheduleRun(client, {
      runId: req.params.runId, utilityChargeIds, cashierId, payMethodLabel, isFullTaxInvoice, businessDateOverride,
      createdBy: req.user.id, company, user: req.user,
    });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'lease_invoice_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد فاتورة إيجار (${result.total})` });
  res.status(201).json(result);
}));

router.get('/schedule-runs/pending', staff, asyncHandler(async (req, res) => {
  const leadDays = Math.max(0, Number(req.query.leadDays) || 0);
  const { rows } = await pool.query(
    `SELECT r.*, l.id AS lease_id, l.lease_no, c.name AS tenant_name
     FROM recurring_contract_runs r
     JOIN recurring_contracts rc ON rc.id = r.contract_id
     JOIN leases l ON l.recurring_contract_id = rc.id
     JOIN subledger_entities c ON c.id = rc.customer_entity_id
     WHERE r.status = 'draft' AND julianday(r.due_date) - julianday(date('now')) <= $1
     ORDER BY r.due_date`,
    [leadDays]
  );
  res.json(rows);
}));

router.post('/:id/terminate', adminOnly, asyncHandler(async (req, res) => {
  const { terminatedAt, note, cashierId, settlementInvoiceId, settlementInvoiceTotal } = req.body;
  const result = await withTransaction((client) => leases.terminateLease(client, {
    leaseId: req.params.id, terminatedAt, note, cashierId, settlementInvoiceId, settlementInvoiceTotal, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'lease_terminated', userId: req.user.id, email: req.user.username, detail: `إنهاء/إخلاء عقد إيجار ${req.params.id}` });
  res.json(result);
}));

router.post('/:id/renew', adminOnly, asyncHandler(async (req, res) => {
  const { newStartDate, newEndDate, newRentAmount, cashierId, payMethodLabel } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    const r = await leases.renewLease(client, { leaseId: req.params.id, newStartDate, newEndDate, newRentAmount, cashierId, payMethodLabel, company, createdBy: req.user.id });
    // طلب R — عمولة تجديد إن كان عقار العقد تحت عقد إدارة فعّال؛ لا أثر غير ذلك.
    await ownerTrust.postLeasingCommission(client, { leaseId: r.lease.id, kind: 'renewal', createdBy: req.user.id, entryDate: newStartDate });
    return r;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'lease_renewed', userId: req.user.id, email: req.user.username, detail: `تجديد عقد إيجار ${req.params.id}` });
  res.status(201).json(result);
}));

// ---------- رسوم المرافق ----------
router.post('/:id/utility-charges', staff, asyncHandler(async (req, res) => {
  const { chargeTypeId, periodStart, periodEnd, previousReading, currentReading, fixedAmount } = req.body;
  const { rows: typeRows } = await pool.query('SELECT * FROM utility_charge_types WHERE id = $1', [chargeTypeId]);
  const type = typeRows[0];
  if (!type) throw new ApiError(404, 'نوع الرسم غير موجود');
  let computedAmount;
  if (type.billing_mode === 'metered') {
    if (previousReading == null || currentReading == null) throw new ApiError(400, 'القراءتان السابقة والحالية مطلوبتان');
    if (Number(currentReading) < Number(previousReading)) throw new ApiError(400, 'القراءة الحالية أقل من السابقة');
    computedAmount = Number((Number(currentReading) - Number(previousReading)) * Number(type.unit_price || 0));
  } else {
    if (!(Number(fixedAmount) > 0)) throw new ApiError(400, 'المبلغ الثابت مطلوب');
    computedAmount = Number(fixedAmount);
  }
  const { rows } = await pool.query(
    `INSERT INTO lease_utility_charges (lease_id, charge_type_id, period_start, period_end, previous_reading, current_reading, fixed_amount, computed_amount, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [req.params.id, chargeTypeId, periodStart, periodEnd, previousReading ?? null, currentReading ?? null, fixedAmount ?? null, computedAmount, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.get('/:id/utility-charges', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT uc.*, ct.name AS charge_name FROM lease_utility_charges uc JOIN utility_charge_types ct ON ct.id = uc.charge_type_id WHERE uc.lease_id = $1 ORDER BY uc.period_start DESC`,
    [req.params.id]
  );
  res.json(rows);
}));

// ---------- الشيكات ----------
router.post('/:id/cheques', staff, asyncHandler(async (req, res) => {
  const { chequeNumber, bankName, amount, dueDate, note } = req.body;
  if (!chequeNumber || !(Number(amount) > 0) || !dueDate) throw new ApiError(400, 'رقم الشيك والمبلغ وتاريخ الاستحقاق مطلوبة');
  const result = await withTransaction(async (client) => {
    const lease = await leases.getLease(client, req.params.id);
    const receivableAccount = await getAccountByCode(client, '1120');
    const arAccount = await getAccountByCode(client, '1100');
    const entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `استلام شيك رقم ${chequeNumber} - عقد إيجار`,
      sourceType: 'cheque_received',
      createdBy: req.user.id,
      lines: [
        { accountId: receivableAccount.id, debit: Number(amount), credit: 0 },
        { accountId: arAccount.id, debit: 0, credit: Number(amount), entityId: lease.tenant_entity_id },
      ],
    });
    const { rows } = await client.query(
      `INSERT INTO cheques (customer_entity_id, lease_id, cheque_number, bank_name, amount, due_date, receipt_journal_entry_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [lease.tenant_entity_id, req.params.id, chequeNumber, bankName || null, Number(amount), dueDate, entry.id, note || null, req.user.id]
    );
    if (Array.isArray(req.body.allocations)) {
      for (const a of req.body.allocations) {
        if (!a.invoiceId || !(Number(a.amount) > 0)) continue;
        await client.query('INSERT INTO customer_receipt_allocations (journal_entry_id, invoice_id, allocated_amount) VALUES ($1,$2,$3)', [entry.id, a.invoiceId, a.amount]);
        // طلب R — تسوية أمانة مالك عند استلام شيك إيجار، بنفس حكم customers.js's /receipts.
        await ownerTrust.settleCollectionToOwner(client, { invoiceId: a.invoiceId, collectedAmount: a.amount, entryDate: new Date().toISOString().slice(0, 10), createdBy: req.user.id, receiptJournalEntryId: entry.id });
      }
    }
    return rows[0];
  });
  await recovery.logSecurityEvent(pool, { eventType: 'cheque_received', userId: req.user.id, email: req.user.username, detail: `استلام شيك ${chequeNumber} بمبلغ ${amount}` });
  res.status(201).json(result);
}));

router.get('/cheques/all', staff, asyncHandler(async (req, res) => {
  const { status } = req.query;
  const params = []; let where = '1=1';
  if (status) { params.push(status); where += ` AND c.status = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT c.*, t.name AS tenant_name, l.lease_no FROM cheques c JOIN subledger_entities t ON t.id = c.customer_entity_id LEFT JOIN leases l ON l.id = c.lease_id WHERE ${where} ORDER BY c.due_date`,
    params
  );
  res.json(rows);
}));

router.post('/cheques/:chequeId/status', staff, asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!['deposited', 'collected', 'bounced'].includes(status)) throw new ApiError(400, 'حالة غير صحيحة');
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM cheques WHERE id = $1', [req.params.chequeId]);
    const cheque = rows[0];
    if (!cheque) throw new ApiError(404, 'الشيك غير موجود');
    let entry = null;
    if (status === 'deposited') {
      if (cheque.status !== 'in_hand') throw new ApiError(409, 'الشيك ليس بحوزتنا');
      await client.query('UPDATE cheques SET status = $1, updated_at = now() WHERE id = $2', ['deposited', cheque.id]);
    } else if (status === 'collected') {
      if (!['in_hand', 'deposited'].includes(cheque.status)) throw new ApiError(409, 'لا يمكن تحصيل هذا الشيك من حالته الحالية');
      const receivableAccount = await getAccountByCode(client, '1120');
      const bankAccount = await getAccountByCode(client, '1010');
      entry = await postJournalEntry(client, {
        entryDate: new Date().toISOString().slice(0, 10), description: `تحصيل شيك رقم ${cheque.cheque_number}`,
        sourceType: 'cheque_collected', createdBy: req.user.id,
        lines: [{ accountId: bankAccount.id, debit: Number(cheque.amount), credit: 0 }, { accountId: receivableAccount.id, debit: 0, credit: Number(cheque.amount) }],
      });
      await client.query('UPDATE cheques SET status = $1, collection_journal_entry_id = $2, updated_at = now() WHERE id = $3', ['collected', entry.id, cheque.id]);
    } else if (status === 'bounced') {
      if (!['in_hand', 'deposited'].includes(cheque.status)) throw new ApiError(409, 'لا يمكن ارتجاع هذا الشيك من حالته الحالية');
      const receivableAccount = await getAccountByCode(client, '1120');
      const arAccount = await getAccountByCode(client, '1100');
      entry = await postJournalEntry(client, {
        entryDate: new Date().toISOString().slice(0, 10), description: `ارتجاع شيك رقم ${cheque.cheque_number}`,
        sourceType: 'cheque_bounced', createdBy: req.user.id,
        lines: [{ accountId: arAccount.id, debit: Number(cheque.amount), credit: 0, entityId: cheque.customer_entity_id }, { accountId: receivableAccount.id, debit: 0, credit: Number(cheque.amount) }],
      });
      await client.query('UPDATE cheques SET status = $1, bounce_journal_entry_id = $2, updated_at = now() WHERE id = $3', ['bounced', entry.id, cheque.id]);
      // الارتجاع يُعيد فتح الفاتورة(فواتير) التي خُصِّصت لهذا الشيك عند الاستلام: القيد العكسي
      // أعلاه يصحّح رصيد ميزان المراجعة، لكن تقارير أعمار الديون وقائمة الفواتير المفتوحة
      // (reportsCustomers.js's /invoice-aging، customers.js's /open-invoices) تُحسَب من
      // customer_receipt_allocations مباشرة لا من القيود — فتُحذَف تخصيصات شيك الاستلام الأصلي
      // هنا ليتطابق المستويان (مستوى الفاتورة ومستوى دفتر الأستاذ)، بدل تركها "تاريخية" فتُخفي
      // الدين المُعاد فتحه عن تلك التقارير (عُثر على هذا التناقض فعلياً أثناء اختبار طلب K).
      await client.query('DELETE FROM customer_receipt_allocations WHERE journal_entry_id = $1', [cheque.receipt_journal_entry_id]);
      // طلب R — عكس أي تسوية أمانة مالك سُوِّيت بالفعل على هذا الشيك (نادر لكن ممكن).
      await ownerTrust.reverseOwnerSettlementsForReceipt(client, { receiptJournalEntryId: cheque.receipt_journal_entry_id, entryDate: new Date().toISOString().slice(0, 10), createdBy: req.user.id });
    }
    return { cheque: { ...cheque, status }, entry };
  });
  await recovery.logSecurityEvent(pool, { eventType: 'cheque_status_changed', userId: req.user.id, email: req.user.username, detail: `تغيير حالة شيك إلى ${status}` });
  res.json(result);
}));

router.post('/cheques/:chequeId/replace', staff, asyncHandler(async (req, res) => {
  const { newChequeNumber, newBankName, newDueDate } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM cheques WHERE id = $1', [req.params.chequeId]);
    const old = rows[0];
    if (!old) throw new ApiError(404, 'الشيك غير موجود');
    if (!['in_hand', 'deposited'].includes(old.status)) throw new ApiError(409, 'لا يمكن استبدال هذا الشيك من حالته الحالية');
    const { rows: newRows } = await client.query(
      `INSERT INTO cheques (customer_entity_id, lease_id, cheque_number, bank_name, amount, due_date, receipt_journal_entry_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [old.customer_entity_id, old.lease_id, newChequeNumber, newBankName || old.bank_name, old.amount, newDueDate, old.receipt_journal_entry_id, `بديل عن شيك ${old.cheque_number}`, req.user.id]
    );
    await client.query('UPDATE cheques SET status = $1, replaced_by_cheque_id = $2, updated_at = now() WHERE id = $3', ['replaced', newRows[0].id, old.id]);
    return newRows[0];
  });
  res.status(201).json(result);
}));

mountAttachmentRoutes(router, '', 'lease', staff);

module.exports = router;
