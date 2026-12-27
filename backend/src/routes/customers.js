const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { accountBalance, postJournalEntry } = require('../services/accounting');
const { requireRole, hasPermission } = require('../middleware/auth');
const { round2 } = require('../services/money');
const ownerTrust = require('../services/ownerTrust');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

/** Redacts extra.salonSensitiveNotes (dye formula/allergy notes — طلب I، الصالون) from a
 * customer row unless the requesting user holds 'view_salon_sensitive_notes' — same
 * "hide a sensitive field unless the special permission is held" pattern already proven by
 * 'view_customer_measurements' (طلب H), just applied to a plain subledger_entities.extra key
 * instead of a whole separate table. Every other `extra` field stays visible to everyone,
 * exactly as before this phase. */
async function redactSensitiveCustomerFields(req, rows) {
  if (await hasPermission(pool, req.user, 'view_salon_sensitive_notes')) return rows;
  const list = Array.isArray(rows) ? rows : [rows];
  for (const r of list) {
    if (r?.extra?.salonSensitiveNotes) r.extra = { ...r.extra, salonSensitiveNotes: null, salonSensitiveNotesHidden: true };
  }
  return rows;
}

async function getCustomerControlAccount(client) {
  const { rows } = await client.query("SELECT * FROM accounts WHERE code = '1100'");
  if (!rows[0]) throw new ApiError(500, 'حساب أساسي مفقود: 1100');
  return rows[0];
}

router.get('/', asyncHandler(async (req, res) => {
  const { query, customerType } = req.query;
  const account = await getCustomerControlAccount(pool);
  const params = [account.id];
  let where = 'control_account_id = $1 AND is_active';
  if (query) {
    params.push(`%${query}%`);
    where += ` AND (name ILIKE $${params.length} OR (extra->>'phone') ILIKE $${params.length})`;
  }
  if (customerType) {
    params.push(customerType);
    where += ` AND (extra->>'customerType') = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT * FROM subledger_entities WHERE ${where} ORDER BY name LIMIT 50`,
    params
  );
  res.json(await redactSensitiveCustomerFields(req, rows));
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const account = await getCustomerControlAccount(pool);
  const { rows } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
  const customer = rows[0];
  if (!customer) throw new ApiError(404, 'عميل غير موجود');
  const { debit, credit } = await accountBalance(pool, { accountId: account.id, entityId: id });
  const [redacted] = await redactSensitiveCustomerFields(req, [customer]);
  res.json({ ...redacted, balance: debit - credit });
}));

router.post('/', asyncHandler(async (req, res) => {
  const { name, phone, notes, customerType, vehicleType, tradeName, vatNumber, crNumber, address, salonSensitiveNotes } = req.body;
  if (!name) throw new ApiError(400, 'اسم العميل مطلوب');
  // 'tenant' (طلب K، إدارة الأملاك) — مستأجر وحدة/عقار، يُبنى على بطاقة العميل نفسها بلا أي حقل
  // سريري/قطاعي إضافي (نفس ما تحتاجه بطاقة العميل أصلاً: اسم النشاط/الرقم الضريبي/السجل
  // التجاري/العنوان، كلها موجودة أدناه).
  const finalType = customerType === 'delivery_rider' ? 'delivery_rider' : customerType === 'tenant' ? 'tenant' : 'regular';
  const account = await getCustomerControlAccount(pool);
  const { rows: countRows } = await pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [account.id]);
  const code = `CUST-${countRows[0].n + 1}`;
  const extra = {
    phone: phone || null, notes: notes || null, customerType: finalType,
    vehicleType: finalType === 'delivery_rider' ? (vehicleType || null) : null,
    loyaltyPoints: 0,
    tradeName: tradeName || null,
    vatNumber: vatNumber || null,
    crNumber: crNumber || null,
    address: address ? { city: address.city || null, district: address.district || null, street: address.street || null, postalCode: address.postalCode || null } : null,
    // طلب I، الصالون — صيغة صبغة/حساسية معروفة، تُعرَض كتحذير عند الحجز/الفوترة لمن يملك
    // صلاحية view_salon_sensitive_notes فقط (انظر redactSensitiveCustomerFields أعلاه).
    salonSensitiveNotes: salonSensitiveNotes || null,
  };
  const { rows } = await pool.query(
    `INSERT INTO subledger_entities (control_account_id, code, name, extra) VALUES ($1,$2,$3,$4) RETURNING *`,
    [account.id, code, name, extra]
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { name, phone, notes, customerType, vehicleType, tradeName, vatNumber, crNumber, address, defaultPriceListId, salonSensitiveNotes } = req.body;
  const account = await getCustomerControlAccount(pool);
  const { rows: existing } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
  if (!existing[0]) throw new ApiError(404, 'عميل غير موجود');
  const finalType = customerType === 'delivery_rider' ? 'delivery_rider' : customerType === 'tenant' ? 'tenant' : 'regular';
  // Only overwritten when the caller holds the view permission too — otherwise a redacted
  // GET-then-PUT round trip (the frontend edit form) would silently wipe the real notes with
  // the null placeholder redactSensitiveCustomerFields sends to unprivileged viewers.
  const canSeeSensitive = await hasPermission(pool, req.user, 'view_salon_sensitive_notes');
  const extra = {
    ...existing[0].extra,
    phone: phone ?? existing[0].extra.phone,
    notes: notes ?? existing[0].extra.notes,
    customerType: finalType,
    vehicleType: finalType === 'delivery_rider' ? (vehicleType ?? existing[0].extra.vehicleType) : null,
    tradeName: tradeName ?? existing[0].extra.tradeName ?? null,
    vatNumber: vatNumber ?? existing[0].extra.vatNumber ?? null,
    crNumber: crNumber ?? existing[0].extra.crNumber ?? null,
    address: address ? { city: address.city || null, district: address.district || null, street: address.street || null, postalCode: address.postalCode || null } : (existing[0].extra.address ?? null),
    // The price list (retail/wholesale/a specific contract price) this customer buys at by
    // default — see services/priceLists.js resolvePrice(). null/omitted means "use whichever
    // price list is flagged is_default" (the plain retail list, out of the box).
    defaultPriceListId: defaultPriceListId !== undefined ? (defaultPriceListId || null) : (existing[0].extra.defaultPriceListId ?? null),
    salonSensitiveNotes: canSeeSensitive && salonSensitiveNotes !== undefined ? (salonSensitiveNotes || null) : (existing[0].extra.salonSensitiveNotes ?? null),
  };
  const { rows } = await pool.query(
    `UPDATE subledger_entities SET name = $1, extra = $2 WHERE id = $3 RETURNING *`,
    [name || existing[0].name, extra, id]
  );
  res.json(rows[0]);
}));

// ---------- سند قبض من العميل (مع تخصيص اختياري على فواتير محددة) ----------
// Mirrors suppliers.js's POST /:id/payments exactly, debit/credit sides reversed (we're
// receiving money, not paying it out) and pointed at pos_invoices/customer_receipt_allocations
// instead of purchase_invoices/supplier_payment_allocations — no invoice-level receipt
// allocation existed anywhere before this (migration 034).
router.post('/:id/receipts', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { amount, receiptAccountCode, entryDate, description, allocations, cashierId } = req.body;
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

  const result = await withTransaction(async (client) => {
    const arAccount = await getCustomerControlAccount(client);
    const { rows: custRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, arAccount.id]);
    if (!custRows[0]) throw new ApiError(404, 'العميل غير موجود');
    const { rows: payAccountRows } = await client.query('SELECT * FROM accounts WHERE code = $1', [receiptAccountCode]);
    const payAccount = payAccountRows[0];
    const entry = await postJournalEntry(client, {
      entryDate,
      description: description || `سند قبض من العميل ${custRows[0].name}`,
      sourceType: 'customer_receipt',
      sourceId: id,
      createdBy: req.user.id,
      lines: [
        { accountId: payAccount.id, debit: amt, credit: 0, entityId: receiptAccountCode === '1000' ? cashierId : undefined },
        { accountId: arAccount.id, debit: 0, credit: amt, entityId: id },
      ],
    });
    if (Array.isArray(allocations)) {
      for (const a of allocations) {
        if (!a.invoiceId || !(Number(a.amount) > 0)) continue;
        const { rows: invRows } = await client.query(`SELECT id FROM pos_invoices WHERE id = $1 AND customer_id = $2 AND doc_type = 'sale' AND (invoice_kind IS NULL OR invoice_kind <> 'reservation_deposit')`, [a.invoiceId, id]);
        if (!invRows[0]) throw new ApiError(400, 'إحدى الفواتير المخصَّصة لا تخص هذا العميل');
        await client.query('INSERT INTO customer_receipt_allocations (journal_entry_id, invoice_id, allocated_amount) VALUES ($1,$2,$3)', [entry.id, a.invoiceId, a.amount]);
        // طلب R (شركة إدارة أملاك للغير) — إن كانت هذه الفاتورة فاتورة إيجار لعقار تحت عقد إدارة
        // فعّال، يُعاد تصنيف المُحصَّل لأمانة المالك وتُحتسَب أتعاب الإدارة تلقائياً؛ لا تأثير
        // على أي فاتورة أخرى (ownerTrust.js's resolveManagedPropertyForInvoice تُرجِع null فوراً).
        await ownerTrust.settleCollectionToOwner(client, { invoiceId: a.invoiceId, collectedAmount: a.amount, entryDate, createdBy: req.user.id, receiptJournalEntryId: entry.id });
      }
    }
    return entry;
  });
  res.status(201).json(result);
}));

// Every posted sale invoice for this customer, minus any posted credit notes against it, minus
// amounts already allocated from a receipt — mirrors suppliers.js's GET /:id/open-invoices.
// Excludes invoice_kind='reservation_deposit' rows (deposits.js's recordAdvanceDeposit/
// recordTrustDeposit/recordPackageDeposit/recordLeaseSecurityDeposit...): those are printable
// receipt documents for cash already collected into a liability account (Dr cash / Cr 2200 or
// 2300), never an AR debit, so they are never real open debt — found while building Request K
// when a lease security-deposit invoice (a real tenant subledger entity, unlike most prior
// deposit callers) surfaced in this list even though it was fully paid at signing.
router.get('/:id/open-invoices', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT inv.id, inv.number, inv.business_date AS "invoiceDate", inv.total,
       COALESCE((SELECT SUM(cn.total) FROM pos_invoices cn WHERE cn.original_invoice_id = inv.id AND cn.doc_type = 'credit_note'), 0) AS returned_total,
       COALESCE((SELECT SUM(a.allocated_amount) FROM customer_receipt_allocations a WHERE a.invoice_id = inv.id), 0) AS allocated_total
     FROM pos_invoices inv
     WHERE inv.customer_id = $1 AND inv.doc_type = 'sale' AND (inv.invoice_kind IS NULL OR inv.invoice_kind <> 'reservation_deposit')
     ORDER BY inv.business_date`,
    [id]
  );
  const openInvoices = rows
    .map((r) => ({ id: r.id, number: r.number, invoiceDate: r.invoiceDate, total: Number(r.total), remaining: round2(Number(r.total) - Number(r.returned_total) - Number(r.allocated_total)) }))
    .filter((r) => r.remaining > 0.01);
  res.json(openInvoices);
}));

module.exports = router;
