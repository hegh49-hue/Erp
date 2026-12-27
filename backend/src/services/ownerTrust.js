// طلب R (شركة إدارة أملاك للغير) — القلب المحاسبي: إعادة تصنيف ما يُحصَّل من مستأجر لحساب مالك
// من الإيراد إلى أمانة المالك (2310)، احتساب أتعاب الإدارة والعمولات، مصروفات نيابة عن مالك،
// وصرف دفعات للملّاك. انظر رأس migration 055 لتبرير القرار المعماري (subledger_entities عام +
// حساب تحكّم جديد، لا توسيع deposits.js).
//
// نقطة حرجة مُفتَرَضة صراحةً (تحتاج تأكيد المنسّق): ضريبة المخرجات (2100) على فاتورة الإيجار
// الأصلية تبقى كما هي تماماً على حساب الشركة القياسي — لا تُعاد تصنيفها لأمانة المالك مهما كانت
// "جهة الإصدار" (lease.invoice_issuer) — أي أن إقرار ضريبة القيمة المضافة يستمر عبر إقرار
// الشركة نفسها بصرف النظر عمّن يظهر اسمه على الفاتورة، حتى تُبنى لاحقاً آلية تسجيل ضريبي منفصل
// للمالك إن احتاج ذلك فعلاً. فقط الجزء الصافي (غير الضريبة) من كل مكوّن مُحصَّل يُعاد تصنيفه.
const { ApiError } = require('../middleware/asyncHandler');
const { getAccountByCode } = require('./inventory');
const { postJournalEntry } = require('./accounting');
const { round2 } = require('./money');
const owners = require('./owners');
const managementContracts = require('./managementContracts');

function splitVatInclusive(amount) {
  const vatAmount = round2(Number(amount) - (Number(amount) / 1.15));
  const netAmount = round2(Number(amount) - vatAmount);
  return { netAmount, vatAmount };
}
function splitByTreatment(amount, treatment) {
  if (treatment === 'taxable') return splitVatInclusive(amount);
  return { netAmount: round2(Number(amount)), vatAmount: 0 };
}

/** يحلّ عقاراً مُدارَاً لفاتورة معيّنة عبر: فاتورة → استحقاق جدول (recurring_contract_runs) →
 * عقد دوري → عقد إيجار → وحدات → عقار. يعيد null فوراً إن لم تكن الفاتورة فاتورة إيجار أصلاً، أو
 * كانت فاتورة إيجار لكن عقارها غير خاضع لعقد إدارة فعّال الآن (حالة طلب K العادية — صفر تغيير
 * سلوك). هذا هو نقطة الدخول الوحيدة التي تُبقي كل تحصيل آخر في النظام (كل قطاع سابق) بلا أي
 * أثر على الإطلاق. */
async function resolveManagedPropertyForInvoice(client, invoiceId) {
  const { rows } = await client.query(
    `SELECT p.id AS property_id, l.id AS lease_id
     FROM recurring_contract_runs r
     JOIN recurring_contracts rc ON rc.id = r.contract_id
     JOIN leases l ON l.recurring_contract_id = rc.id
     JOIN lease_units lu ON lu.lease_id = l.id
     JOIN property_units u ON u.id = lu.unit_id
     JOIN properties p ON p.id = u.property_id
     WHERE r.invoice_id = $1 LIMIT 1`,
    [invoiceId]
  );
  if (!rows[0]) return null;
  const contract = await managementContracts.getActiveManagementContractForProperty(client, rows[0].property_id);
  if (!contract) return null;
  return { propertyId: rows[0].property_id, leaseId: rows[0].lease_id, contract };
}

/** التوزيع على الملّاك يُعطي آخر مالك ما تبقّى من المبلغ (لامتصاص كسور التقريب) — وهذا صحيح فقط
 * إن كان مجموع النِسَب 100% فعلاً؛ وإلا ابتلع آخر مالك حصة غير مسجَّلة. فيُرفَض أي توزيع قبل ذلك.
 * السماح 0.01 يغطي 33.33% × 3. */
function assertFullOwnership(ownersForProperty) {
  const total = ownersForProperty.reduce((s, o) => s + Number(o.ownership_percent), 0);
  if (round2(Math.abs(100 - total)) > 0.01) {
    throw new ApiError(400, `هذا العقار لا يملك ملّاكاً مسجَّلين بنسبة 100% (المسجَّل حالياً: ${round2(total)}%)، يرجى إكمال نِسَب الملكية قبل التحصيل/الاحتساب`);
  }
}

async function computeFee(contract, baseAmount) {
  if (!(Number(baseAmount) > 0)) return 0;
  if (contract.fee_percent != null) return round2(Number(baseAmount) * Number(contract.fee_percent) / 100);
  return round2(Number(contract.fee_amount || 0));
}

/** قيد إعادة التصنيف + قيد الأتعاب (بند 4 من المواصفة بالحرف). يُستدعى بعد كل تخصيص سند
 * قبض/شيك حقيقي على فاتورة (customers.js's /receipts، leases.js's /:id/cheques) — لا تأثير
 * لأي فاتورة أخرى (غير إيجار، أو إيجار عقار غير مُدار) إذ resolveManagedPropertyForInvoice
 * تُرجِع null فوراً لها. */
async function settleCollectionToOwner(client, { invoiceId, collectedAmount, entryDate, createdBy, receiptJournalEntryId }) {
  if (!(Number(collectedAmount) > 0)) return null;
  const resolved = await resolveManagedPropertyForInvoice(client, invoiceId);
  if (!resolved) return null;
  const { propertyId, leaseId, contract } = resolved;

  const { rows: invRows } = await client.query('SELECT * FROM pos_invoices WHERE id = $1', [invoiceId]);
  const invoice = invRows[0];
  if (!invoice || !invoice.journal_entry_id) return null;

  const arAccount = await getAccountByCode(client, '1100');
  const vatAccount = await getAccountByCode(client, '2100');
  const ownerAccount = await owners.getOwnerControlAccount(client);

  // سطور الفاتورة الأصلية الدائنة (الإيراد بمكوّناته) باستثناء الضريبة — هذه وحدها تُعاد
  // تصنيفها، بنسبة (المُحصَّل / إجمالي الفاتورة) تناسبياً مع التحصيل الجزئي.
  const { rows: originalLines } = await client.query(
    `SELECT * FROM journal_lines WHERE entry_id = $1 AND credit > 0 AND account_id != $2 AND account_id != $3`,
    [invoice.journal_entry_id, arAccount.id, vatAccount.id]
  );
  if (originalLines.length === 0) return null;

  const ratio = Math.min(1, Number(collectedAmount) / Number(invoice.total));
  const ownersForProperty = await owners.getOwnersForProperty(client, propertyId);
  assertFullOwnership(ownersForProperty);

  const reclassLines = [];
  let totalNetCollected = 0;
  for (const line of originalLines) {
    const portion = round2(Number(line.credit) * ratio);
    if (portion <= 0) continue;
    reclassLines.push({ accountId: line.account_id, debit: portion, credit: 0 });
    totalNetCollected = round2(totalNetCollected + portion);
  }
  if (totalNetCollected <= 0) return null;

  let remaining = totalNetCollected;
  const perOwnerShares = [];
  ownersForProperty.forEach((o, idx) => {
    const isLast = idx === ownersForProperty.length - 1;
    const share = isLast ? remaining : round2(totalNetCollected * Number(o.ownership_percent) / 100);
    remaining = round2(remaining - share);
    if (share > 0) perOwnerShares.push({ ownerEntityId: o.owner_entity_id, share });
    reclassLines.push({ accountId: ownerAccount.id, entityId: o.owner_entity_id, debit: 0, credit: share });
  });

  const reclassEntry = await postJournalEntry(client, {
    entryDate, description: `إعادة تصنيف تحصيل إيجار نيابة عن المالك - فاتورة ${invoice.number}`,
    sourceType: 'owner_collection_reclass', sourceId: invoiceId, createdBy, lines: reclassLines,
  });

  // قيد الأتعاب — أساسها (المحصَّل فعلياً) أو (المستحق بحسب الفاتورة الكاملة) حسب عقد الإدارة.
  // ملاحظة: أساس "due" يُحتسَب هنا عند أول تحصيل فقط (لا عند مجرد اعتماد الفاتورة)، إذ أمانة
  // المالك نفسها لا تُقيَّد إلا عند التحصيل الفعلي (انظر تعليق الملف أعلاه) — قرار يحتاج تأكيد
  // المنسّق إن كان "due" يُقصَد به احتساب الأتعاب فور الفوترة بصرف النظر عن التحصيل.
  // كلا الأساسين صافٍ من الضريبة، فنفس النسبة تعطي نفس الأتعاب على فاتورة محصَّلة بالكامل.
  // أتعاب "due" (الفاتورة كاملةً) والمبلغ الثابت (أياً كان الأساس) لا يتناسبان مع حجم الدفعة،
  // فيُحتسَبان مرة واحدة فقط لكل فاتورة: تحصيل جزئي ثانٍ لا يُعيد احتسابهما (تسوية سابقة معكوسة
  // بارتجاع شيك لا تُحسَب). النسبة من المُحصَّل وحدها تُحتسَب مع كل دفعة، إذ كل دفعة تنتج حصتها.
  const feeOncePerInvoice = contract.fee_basis === 'due' || contract.fee_percent == null;
  let feeAlreadyCharged = false;
  if (feeOncePerInvoice) {
    const { rows: charged } = await client.query(
      `SELECT 1 FROM owner_collection_settlements WHERE invoice_id = $1 AND fee_journal_entry_id IS NOT NULL AND reversed = false LIMIT 1`,
      [invoiceId]
    );
    feeAlreadyCharged = charged.length > 0;
  }
  const feeBase = contract.fee_basis === 'due' ? Number(invoice.subtotal) : totalNetCollected;
  const feeTotal = feeAlreadyCharged ? 0 : await computeFee(contract, feeBase);
  let feeEntry = null; let feeNet = 0; let feeVat = 0;
  if (feeTotal > 0) {
    const split = splitByTreatment(feeTotal, contract.fee_tax_treatment);
    feeNet = split.netAmount; feeVat = split.vatAmount;
    const feeAccount = await getAccountByCode(client, '4200');
    const feeLines = [];
    let feeRemaining = feeTotal;
    perOwnerShares.forEach((s, idx) => {
      const isLast = idx === perOwnerShares.length - 1;
      const ownerFeeShare = isLast ? feeRemaining : round2(feeTotal * (s.share / totalNetCollected));
      feeRemaining = round2(feeRemaining - ownerFeeShare);
      if (ownerFeeShare > 0) feeLines.push({ accountId: ownerAccount.id, entityId: s.ownerEntityId, debit: ownerFeeShare, credit: 0 });
    });
    feeLines.push({ accountId: feeAccount.id, debit: 0, credit: feeNet });
    if (feeVat > 0) feeLines.push({ accountId: vatAccount.id, debit: 0, credit: feeVat });
    feeEntry = await postJournalEntry(client, {
      entryDate, description: `أتعاب إدارة أملاك - فاتورة ${invoice.number}`,
      sourceType: 'owner_management_fee', sourceId: invoiceId, createdBy, lines: feeLines,
    });
  }

  const settlements = [];
  for (const s of perOwnerShares) {
    const { rows } = await client.query(
      `INSERT INTO owner_collection_settlements (owner_entity_id, property_id, lease_id, invoice_id, collected_amount, owner_share, fee_amount, fee_vat, entry_date, receipt_journal_entry_id, reclass_journal_entry_id, fee_journal_entry_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [s.ownerEntityId, propertyId, leaseId, invoiceId, collectedAmount, s.share,
        round2(feeNet * (s.share / totalNetCollected)), round2(feeVat * (s.share / totalNetCollected)),
        entryDate, receiptJournalEntryId || null, reclassEntry.id, feeEntry?.id || null]
    );
    settlements.push(rows[0]);
  }
  return { reclassEntry, feeEntry, settlements };
}

/** ارتجاع شيك بعد أن سُوِّيت تسوية مالك عليه بالفعل (حالة نادرة لكن ممكنة: الشيك استُلم،
 * سُوِّيت أمانة المالك والأتعاب فوراً، ثم ارتجع لاحقاً) — يعكس كل تسوية (تصنيف + أتعاب) لم
 * تُعكَس بعد لنفس قيد الاستلام، بنفس أسلوب عكس customer_receipt_allocations في routes/leases.js.
 * لا شيء يحدث إن لم توجد تسويات أصلاً (كل تحصيل عادي غير مُدار). */
async function reverseOwnerSettlementsForReceipt(client, { receiptJournalEntryId, entryDate, createdBy }) {
  const { rows } = await client.query(
    `SELECT * FROM owner_collection_settlements WHERE receipt_journal_entry_id = $1 AND reversed = false`,
    [receiptJournalEntryId]
  );
  // صف تسوية لكل مالك، لكن قيد التصنيف وقيد الأتعاب مشتركان بين كل ملّاك العقار — فيُعكَس كل
  // قيد مرة واحدة فقط، لا مرة لكل مالك (وإلا تضاعف العكس في الملكية المشتركة).
  const reversedEntries = new Set();
  for (const s of rows) {
    if (reversedEntries.has(s.reclass_journal_entry_id)) {
      await client.query('UPDATE owner_collection_settlements SET reversed = true WHERE id = $1', [s.id]);
      continue;
    }
    reversedEntries.add(s.reclass_journal_entry_id);
    const { rows: reclassLines } = await client.query('SELECT * FROM journal_lines WHERE entry_id = $1', [s.reclass_journal_entry_id]);
    const reversedReclassLines = reclassLines.map((l) => ({ accountId: l.account_id, entityId: l.entity_id || undefined, debit: Number(l.credit), credit: Number(l.debit) }));
    await postJournalEntry(client, {
      entryDate, description: `عكس إعادة تصنيف تحصيل - ارتجاع شيك`, sourceType: 'owner_collection_reclass_reversal', sourceId: s.id, createdBy, lines: reversedReclassLines,
    });
    if (s.fee_journal_entry_id) {
      const { rows: feeLines } = await client.query('SELECT * FROM journal_lines WHERE entry_id = $1', [s.fee_journal_entry_id]);
      const reversedFeeLines = feeLines.map((l) => ({ accountId: l.account_id, entityId: l.entity_id || undefined, debit: Number(l.credit), credit: Number(l.debit) }));
      await postJournalEntry(client, {
        entryDate, description: `عكس أتعاب إدارة - ارتجاع شيك`, sourceType: 'owner_management_fee_reversal', sourceId: s.id, createdBy, lines: reversedFeeLines,
      });
    }
    await client.query('UPDATE owner_collection_settlements SET reversed = true WHERE id = $1', [s.id]);
  }
  return rows.length;
}

/** عمولة تأجير جديد/تجديد (بند 2+4) — تُستدعى من routes/leases.js بعد نجاح إنشاء/تجديد العقد.
 * الأساس المفترَض: قسط إيجار واحد (أول استحقاق في الجدول) — افتراض صريح يحتاج تأكيد المنسّق،
 * إذ لم تحدد المواصفة الأساس (قد يكون إجمالي العقد، أو شهراً واحداً، أو غير ذلك). لا أثر إطلاقاً
 * إن لم يكن عقار العقد تحت إدارة فعّالة. */
async function postLeasingCommission(client, { leaseId, kind, createdBy, entryDate }) {
  const { rows: leaseRows } = await client.query(
    `SELECT l.*, rc.amount AS base_rent FROM leases l JOIN recurring_contracts rc ON rc.id = l.recurring_contract_id WHERE l.id = $1`,
    [leaseId]
  );
  const lease = leaseRows[0];
  if (!lease) return null;
  const { rows: unitRows } = await client.query(
    `SELECT u.property_id FROM lease_units lu JOIN property_units u ON u.id = lu.unit_id WHERE lu.lease_id = $1 LIMIT 1`,
    [leaseId]
  );
  if (!unitRows[0]) return null;
  const contract = await managementContracts.getActiveManagementContractForProperty(client, unitRows[0].property_id);
  if (!contract) return null;

  const percent = kind === 'renewal' ? contract.renewal_commission_percent : contract.leasing_commission_percent;
  const flat = kind === 'renewal' ? contract.renewal_commission_amount : contract.leasing_commission_amount;
  if (percent == null && flat == null) return null;
  const commissionTotal = percent != null ? round2(Number(lease.base_rent) * Number(percent) / 100) : round2(Number(flat));
  if (!(commissionTotal > 0)) return null;

  const ownersForProperty = await owners.getOwnersForProperty(client, unitRows[0].property_id);
  assertFullOwnership(ownersForProperty);
  const ownerAccount = await owners.getOwnerControlAccount(client);
  const vatAccount = await getAccountByCode(client, '2100');
  const commissionAccount = await getAccountByCode(client, '4210');
  const { netAmount, vatAmount } = splitByTreatment(commissionTotal, contract.fee_tax_treatment);

  const lines = [];
  let remaining = commissionTotal;
  ownersForProperty.forEach((o, idx) => {
    const isLast = idx === ownersForProperty.length - 1;
    const share = isLast ? remaining : round2(commissionTotal * Number(o.ownership_percent) / 100);
    remaining = round2(remaining - share);
    if (share > 0) lines.push({ accountId: ownerAccount.id, entityId: o.owner_entity_id, debit: share, credit: 0 });
  });
  lines.push({ accountId: commissionAccount.id, debit: 0, credit: netAmount });
  if (vatAmount > 0) lines.push({ accountId: vatAccount.id, debit: 0, credit: vatAmount });

  return postJournalEntry(client, {
    entryDate, description: `عمولة ${kind === 'renewal' ? 'تجديد' : 'تأجير جديد'} - عقد ${lease.lease_no || `#${leaseId.slice(0, 8)}`}`,
    sourceType: 'owner_leasing_commission', sourceId: leaseId, createdBy, lines,
  });
}

/** رصيد أمانة مالك واحد الآن (مدين = أقل مما يستحقه، دائن طبيعي). */
async function getOwnerTrustBalance(client, ownerEntityId) {
  const ownerAccount = await owners.getOwnerControlAccount(client);
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(credit - debit), 0) AS balance FROM journal_lines WHERE account_id = $1 AND entity_id = $2`,
    [ownerAccount.id, ownerEntityId]
  );
  return round2(Number(rows[0].balance));
}

/** مصروف نيابة عن مالك (بند 6) — إما صرف مباشر (payAccountId/payEntityId: Dr أمانة المالك / Cr
 * الصندوق أو البنك)، أو إعادة تصنيف فاتورة مورّد مُرحَّلة بالفعل (purchaseInvoiceId: Dr أمانة
 * المالك / Cr نفس حساب(ات) المصروف التي رُحِّلت عليها الفاتورة أصلاً — تُخرِجها من ربحية
 * الشركة وتُحمِّلها على المالك بأثر رجعي). يتجاوز السقف فيبقى 'pending_approval' بلا قيد حتى
 * owner_financial_approval. */
async function chargeOwnerExpense(client, { propertyId, ownerEntityId, workOrderId, purchaseInvoiceId, amount, description, referenceNo, payAccountId, payEntityId, threshold, entryDate, createdBy }) {
  if (!(Number(amount) > 0)) throw new ApiError(400, 'المبلغ يجب أن يكون أكبر من صفر');
  const exceedsThreshold = threshold != null && Number(amount) > Number(threshold);
  const { rows } = await client.query(
    `INSERT INTO owner_expenses (property_id, owner_entity_id, work_order_id, purchase_invoice_id, amount, description, reference_no, pay_account_id, pay_entity_id, exceeds_threshold, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [propertyId, ownerEntityId, workOrderId || null, purchaseInvoiceId || null, amount, description, referenceNo || null,
      payAccountId || null, payEntityId || null, exceedsThreshold, exceedsThreshold ? 'pending_approval' : 'posted', createdBy]
  );
  const expense = rows[0];
  if (exceedsThreshold) return expense;
  return postOwnerExpenseEntry(client, { expense, entryDate, createdBy });
}

async function postOwnerExpenseEntry(client, { expense, entryDate, createdBy }) {
  const ownerAccount = await owners.getOwnerControlAccount(client);
  const lines = [];
  if (expense.purchase_invoice_id) {
    const { rows: invRows } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [expense.purchase_invoice_id]);
    const inv = invRows[0];
    if (!inv || !inv.journal_entry_id) throw new ApiError(400, 'فاتورة المورّد غير مرحَّلة بعد');
    // ضريبة المدخلات (1300) تبقى كاملةً قابلة للاسترداد للشركة — هي المشتري النظامي مهما كان من
    // يتحمّل التكلفة؛ فلا يُحمَّل المالك إلا الصافي. لذا amount هنا هو الصافي المحمَّل على المالك،
    // لا إجمالي الفاتورة شاملاً الضريبة، ولا يجوز أن يتجاوز صافي الفاتورة.
    const { rows: expenseLines } = await client.query(
      `SELECT * FROM journal_lines WHERE entry_id = $1 AND debit > 0 AND account_id NOT IN (SELECT id FROM accounts WHERE code IN ('2100', '1300'))`,
      [inv.journal_entry_id]
    );
    const invoiceNet = round2(expenseLines.reduce((s, l) => s + Number(l.debit), 0));
    if (Number(expense.amount) > invoiceNet + 0.005) {
      throw new ApiError(400, `المبلغ المحمَّل على المالك يتجاوز صافي فاتورة المورّد بلا ضريبة (${invoiceNet}) — ضريبة المدخلات تبقى للشركة`);
    }
    let remaining = round2(Number(expense.amount));
    expenseLines.forEach((l, idx) => {
      const portion = idx === expenseLines.length - 1 ? remaining : round2(Number(l.debit) * Number(expense.amount) / invoiceNet);
      remaining = round2(remaining - portion);
      if (portion > 0) lines.push({ accountId: l.account_id, debit: 0, credit: portion });
    });
  } else {
    if (!expense.pay_account_id) throw new ApiError(400, 'حساب الدفع مطلوب');
    lines.push({ accountId: expense.pay_account_id, entityId: expense.pay_entity_id || undefined, debit: 0, credit: expense.amount });
  }
  lines.push({ accountId: ownerAccount.id, entityId: expense.owner_entity_id, debit: expense.amount, credit: 0 });
  const entry = await postJournalEntry(client, {
    entryDate, description: `مصروف نيابة عن مالك - ${expense.description}`,
    sourceType: 'owner_expense', sourceId: expense.id, createdBy, lines,
  });
  await client.query(`UPDATE owner_expenses SET status = 'posted', journal_entry_id = $1 WHERE id = $2`, [entry.id, expense.id]);
  return { ...expense, status: 'posted', journal_entry_id: entry.id };
}

async function approveOwnerExpense(client, { id, approvedBy, entryDate }) {
  const { rows } = await client.query(`SELECT * FROM owner_expenses WHERE id = $1 AND status = 'pending_approval'`, [id]);
  const expense = rows[0];
  if (!expense) throw new ApiError(404, 'لا يوجد مصروف بانتظار الاعتماد بهذا المعرّف');
  await client.query(`UPDATE owner_expenses SET status = 'approved', approved_by = $1, approved_at = now() WHERE id = $2`, [approvedBy, id]);
  return postOwnerExpenseEntry(client, { expense: { ...expense, status: 'approved' }, entryDate, createdBy: approvedBy });
}

/** صرف دوري لمالك (بند 7) — لا يُنشئ القيد إلا عند الاعتماد، ويُمنع الاعتماد إن تجاوز المبلغ
 * رصيد المالك الحالي (شرط المواصفة الصريح: "كشف يمنع صرف أكثر من رصيده"). */
async function recordOwnerPayout(client, { ownerEntityId, amount, payoutDate, payAccountId, payEntityId, note, createdBy }) {
  if (!(Number(amount) > 0)) throw new ApiError(400, 'مبلغ الصرف يجب أن يكون أكبر من صفر');
  const { rows } = await client.query(
    `INSERT INTO owner_payouts (owner_entity_id, amount, payout_date, pay_account_id, pay_entity_id, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [ownerEntityId, amount, payoutDate, payAccountId, payEntityId || null, note || null, createdBy]
  );
  return rows[0];
}

async function approveOwnerPayout(client, { id, approvedBy, entryDate }) {
  const { rows } = await client.query(`SELECT * FROM owner_payouts WHERE id = $1 AND status = 'pending_approval'`, [id]);
  const payout = rows[0];
  if (!payout) throw new ApiError(404, 'لا يوجد سند صرف بانتظار الاعتماد بهذا المعرّف');
  const balance = await getOwnerTrustBalance(client, payout.owner_entity_id);
  if (Number(payout.amount) > balance + 0.01) throw new ApiError(400, `لا يمكن صرف أكثر من رصيد المالك الحالي (${balance})`);
  const ownerAccount = await owners.getOwnerControlAccount(client);
  const entry = await postJournalEntry(client, {
    entryDate, description: `صرف دفعة لمالك - سند #${id.slice(0, 8)}`,
    sourceType: 'owner_payout', sourceId: id, createdBy: approvedBy,
    lines: [
      { accountId: ownerAccount.id, entityId: payout.owner_entity_id, debit: payout.amount, credit: 0 },
      { accountId: payout.pay_account_id, entityId: payout.pay_entity_id || undefined, debit: 0, credit: payout.amount },
    ],
  });
  await client.query(`UPDATE owner_payouts SET status = 'paid', approved_by = $1, approved_at = now(), journal_entry_id = $2 WHERE id = $3`, [approvedBy, entry.id, id]);
  return { ...payout, status: 'paid', journal_entry_id: entry.id };
}

module.exports = {
  resolveManagedPropertyForInvoice, settleCollectionToOwner, reverseOwnerSettlementsForReceipt, postLeasingCommission,
  getOwnerTrustBalance, chargeOwnerExpense, approveOwnerExpense,
  recordOwnerPayout, approveOwnerPayout,
};
