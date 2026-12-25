// Suppliers module. A supplier IS a subledger_entities row under account '2000' (الذمم
// الدائنة/موردين) — same architecture customers already use under '1100' (routes/customers.js),
// so the existing generic accounting engine (accountBalance, postJournalEntry, the
// movement-check already proven in routes/subledger.js's DELETE /entity/:id) needs zero
// changes to serve suppliers too. Everything that doesn't fit a scalar JSON field in `extra`
// lives in its own child table (supplier_contacts/attachments/items — migration 031).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { accountBalance, postJournalEntry } = require('../services/accounting');
const recovery = require('../services/recovery');
const backup = require('../services/backup');

const router = express.Router();

const VAT_NUMBER_RE = /^\d{15}$/;
// No fine-grained per-user permission system exists in this app yet (role-based only — see
// middleware/auth.js) — "عرض البيانات البنكية" is approximated as admin-only, even though
// an accountant otherwise has full CRUD on suppliers. See the PR description for this
// known limitation.
function canViewBankData(user) { return user.role === 'admin'; }

async function getSupplierControlAccount(client) {
  const { rows } = await client.query("SELECT * FROM accounts WHERE code = '2000'");
  if (!rows[0]) throw new ApiError(500, 'حساب أساسي مفقود: 2000');
  return rows[0];
}

function stripBankIfNeeded(entity, user) {
  if (canViewBankData(user)) return entity;
  const extra = { ...(entity.extra || {}) };
  delete extra.bank;
  return { ...entity, extra };
}

function validateSupplierPayload(body, { partial } = {}) {
  const { name, vatNumber, crExpiryDate, nationalAddress } = body;
  if (!partial && !name) throw new ApiError(400, 'اسم المورد مطلوب');
  if (vatNumber && !VAT_NUMBER_RE.test(vatNumber)) {
    throw new ApiError(400, 'الرقم الضريبي يجب أن يكون 15 رقماً بالضبط');
  }
  if (nationalAddress?.postalCode && !/^\d{5}$/.test(nationalAddress.postalCode)) {
    throw new ApiError(400, 'الرمز البريدي يجب أن يكون 5 أرقام');
  }
  if (nationalAddress?.additionalNumber && !/^\d{4}$/.test(nationalAddress.additionalNumber)) {
    throw new ApiError(400, 'الرقم الإضافي يجب أن يكون 4 أرقام');
  }
  if (crExpiryDate && Number.isNaN(Date.parse(crExpiryDate))) {
    throw new ApiError(400, 'تاريخ انتهاء السجل التجاري غير صالح');
  }
}

async function assertVatNotDuplicate(client, { vatNumber, excludeEntityId }) {
  if (!vatNumber) return;
  const account = await getSupplierControlAccount(client);
  const { rows } = await client.query(
    `SELECT id, name FROM subledger_entities WHERE control_account_id = $1 AND (extra->>'vatNumber') = $2`,
    [account.id, vatNumber]
  );
  const conflict = rows.find((r) => r.id !== excludeEntityId);
  if (conflict) throw new ApiError(409, `الرقم الضريبي مستخدم مسبقاً للمورّد "${conflict.name}"`);
}

function buildExtra(body, existingExtra = {}) {
  return {
    ...existingExtra,
    nameEn: body.nameEn ?? existingExtra.nameEn ?? null,
    supplierType: ['company', 'institution', 'individual'].includes(body.supplierType) ? body.supplierType : (existingExtra.supplierType ?? 'company'),
    vatNumber: body.vatNumber !== undefined ? (body.vatNumber || null) : (existingExtra.vatNumber ?? null),
    crNumber: body.crNumber !== undefined ? (body.crNumber || null) : (existingExtra.crNumber ?? null),
    crExpiryDate: body.crExpiryDate !== undefined ? (body.crExpiryDate || null) : (existingExtra.crExpiryDate ?? null),
    municipalLicenseNumber: body.municipalLicenseNumber !== undefined ? (body.municipalLicenseNumber || null) : (existingExtra.municipalLicenseNumber ?? null),
    nationalAddress: body.nationalAddress !== undefined ? body.nationalAddress : (existingExtra.nationalAddress ?? null),
    paymentTerms: body.paymentTerms !== undefined ? body.paymentTerms : (existingExtra.paymentTerms ?? 'cash'),
    creditLimit: body.creditLimit !== undefined ? (Number(body.creditLimit) || 0) : (existingExtra.creditLimit ?? 0),
    currency: body.currency !== undefined ? body.currency : (existingExtra.currency ?? 'SAR'),
    preferredPaymentMethod: body.preferredPaymentMethod !== undefined ? body.preferredPaymentMethod : (existingExtra.preferredPaymentMethod ?? null),
    leadTimeDays: body.leadTimeDays !== undefined ? (Number(body.leadTimeDays) || 0) : (existingExtra.leadTimeDays ?? 0),
    minOrderAmount: body.minOrderAmount !== undefined ? (Number(body.minOrderAmount) || 0) : (existingExtra.minOrderAmount ?? 0),
    defaultDiscountPercent: body.defaultDiscountPercent !== undefined ? (Number(body.defaultDiscountPercent) || 0) : (existingExtra.defaultDiscountPercent ?? 0),
    vatStatus: body.vatStatus !== undefined ? body.vatStatus : (existingExtra.vatStatus ?? 'subject'),
    bank: body.bank !== undefined ? body.bank : (existingExtra.bank ?? null),
  };
}

router.get('/', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { query, status } = req.query;
  const account = await getSupplierControlAccount(pool);
  const params = [account.id];
  let where = 'control_account_id = $1';
  if (status === 'active') where += ' AND is_active';
  else if (status === 'archived') where += ' AND NOT is_active';
  if (query) {
    params.push(`%${query}%`);
    where += ` AND (name ILIKE $${params.length} OR (extra->>'vatNumber') ILIKE $${params.length} OR code ILIKE $${params.length})`;
  }
  const { rows } = await pool.query(`SELECT * FROM subledger_entities WHERE ${where} ORDER BY name LIMIT 200`, params);
  res.json(rows.map((r) => stripBankIfNeeded(r, req.user)));
}));

router.get('/:id', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const account = await getSupplierControlAccount(pool);
  const { rows } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
  const supplier = rows[0];
  if (!supplier) throw new ApiError(404, 'المورّد غير موجود');
  const { debit, credit } = await accountBalance(pool, { accountId: account.id, entityId: id });
  const { rows: contacts } = await pool.query('SELECT * FROM supplier_contacts WHERE supplier_entity_id = $1 ORDER BY is_primary DESC, created_at', [id]);
  const { rows: attachments } = await pool.query(
    'SELECT id, attachment_type, file_name, expiry_date, uploaded_at FROM supplier_attachments WHERE supplier_entity_id = $1 ORDER BY uploaded_at DESC', [id]
  );
  const { rows: items } = await pool.query(
    `SELECT si.id, si.item_id, si.agreed_price, i.name AS item_name, i.sku FROM supplier_items si JOIN items i ON i.id = si.item_id WHERE si.supplier_entity_id = $1 ORDER BY i.name`, [id]
  );
  res.json({ ...stripBankIfNeeded(supplier, req.user), balance: debit - credit, contacts, attachments, items });
}));

router.post('/', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  validateSupplierPayload(req.body);
  const { name, contacts, items } = req.body;
  await assertVatNotDuplicate(pool, { vatNumber: req.body.vatNumber });
  const result = await withTransaction(async (client) => {
    const account = await getSupplierControlAccount(client);
    const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [account.id]);
    const code = `SUPP-${countRows[0].n + 1}`;
    const extra = buildExtra(req.body);
    const { rows } = await client.query(
      `INSERT INTO subledger_entities (control_account_id, code, name, extra) VALUES ($1,$2,$3,$4) RETURNING *`,
      [account.id, code, name, extra]
    );
    const supplier = rows[0];
    for (const c of (Array.isArray(contacts) ? contacts : [])) {
      if (!c.name) continue;
      await client.query(
        'INSERT INTO supplier_contacts (supplier_entity_id, name, phone, email, title, is_primary) VALUES ($1,$2,$3,$4,$5,$6)',
        [supplier.id, c.name, c.phone || null, c.email || null, c.title || null, !!c.isPrimary]
      );
    }
    for (const it of (Array.isArray(items) ? items : [])) {
      if (!it.itemId) continue;
      await client.query('INSERT INTO supplier_items (supplier_entity_id, item_id, agreed_price) VALUES ($1,$2,$3)', [supplier.id, it.itemId, Number(it.agreedPrice) || null]);
    }
    await recovery.logSecurityEvent(client, { eventType: 'supplier_created', userId: req.user.id, email: req.user.username, detail: `إنشاء المورّد "${name}" (${code})` });
    return supplier;
  });
  res.status(201).json(stripBankIfNeeded(result, req.user));
}));

router.put('/:id', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateSupplierPayload(req.body, { partial: true });
  const { name, contacts, items } = req.body;
  await assertVatNotDuplicate(pool, { vatNumber: req.body.vatNumber, excludeEntityId: id });
  const result = await withTransaction(async (client) => {
    const account = await getSupplierControlAccount(client);
    const { rows: existing } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
    if (!existing[0]) throw new ApiError(404, 'المورّد غير موجود');
    const extra = buildExtra(req.body, existing[0].extra);
    const { rows } = await client.query('UPDATE subledger_entities SET name = $1, extra = $2 WHERE id = $3 RETURNING *', [name || existing[0].name, extra, id]);
    if (Array.isArray(contacts)) {
      await client.query('DELETE FROM supplier_contacts WHERE supplier_entity_id = $1', [id]);
      for (const c of contacts) {
        if (!c.name) continue;
        await client.query(
          'INSERT INTO supplier_contacts (supplier_entity_id, name, phone, email, title, is_primary) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, c.name, c.phone || null, c.email || null, c.title || null, !!c.isPrimary]
        );
      }
    }
    if (Array.isArray(items)) {
      await client.query('DELETE FROM supplier_items WHERE supplier_entity_id = $1', [id]);
      for (const it of items) {
        if (!it.itemId) continue;
        await client.query('INSERT INTO supplier_items (supplier_entity_id, item_id, agreed_price) VALUES ($1,$2,$3)', [id, it.itemId, Number(it.agreedPrice) || null]);
      }
    }
    await recovery.logSecurityEvent(client, { eventType: 'supplier_updated', userId: req.user.id, email: req.user.username, detail: `تعديل بيانات المورّد "${rows[0].name}" (${rows[0].code})` });
    return rows[0];
  });
  res.json(stripBankIfNeeded(result, req.user));
}));

/** Archive ("إيقاف") — the only option when the supplier has movements against it; also
 * available any time as a softer alternative to deletion. Mirrors is_active's existing
 * meaning everywhere else in this app (customers, warehouses, ...). */
router.post('/:id/archive', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE subledger_entities SET is_active = 0 WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new ApiError(404, 'المورّد غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'supplier_archived', userId: req.user.id, email: req.user.username, detail: `إيقاف المورّد "${rows[0].name}" (${rows[0].code})` });
    return rows[0];
  });
  res.json(stripBankIfNeeded(result, req.user));
}));

router.post('/:id/unarchive', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE subledger_entities SET is_active = 1 WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new ApiError(404, 'المورّد غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'supplier_unarchived', userId: req.user.id, email: req.user.username, detail: `إعادة تفعيل المورّد "${rows[0].name}" (${rows[0].code})` });
    return rows[0];
  });
  res.json(stripBankIfNeeded(result, req.user));
}));

/** The single real deletion rule, reused everywhere this module offers delete: no journal
 * line may ever reference this entity (any manual posting, a future purchase invoice, or a
 * payment recorded through POST /:id/payments below) and it must carry no child records of
 * its own (contacts/attachments/items are NOT "movements" — they're just deleted with it —
 * but are reported back for context, same spirit as the Arabic error message's examples). */
async function checkSupplierDeletable(client, id) {
  const { rows: movementRows } = await client.query('SELECT entry_id FROM journal_lines WHERE entity_id = $1 LIMIT 5', [id]);
  if (movementRows.length) {
    const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS n FROM journal_lines WHERE entity_id = $1', [id]);
    return { deletable: false, movementCount: countRows[0].n, exampleEntryIds: movementRows.map((r) => r.entry_id) };
  }
  return { deletable: true };
}

router.delete('/:id', requireRole('admin'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: existing } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1', [id]);
  if (!existing[0]) throw new ApiError(404, 'المورّد غير موجود');
  const check = await checkSupplierDeletable(pool, id);
  if (!check.deletable) {
    throw new ApiError(409, `لا يمكن حذف المورّد "${existing[0].name}" نهائياً — توجد عليه ${check.movementCount} حركة محاسبية مسجّلة ` +
      `(مثال على أرقام القيود: ${check.exampleEntryIds.join('، ')}). استخدم "إيقاف" بدلاً من الحذف.`);
  }
  await withTransaction(async (client) => {
    await client.query('DELETE FROM subledger_entities WHERE id = $1', [id]);
    await recovery.logSecurityEvent(client, { eventType: 'supplier_deleted', userId: req.user.id, email: req.user.username, detail: `حذف المورّد "${existing[0].name}" (${existing[0].code}) نهائياً` });
  });
  res.status(204).end();
}));

/** Bulk delete: a best-effort automatic backup first (non-blocking — a backup failure
 * doesn't stop the operation, it's just noted in the result), then each id is attempted
 * independently so one blocked supplier never stops the rest from being deleted. */
router.post('/bulk-delete', requireRole('admin'), asyncHandler(async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) throw new ApiError(400, 'قائمة المعرّفات مطلوبة');

  let backupResult;
  try { backupResult = await backup.runAutoBackup(); } catch (err) { backupResult = { ok: false, error: err.message }; }

  const results = [];
  for (const id of ids) {
    const { rows: existing } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1', [id]);
    if (!existing[0]) { results.push({ id, deleted: false, reason: 'غير موجود' }); continue; }
    const check = await checkSupplierDeletable(pool, id);
    if (!check.deletable) {
      results.push({ id, name: existing[0].name, deleted: false, reason: `${check.movementCount} حركة محاسبية مسجّلة عليه` });
      continue;
    }
    await withTransaction(async (client) => {
      await client.query('DELETE FROM subledger_entities WHERE id = $1', [id]);
      await recovery.logSecurityEvent(client, { eventType: 'supplier_deleted', userId: req.user.id, email: req.user.username, detail: `حذف المورّد "${existing[0].name}" (${existing[0].code}) نهائياً (حذف جماعي)` });
    });
    results.push({ id, name: existing[0].name, deleted: true });
  }
  res.json({ backup: backupResult, results });
}));

// ---------- Contacts/attachments are the only pieces not wholesale-replaced via PUT /:id ----------
router.post('/:id/attachments', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { attachmentType, fileName, fileDataBase64, expiryDate } = req.body;
  if (!fileName || !fileDataBase64) throw new ApiError(400, 'اسم الملف ومحتواه مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO supplier_attachments (supplier_entity_id, attachment_type, file_name, file_data, expiry_date, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, attachment_type, file_name, expiry_date, uploaded_at`,
    [id, ['commercial_registration', 'vat_certificate', 'contract', 'other'].includes(attachmentType) ? attachmentType : 'other', fileName, fileDataBase64, expiryDate || null, req.user.id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'supplier_attachment_added', userId: req.user.id, email: req.user.username, detail: `إضافة مرفق "${fileName}" لمورّد` });
  res.status(201).json(rows[0]);
}));

router.delete('/:id/attachments/:attachmentId', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id, attachmentId } = req.params;
  await pool.query('DELETE FROM supplier_attachments WHERE id = $1 AND supplier_entity_id = $2', [attachmentId, id]);
  await recovery.logSecurityEvent(pool, { eventType: 'supplier_attachment_removed', userId: req.user.id, email: req.user.username, detail: 'حذف مرفق مورّد' });
  res.status(204).end();
}));

router.get('/attachments/expiring', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const withinDays = Math.max(0, Number(req.query.withinDays) || 60);
  const { rows } = await pool.query(
    `SELECT sa.id, sa.attachment_type, sa.file_name, sa.expiry_date, se.name AS supplier_name, se.code AS supplier_code
     FROM supplier_attachments sa JOIN subledger_entities se ON se.id = sa.supplier_entity_id
     WHERE sa.expiry_date IS NOT NULL AND date(sa.expiry_date) <= date('now', '+' || $1 || ' days')
     ORDER BY sa.expiry_date`,
    [withinDays]
  );
  res.json(rows);
}));

/** "سند صرف/سداد المورد" — posts a payment journal entry directly (debit the supplier's own
 * AP balance, credit cash/bank). Every payment becomes a real journal_lines row against this
 * entity, so it both shows up in the supplier's own balance/statement AND counts as a
 * "movement" that blocks future hard deletion — exactly as it should.
 *
 * `allocations` (optional) is the invoice-level open-item matching the purchasing cycle
 * (routes/purchaseInvoices.js) needs — which $ of this one payment settles which specific
 * invoice(s), recorded in supplier_payment_allocations. No invoice-level allocation existed
 * anywhere in this app before this; omitting `allocations` keeps every existing caller's
 * exact old behavior (a plain balance-level payment, zero allocation rows) unchanged. */
router.post('/:id/payments', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { amount, paymentAccountCode, entryDate, description, allocations, cashierId } = req.body;
  const amt = Number(amount);
  if (!amt || amt <= 0) throw new ApiError(400, 'مبلغ السداد مطلوب ويجب أن يكون أكبر من صفر');
  // '1010' (البنك) أو '1000' (النقدية). النقدية لها سجل فرعي مستقل لكل صندوق/كاشير (انظر
  // disbursements.js)، فسداد نقدي يتطلب تحديد الصندوق الذي خرج منه المبلغ (cashierId) — وهذا
  // بالضبط ما تحتاجه "المشتريات النقدية السريعة من السوق" (طلب D) لتسوية فاتورة المورّد فوراً
  // من نفس صندوق الكاشير الذي دفع، دون انتظار سداد بنكي لاحق.
  if (!['1010', '1000'].includes(paymentAccountCode)) throw new ApiError(400, 'سداد الموردين متاح عبر حساب البنك (1010) أو النقدية (1000) فقط');
  if (paymentAccountCode === '1000' && !cashierId) throw new ApiError(400, 'يرجى تحديد الصندوق/الكاشير الذي خرج منه السداد النقدي');
  if (!entryDate) throw new ApiError(400, 'تاريخ السداد مطلوب');
  if (Array.isArray(allocations) && allocations.length > 0) {
    const allocTotal = allocations.reduce((s, a) => s + (Number(a.amount) || 0), 0);
    if (Math.abs(allocTotal - amt) > 0.01) throw new ApiError(400, 'مجموع التخصيص على الفواتير يجب أن يساوي مبلغ السداد بالضبط');
  }

  const result = await withTransaction(async (client) => {
    const apAccount = await getSupplierControlAccount(client);
    const { rows: supplierRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, apAccount.id]);
    if (!supplierRows[0]) throw new ApiError(404, 'المورّد غير موجود');
    const { rows: payAccountRows } = await client.query('SELECT * FROM accounts WHERE code = $1', [paymentAccountCode]);
    const payAccount = payAccountRows[0];
    const entry = await postJournalEntry(client, {
      entryDate,
      description: description || `سداد إلى المورّد ${supplierRows[0].name}`,
      sourceType: 'supplier_payment',
      sourceId: id,
      createdBy: req.user.id,
      lines: [
        { accountId: apAccount.id, debit: amt, credit: 0, entityId: id },
        { accountId: payAccount.id, debit: 0, credit: amt, entityId: paymentAccountCode === '1000' ? cashierId : null },
      ],
    });
    if (Array.isArray(allocations)) {
      for (const a of allocations) {
        if (!a.invoiceId || !(Number(a.amount) > 0)) continue;
        const { rows: invRows } = await client.query('SELECT id FROM purchase_invoices WHERE id = $1 AND supplier_entity_id = $2', [a.invoiceId, id]);
        if (!invRows[0]) throw new ApiError(400, 'إحدى الفواتير المخصَّصة لا تخص هذا المورّد');
        await client.query('INSERT INTO supplier_payment_allocations (journal_entry_id, invoice_id, allocated_amount) VALUES ($1,$2,$3)', [entry.id, a.invoiceId, a.amount]);
      }
    }
    await recovery.logSecurityEvent(client, { eventType: 'supplier_payment_recorded', userId: req.user.id, email: req.user.username, detail: `سداد ${amt} إلى المورّد "${supplierRows[0].name}" (قيد #${entry.id})` });
    return entry;
  });
  res.status(201).json(result);
}));

/** الفواتير المفتوحة (غير مُسدَّدة بالكامل) لهذا المورّد — for the payment voucher's own
 * invoice picker. */
router.get('/:id/open-invoices', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT pi.id, pi.number, pi.invoice_date, pi.total,
       COALESCE((SELECT SUM(total) FROM purchase_returns WHERE source_invoice_id = pi.id AND status = 'posted'), 0) AS returned_total,
       COALESCE((SELECT SUM(allocated_amount) FROM supplier_payment_allocations WHERE invoice_id = pi.id), 0) AS allocated_total
     FROM purchase_invoices pi WHERE pi.supplier_entity_id = $1 AND pi.status = 'posted' ORDER BY pi.invoice_date`,
    [id]
  );
  res.json(rows.map((r) => ({
    id: r.id, number: r.number, invoiceDate: r.invoice_date, total: Number(r.total),
    remaining: Number(r.total) - Number(r.returned_total) - Number(r.allocated_total),
  })).filter((r) => r.remaining > 0.01));
}));

module.exports = router;
