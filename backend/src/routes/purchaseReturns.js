// فاتورة مردود المشتريات — posts a reversing-shaped entry (debit the supplier/cash, credit
// inventory/expense/input-VAT) and issues stock back out via the existing issueStock(). A
// return with no source invoice ("بدون مرجع بصلاحية خاصة") is restricted to admin — the
// closest this app's role model gets to the special permission the user asked for (no
// granular per-user permissions exist here — see the same caveat on every prior module this
// session).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { postJournalEntry } = require('../services/accounting');
const { getAccountByCode, issueStock, receiveStock } = require('../services/inventory');
const { deductFromBatch } = require('../services/units');
const { nextDocNumber, computeLine } = require('../services/docNumbering');
const { round2 } = require('../services/money');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/purchasingAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

async function fetchReturnLines(client, returnId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit, i.is_stock_tracked, b.batch_no FROM purchase_return_lines l
     JOIN items i ON i.id = l.item_id LEFT JOIN item_batches b ON b.id = l.batch_id WHERE l.return_id = $1 ORDER BY i.name`,
    [returnId]
  );
  return rows.map((r) => ({ ...r, qty: Number(r.qty), unit_cost: Number(r.unit_cost), line_subtotal: Number(r.line_subtotal), line_tax: Number(r.line_tax), line_total: Number(r.line_total) }));
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, supplierId, from, to } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND pr.status = $${params.length}`; }
  if (supplierId) { params.push(supplierId); where += ` AND pr.supplier_entity_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND pr.return_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND pr.return_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT pr.*, se.name AS supplier_name, se.code AS supplier_code, pi.number AS source_invoice_number
     FROM purchase_returns pr JOIN subledger_entities se ON se.id = pr.supplier_entity_id
     LEFT JOIN purchase_invoices pi ON pi.id = pr.source_invoice_id
     WHERE ${where} ORDER BY pr.return_date DESC, pr.created_at DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), tax_total: Number(r.tax_total), total: Number(r.total) })));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT pr.*, se.name AS supplier_name, se.code AS supplier_code, pi.number AS source_invoice_number
     FROM purchase_returns pr JOIN subledger_entities se ON se.id = pr.supplier_entity_id
     LEFT JOIN purchase_invoices pi ON pi.id = pr.source_invoice_id WHERE pr.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'مردود المشتريات غير موجود');
  const lines = await fetchReturnLines(pool, id);
  const attachments = await getAttachments(pool, 'purchase_return', id);
  res.json({ ...rows[0], subtotal: Number(rows[0].subtotal), tax_total: Number(rows[0].tax_total), total: Number(rows[0].total), lines, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { sourceInvoiceId, supplierEntityId, returnDate, warehouseId, reason, settlement, refundAccountCode, note, lines } = req.body;
  if (!returnDate) throw new ApiError(400, 'تاريخ المردود مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  if (!sourceInvoiceId && req.user.role !== 'admin') throw new ApiError(403, 'مردود بدون فاتورة مرجعية متاح للمدير فقط');

  const result = await withTransaction(async (client) => {
    let effectiveSupplierId = supplierEntityId;
    let effectiveWarehouseId = warehouseId;
    let sourceLinesById = new Map();
    if (sourceInvoiceId) {
      const { rows: invRows } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [sourceInvoiceId]);
      if (!invRows[0]) throw new ApiError(404, 'فاتورة المشتريات المرجعية غير موجودة');
      if (invRows[0].status !== 'posted') throw new ApiError(409, 'الفاتورة المرجعية غير مُرحَّلة');
      effectiveSupplierId = invRows[0].supplier_entity_id;
      effectiveWarehouseId = invRows[0].warehouse_id;
      const { rows: invLines } = await client.query('SELECT * FROM purchase_invoice_lines WHERE invoice_id = $1', [sourceInvoiceId]);
      invLines.forEach((l) => sourceLinesById.set(l.id, l));
    }
    if (!effectiveSupplierId) throw new ApiError(400, 'المورّد مطلوب');

    let subtotal = 0, taxTotal = 0;
    const preparedLines = [];
    for (const l of lines) {
      if (!l.itemId || !(Number(l.qty) > 0)) continue;
      let unitCost = l.unitCost || 0, taxStatus = l.taxStatus || 'subject';
      let sourceLine = null;
      if (l.sourceInvoiceLineId && sourceLinesById.has(l.sourceInvoiceLineId)) {
        sourceLine = sourceLinesById.get(l.sourceInvoiceLineId);
        const alreadyReturned = Number(sourceLine.returned_qty);
        if (Number(l.qty) > Number(sourceLine.qty) - alreadyReturned + 0.0001) throw new ApiError(400, 'الكمية المرتجعة تتجاوز المتبقي القابل للإرجاع من هذا السطر');
        unitCost = Number(sourceLine.unit_cost);
        taxStatus = sourceLine.tax_status;
      }
      taxStatus = ['subject', 'zero_rated', 'exempt'].includes(taxStatus) ? taxStatus : 'subject';
      const { lineSubtotal, lineTax, lineTotal } = computeLine({ qty: l.qty, unitPrice: unitCost, discountPercent: 0, taxStatus });
      subtotal += lineSubtotal; taxTotal += lineTax;
      preparedLines.push({ itemId: l.itemId, qty: l.qty, unitCost, taxStatus, lineSubtotal, lineTax, lineTotal, sourceInvoiceLineId: l.sourceInvoiceLineId || null, batchId: l.batchId || null });
    }
    if (preparedLines.length === 0) throw new ApiError(400, 'لا توجد أسطر صالحة');
    subtotal = round2(subtotal); taxTotal = round2(taxTotal);

    const { rows } = await client.query(
      `INSERT INTO purchase_returns (supplier_entity_id, return_date, warehouse_id, source_invoice_id, reason, settlement, refund_account_code, subtotal, tax_total, total, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [effectiveSupplierId, returnDate, effectiveWarehouseId || null, sourceInvoiceId || null, reason || null, settlement === 'cash_refund' ? 'cash_refund' : 'credit_to_balance', refundAccountCode || null, subtotal, taxTotal, round2(subtotal + taxTotal), note || null, req.user.id]
    );
    const ret = rows[0];
    for (const l of preparedLines) {
      await client.query(
        `INSERT INTO purchase_return_lines (return_id, item_id, qty, unit_cost, tax_status, line_subtotal, line_tax, line_total, source_invoice_line_id, batch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [ret.id, l.itemId, l.qty, l.unitCost, l.taxStatus, l.lineSubtotal, l.lineTax, l.lineTotal, l.sourceInvoiceLineId, l.batchId]
      );
    }
    await recovery.logSecurityEvent(client, { eventType: 'purchase_return_created', userId: req.user.id, email: req.user.username, detail: `إنشاء مردود مشتريات (مسودة)` });
    return ret;
  });
  res.status(201).json(result);
}));

router.delete('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM purchase_returns WHERE id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, 'مردود المشتريات غير موجود');
    if (rows[0].status !== 'draft') throw new ApiError(409, 'لا يمكن حذف مردود بعد ترحيله');
    await client.query('DELETE FROM purchase_returns WHERE id = $1', [id]);
  });
  res.status(204).end();
}));

router.post('/:id/post', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows: retRows } = await client.query('SELECT * FROM purchase_returns WHERE id = $1', [id]);
    if (!retRows[0]) throw new ApiError(404, 'مردود المشتريات غير موجود');
    const ret = { ...retRows[0], subtotal: Number(retRows[0].subtotal), tax_total: Number(retRows[0].tax_total), total: Number(retRows[0].total) };
    if (ret.status !== 'draft') throw new ApiError(409, 'المردود ليس في حالة مسودة');
    const lines = await fetchReturnLines(client, id);
    if (!ret.warehouse_id && lines.some((l) => l.is_stock_tracked)) throw new ApiError(400, 'المستودع مطلوب لإخراج الأصناف المخزنية');

    const apAccount = await getAccountByCode(client, '2000');
    const invAccount = await getAccountByCode(client, '1200');
    const expenseAccount = await getAccountByCode(client, '5100');
    const inputVatAccount = await getAccountByCode(client, '1300');
    // Same '1010' (بنك)-only restriction as supplier payments (routes/suppliers.js) and for
    // the same reason: '1000' (النقدية) requires a specific cashbox entityId this generic
    // refund path has no natural value for.
    const debitAccount = ret.settlement === 'cash_refund' ? await getAccountByCode(client, '1010') : apAccount;

    let invCredit = 0, expCredit = 0;
    for (const l of lines) {
      if (l.is_stock_tracked) {
        invCredit = round2(invCredit + l.line_subtotal);
        // إرجاع من دفعة بعينها (تالفة/منتهية الصلاحية) إن حُدِّدت — نفس آلية الصرف من دفعة
        // محددة المستخدمة أصلاً في مستندات الهالك (routes/waste.js)، بدل الإرجاع من الرصيد
        // العام للصنف فقط كما كان الحال قبل هذه الإضافة.
        if (l.batch_id) {
          await deductFromBatch(client, { batchId: l.batch_id, qty: l.qty, moveDate: ret.return_date, note: `مردود مشتريات ${ret.number || ''}`, refType: 'purchase_return', refId: ret.id, createdBy: req.user.id, allowExpired: true });
        } else {
          await issueStock(client, { itemId: l.item_id, warehouseId: ret.warehouse_id, qty: l.qty, moveDate: ret.return_date, refType: 'purchase_return', refId: ret.id, createdBy: req.user.id });
        }
      } else {
        expCredit = round2(expCredit + l.line_subtotal);
      }
      if (l.source_invoice_line_id) await client.query('UPDATE purchase_invoice_lines SET returned_qty = returned_qty + $1 WHERE id = $2', [l.qty, l.source_invoice_line_id]);
    }
    const reconcileDiff = round2(ret.subtotal - (invCredit + expCredit));
    if (reconcileDiff !== 0) { if (invCredit > 0) invCredit = round2(invCredit + reconcileDiff); else expCredit = round2(expCredit + reconcileDiff); }

    const journalLines = [{ accountId: debitAccount.id, debit: ret.total, credit: 0, entityId: debitAccount.id === apAccount.id ? ret.supplier_entity_id : undefined }];
    if (invCredit > 0) journalLines.push({ accountId: invAccount.id, debit: 0, credit: invCredit, entityId: ret.warehouse_id });
    if (expCredit > 0) journalLines.push({ accountId: expenseAccount.id, debit: 0, credit: expCredit });
    if (ret.tax_total > 0) journalLines.push({ accountId: inputVatAccount.id, debit: 0, credit: ret.tax_total });

    const number = await nextDocNumber(client, { name: 'purchase_return', date: ret.return_date, prefix: 'PRET' });
    const entry = await postJournalEntry(client, {
      entryDate: ret.return_date, description: `مردود مشتريات ${number}`, reference: number,
      sourceType: 'purchase_return', sourceId: ret.id, createdBy: req.user.id, lines: journalLines,
    });
    await client.query(`UPDATE purchase_returns SET status = 'posted', number = $1, journal_entry_id = $2, posted_by = $3, posted_at = now() WHERE id = $4`, [number, entry.id, req.user.id, id]);
    await recovery.logSecurityEvent(client, { eventType: 'purchase_return_posted', userId: req.user.id, email: req.user.username, detail: `ترحيل مردود مشتريات "${number}" (${ret.total})` });
    return { id, number, journalEntryId: entry.id };
  });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cancelDate } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: retRows } = await client.query('SELECT * FROM purchase_returns WHERE id = $1', [id]);
    if (!retRows[0]) throw new ApiError(404, 'مردود المشتريات غير موجود');
    const ret = retRows[0];
    if (ret.status !== 'posted') throw new ApiError(409, 'لا يمكن إلغاء مردود غير مُرحَّل');
    const { rows: origLines } = await client.query('SELECT * FROM journal_lines WHERE entry_id = $1', [ret.journal_entry_id]);
    const entryDate = cancelDate || ret.return_date;
    const reversedLines = origLines.map((l) => ({ accountId: l.account_id, debit: Number(l.credit), credit: Number(l.debit), entityId: l.entity_id || undefined }));
    const reversal = await postJournalEntry(client, {
      entryDate, description: `إلغاء مردود مشتريات ${ret.number}`, reference: ret.number,
      sourceType: 'purchase_return_cancel', sourceId: ret.id, createdBy: req.user.id, lines: reversedLines,
    });
    const lines = await fetchReturnLines(client, id);
    for (const l of lines) {
      if (l.is_stock_tracked) {
        await receiveStock(client, { itemId: l.item_id, warehouseId: ret.warehouse_id, qty: l.qty, unitCost: l.unit_cost, moveDate: entryDate, refType: 'purchase_return_cancel', refId: ret.id, createdBy: req.user.id });
        // عكس خصم الدفعة المحدَّدة بالضبط (إن وُجدت) — إعادة الكمية إلى رصيدها المتبقي وإلغاء
        // علامة "منتهية" إن كانت الدفعة استُنفِدت تماماً بهذا المردود.
        if (l.batch_id) await client.query(`UPDATE item_batches SET remaining_qty = remaining_qty + $1, status = 'in_stock' WHERE id = $2`, [l.qty, l.batch_id]);
      }
      if (l.source_invoice_line_id) await client.query('UPDATE purchase_invoice_lines SET returned_qty = returned_qty - $1 WHERE id = $2', [l.qty, l.source_invoice_line_id]);
    }
    await client.query(`UPDATE purchase_returns SET status = 'cancelled', cancellation_entry_id = $1 WHERE id = $2`, [reversal.id, id]);
    await recovery.logSecurityEvent(client, { eventType: 'purchase_return_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء مردود مشتريات "${ret.number}"` });
    return { id, cancellationEntryId: reversal.id };
  });
  res.json(result);
}));

mountAttachmentRoutes(router, '', 'purchase_return', staff);

module.exports = router;
