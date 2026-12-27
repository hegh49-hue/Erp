// سند قبض عميل بتخصيص اختياري على فواتير — نُقل حرفياً من routes/customers.js's POST /:id/receipts
// (بلا تغيير سلوك) ليستدعيه أيضاً سداد حساب النزيل بالفندق بدل تكرار القيد والتخصيص.
const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const ownerTrust = require('./ownerTrust');

async function recordCustomerReceipt(client, { customerId, amount, receiptAccountCode, entryDate, description, allocations, cashierId, createdBy }) {
  const amt = Number(amount);
  if (!amt || amt <= 0) throw new ApiError(400, 'مبلغ السند مطلوب ويجب أن يكون أكبر من صفر');
  // '1000' (النقدية — طلب K، إدارة الأملاك: تحصيل إيجار نقداً) يحتاج cashierId كعنصر تحليلي؛
  // '1010' (البنك) لا يحتاج شيئاً كالسابق.
  if (!['1000', '1010'].includes(receiptAccountCode)) throw new ApiError(400, 'قبض العملاء متاح عبر حساب النقدية (1000) أو البنك (1010) فقط');
  if (receiptAccountCode === '1000' && !cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المستلم للنقدية');
  if (!entryDate) throw new ApiError(400, 'تاريخ السند مطلوب');
  if (Array.isArray(allocations) && allocations.length > 0) {
    const allocTotal = allocations.reduce((s, a) => s + (Number(a.amount) || 0), 0);
    if (Math.abs(allocTotal - amt) > 0.01) throw new ApiError(400, 'مجموع التخصيص على الفواتير يجب أن يساوي مبلغ السند بالضبط');
  }

  const { rows: arRows } = await client.query("SELECT * FROM accounts WHERE code = '1100'");
  const arAccount = arRows[0];
  if (!arAccount) throw new ApiError(500, 'حساب أساسي مفقود: 1100');
  const { rows: custRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [customerId, arAccount.id]);
  if (!custRows[0]) throw new ApiError(404, 'العميل غير موجود');
  const { rows: payAccountRows } = await client.query('SELECT * FROM accounts WHERE code = $1', [receiptAccountCode]);
  const payAccount = payAccountRows[0];
  const entry = await postJournalEntry(client, {
    entryDate,
    description: description || `سند قبض من العميل ${custRows[0].name}`,
    sourceType: 'customer_receipt',
    sourceId: customerId,
    createdBy,
    lines: [
      { accountId: payAccount.id, debit: amt, credit: 0, entityId: receiptAccountCode === '1000' ? cashierId : undefined },
      { accountId: arAccount.id, debit: 0, credit: amt, entityId: customerId },
    ],
  });
  if (Array.isArray(allocations)) {
    for (const a of allocations) {
      if (!a.invoiceId || !(Number(a.amount) > 0)) continue;
      const { rows: invRows } = await client.query(`SELECT id FROM pos_invoices WHERE id = $1 AND customer_id = $2 AND doc_type = 'sale' AND (invoice_kind IS NULL OR invoice_kind <> 'reservation_deposit')`, [a.invoiceId, customerId]);
      if (!invRows[0]) throw new ApiError(400, 'إحدى الفواتير المخصَّصة لا تخص هذا العميل');
      await client.query('INSERT INTO customer_receipt_allocations (journal_entry_id, invoice_id, allocated_amount) VALUES ($1,$2,$3)', [entry.id, a.invoiceId, a.amount]);
      // طلب R (شركة إدارة أملاك للغير) — إن كانت هذه الفاتورة فاتورة إيجار لعقار تحت عقد إدارة
      // فعّال، يُعاد تصنيف المُحصَّل لأمانة المالك وتُحتسَب أتعاب الإدارة تلقائياً؛ لا تأثير
      // على أي فاتورة أخرى (ownerTrust.js's resolveManagedPropertyForInvoice تُرجِع null فوراً).
      await ownerTrust.settleCollectionToOwner(client, { invoiceId: a.invoiceId, collectedAmount: a.amount, entryDate, createdBy, receiptJournalEntryId: entry.id });
    }
  }
  return entry;
}

module.exports = { recordCustomerReceipt };
