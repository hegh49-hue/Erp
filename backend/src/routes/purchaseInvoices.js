// فاتورة المشتريات — the first document in this cycle that posts anything. Draft invoices
// can be edited/deleted freely; POST /:id/post is the one moment that: assigns the gapless
// sequential number, calls receiveStock() per stock-tracked line (exactly like the existing
// manual-receipt endpoint — same moving-average costing, zero new inventory logic), and posts
// one journal entry debiting inventory/expense + input VAT (account 1300 — already seeded,
// never consumed by any code before this) and crediting the supplier (2000). Cancelling a
// posted invoice reverses with a mirror journal entry and a compensating stock issue — it
// never deletes the original entry (see services/accounting.js's postJournalEntry, which
// itself enforces fiscal-period locks for every posting here automatically).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { postJournalEntry } = require('../services/accounting');
const { getAccountByCode, receiveStock, issueStock } = require('../services/inventory');
const { toStockQtyForLine, receiveBatch, deductFromBatch } = require('../services/units');
const { nextDocNumber, computeLine, applyDocumentDiscount, dueDateFromTerms } = require('../services/docNumbering');
const { round2 } = require('../services/money');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/purchasingAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

async function fetchInvoiceLines(client, invoiceId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit, i.is_stock_tracked, i.uses_batches, i.purchase_loss_percent FROM purchase_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.invoice_id = $1 ORDER BY i.name`,
    [invoiceId]
  );
  return rows.map((r) => ({
    ...r, qty: Number(r.qty), unit_cost: Number(r.unit_cost), discount_percent: Number(r.discount_percent),
    line_subtotal: Number(r.line_subtotal), line_tax: Number(r.line_tax), line_total: Number(r.line_total), returned_qty: Number(r.returned_qty),
  }));
}

/** `l.qty`/`l.unitCost` are in whatever unit the line was entered in (`l.unitId` — e.g. a
 * purchase carton); money totals (computeLine) stay computed from that entered qty/cost
 * exactly as before (unit-agnostic). The STORED `qty` column, like on every other document
 * line table since migration 035, is converted to the item's stock-unit quantity right here
 * at entry time — so posting-time receiveStock()/returns/cancellation code downstream needs
 * zero changes, it just keeps reading `qty` as it always has. */
async function replaceInvoiceLines(client, invoiceId, lines) {
  await client.query('DELETE FROM purchase_invoice_lines WHERE invoice_id = $1', [invoiceId]);
  let subtotal = 0, taxTotal = 0;
  for (const l of lines) {
    if (!l.itemId || !(Number(l.qty) > 0)) continue;
    const taxStatus = ['subject', 'zero_rated', 'exempt'].includes(l.taxStatus) ? l.taxStatus : 'subject';
    const { lineSubtotal, lineTax, lineTotal } = computeLine({ qty: l.qty, unitPrice: l.unitCost || 0, discountPercent: l.discountPercent || 0, taxStatus });
    subtotal += lineSubtotal; taxTotal += lineTax;
    const stockQty = await toStockQtyForLine(client, l.itemId, l.qty, l.unitId);
    await client.query(
      `INSERT INTO purchase_invoice_lines (invoice_id, item_id, qty, unit_cost, discount_percent, tax_status, line_subtotal, line_tax, line_total, source_order_line_id, unit_id, entered_qty, batch_no, lot_number, expiry_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [invoiceId, l.itemId, stockQty, l.unitCost || 0, l.discountPercent || 0, taxStatus, lineSubtotal, lineTax, lineTotal, l.sourceOrderLineId || null, l.unitId || null, l.qty,
        l.batchNo || null, l.lotNumber || null, l.expiryDate || null]
    );
  }
  return { subtotal: round2(subtotal), taxTotal: round2(taxTotal) };
}

async function recomputeInvoiceTotals(client, invoiceId) {
  const { rows: invRows } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [invoiceId]);
  const { rows: lineAgg } = await client.query('SELECT COALESCE(SUM(line_subtotal),0) AS s, COALESCE(SUM(line_tax),0) AS t FROM purchase_invoice_lines WHERE invoice_id = $1', [invoiceId]);
  const { subtotal, taxTotal, total } = applyDocumentDiscount({ subtotal: Number(lineAgg[0].s), taxTotal: Number(lineAgg[0].t), discountPercent: invRows[0].discount_percent });
  await client.query('UPDATE purchase_invoices SET subtotal = $1, tax_total = $2, total = $3, updated_at = now() WHERE id = $4', [subtotal, taxTotal, total, invoiceId]);
  return { subtotal, tax_total: taxTotal, total };
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, supplierId, from, to, query } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND pi.status = $${params.length}`; }
  if (supplierId) { params.push(supplierId); where += ` AND pi.supplier_entity_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND pi.invoice_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND pi.invoice_date <= $${params.length}`; }
  if (query) { params.push(`%${query}%`); where += ` AND (pi.number ILIKE $${params.length} OR se.name ILIKE $${params.length} OR pi.supplier_invoice_number ILIKE $${params.length})`; }
  const { rows } = await pool.query(
    `SELECT pi.*, se.name AS supplier_name, se.code AS supplier_code
     FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id
     WHERE ${where} ORDER BY pi.invoice_date DESC, pi.created_at DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), tax_total: Number(r.tax_total), total: Number(r.total) })));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT pi.*, se.name AS supplier_name, se.code AS supplier_code FROM purchase_invoices pi JOIN subledger_entities se ON se.id = pi.supplier_entity_id WHERE pi.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'فاتورة المشتريات غير موجودة');
  const lines = await fetchInvoiceLines(pool, id);
  const attachments = await getAttachments(pool, 'purchase_invoice', id);
  const { rows: allocRows } = await pool.query(
    `SELECT a.allocated_amount, a.created_at, je.description FROM supplier_payment_allocations a JOIN journal_entries je ON je.id = a.journal_entry_id WHERE a.invoice_id = $1 ORDER BY a.created_at`,
    [id]
  );
  const totalAllocated = allocRows.reduce((s, a) => s + Number(a.allocated_amount), 0);
  const returnedTotal = (await pool.query('SELECT COALESCE(SUM(total),0) AS t FROM purchase_returns WHERE source_invoice_id = $1 AND status = \'posted\'', [id])).rows[0].t;
  res.json({
    ...rows[0], subtotal: Number(rows[0].subtotal), tax_total: Number(rows[0].tax_total), total: Number(rows[0].total),
    lines, attachments, allocations: allocRows.map((a) => ({ ...a, allocated_amount: Number(a.allocated_amount) })),
    remaining: round2(Number(rows[0].total) - Number(returnedTotal) - totalAllocated),
  });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { supplierEntityId, invoiceDate, supplierInvoiceNumber, supplierInvoiceDate, warehouseId, discountPercent, note, lines, sourceOrderId, isCashMarketPurchase } = req.body;
  if (!supplierEntityId) throw new ApiError(400, 'المورّد مطلوب');
  if (!invoiceDate) throw new ApiError(400, 'تاريخ الفاتورة مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  const result = await withTransaction(async (client) => {
    const { rows: supRows } = await client.query('SELECT extra FROM subledger_entities WHERE id = $1', [supplierEntityId]);
    if (!supRows[0]) throw new ApiError(404, 'المورّد غير موجود');
    const dueDate = dueDateFromTerms(invoiceDate, supRows[0].extra?.paymentTerms || 'cash');
    const { rows } = await client.query(
      `INSERT INTO purchase_invoices (supplier_entity_id, invoice_date, due_date, supplier_invoice_number, supplier_invoice_date, warehouse_id, discount_percent, note, source_order_id, created_by, is_cash_market_purchase)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [supplierEntityId, invoiceDate, dueDate, supplierInvoiceNumber || null, supplierInvoiceDate || null, warehouseId || null, discountPercent || 0, note || null, sourceOrderId || null, req.user.id, !!isCashMarketPurchase]
    );
    const invoice = rows[0];
    await replaceInvoiceLines(client, invoice.id, lines);
    const totals = await recomputeInvoiceTotals(client, invoice.id);
    await recovery.logSecurityEvent(client, { eventType: 'purchase_invoice_created', userId: req.user.id, email: req.user.username, detail: `إنشاء فاتورة مشتريات (مسودة) لمورّد` });
    return { ...invoice, ...totals };
  });
  res.status(201).json(result);
}));

router.post('/from-order/:orderId', staff, asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { invoiceDate, supplierInvoiceNumber, supplierInvoiceDate, lineQuantities } = req.body; // lineQuantities: { [orderLineId]: qty } — defaults to full remaining
  const result = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query('SELECT * FROM purchase_orders WHERE id = $1', [orderId]);
    if (!orderRows[0]) throw new ApiError(404, 'أمر الشراء غير موجود');
    const order = orderRows[0];
    if (!['approved', 'partially_invoiced'].includes(order.status)) throw new ApiError(409, 'يجب اعتماد أمر الشراء أولاً، أو أنه مُكتمل الفوترة');
    const { rows: orderLines } = await client.query('SELECT * FROM purchase_order_lines WHERE order_id = $1', [orderId]);
    const linesToInvoice = [];
    for (const ol of orderLines) {
      const remaining = Number(ol.qty) - Number(ol.invoiced_qty);
      if (remaining <= 0) continue;
      const requestedQty = lineQuantities && lineQuantities[ol.id] != null ? Number(lineQuantities[ol.id]) : remaining;
      if (requestedQty <= 0) continue;
      if (requestedQty > remaining + 0.0001) throw new ApiError(400, `الكمية المطلوبة فوترتها لصنف تتجاوز المتبقي في أمر الشراء`);
      linesToInvoice.push({ itemId: ol.item_id, qty: requestedQty, unitCost: Number(ol.unit_price), discountPercent: Number(ol.discount_percent), taxStatus: ol.tax_status, sourceOrderLineId: ol.id });
    }
    if (linesToInvoice.length === 0) throw new ApiError(400, 'لا توجد كميات متبقية للفوترة في هذا الأمر');
    const effectiveInvoiceDate = invoiceDate || order.order_date;
    const dueDate = dueDateFromTerms(effectiveInvoiceDate, order.payment_terms || 'cash');
    const { rows } = await client.query(
      `INSERT INTO purchase_invoices (supplier_entity_id, invoice_date, due_date, supplier_invoice_number, supplier_invoice_date, warehouse_id, source_order_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [order.supplier_entity_id, effectiveInvoiceDate, dueDate, supplierInvoiceNumber || null, supplierInvoiceDate || null, order.warehouse_id, orderId, req.user.id]
    );
    const invoice = rows[0];
    await replaceInvoiceLines(client, invoice.id, linesToInvoice);
    const totals = await recomputeInvoiceTotals(client, invoice.id);
    await recovery.logSecurityEvent(client, { eventType: 'purchase_invoice_created_from_order', userId: req.user.id, email: req.user.username, detail: `إنشاء فاتورة مشتريات (مسودة) من أمر شراء "${order.number}"` });
    return { ...invoice, ...totals };
  });
  res.status(201).json(result);
}));

router.put('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { supplierInvoiceNumber, supplierInvoiceDate, invoiceDate, warehouseId, discountPercent, note, lines } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: existing } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [id]);
    if (!existing[0]) throw new ApiError(404, 'فاتورة المشتريات غير موجودة');
    if (existing[0].status !== 'draft') throw new ApiError(409, 'لا يمكن تعديل فاتورة بعد ترحيلها — استخدم مردود المشتريات');
    const effectiveInvoiceDate = invoiceDate || existing[0].invoice_date;
    let dueDate = existing[0].due_date;
    if (invoiceDate && invoiceDate !== existing[0].invoice_date) {
      const { rows: supRows } = await client.query('SELECT extra FROM subledger_entities WHERE id = $1', [existing[0].supplier_entity_id]);
      dueDate = dueDateFromTerms(effectiveInvoiceDate, supRows[0]?.extra?.paymentTerms || 'cash');
    }
    await client.query(
      `UPDATE purchase_invoices SET supplier_invoice_number = $1, supplier_invoice_date = $2, invoice_date = $3, due_date = $4, warehouse_id = $5, discount_percent = $6, note = $7, updated_at = now() WHERE id = $8`,
      [supplierInvoiceNumber ?? existing[0].supplier_invoice_number, supplierInvoiceDate ?? existing[0].supplier_invoice_date, effectiveInvoiceDate, dueDate, warehouseId ?? existing[0].warehouse_id, discountPercent ?? existing[0].discount_percent, note ?? existing[0].note, id]
    );
    if (Array.isArray(lines)) await replaceInvoiceLines(client, id, lines);
    const totals = await recomputeInvoiceTotals(client, id);
    return { id, ...totals };
  });
  res.json(result);
}));

router.delete('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, 'فاتورة المشتريات غير موجودة');
    if (rows[0].status !== 'draft') throw new ApiError(409, 'لا يمكن حذف فاتورة بعد ترحيلها');
    await client.query('DELETE FROM purchase_invoices WHERE id = $1', [id]);
  });
  res.status(204).end();
}));

/** The one posting moment: assigns the gapless number, receives stock per stock-tracked line
 * (moving-average cost via the existing receiveStock()), updates the source order's
 * invoiced_qty/status if linked, and posts the balanced journal entry. */
router.post('/:id/post', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows: invRows } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [id]);
    if (!invRows[0]) throw new ApiError(404, 'فاتورة المشتريات غير موجودة');
    const invoice = { ...invRows[0], subtotal: Number(invRows[0].subtotal), tax_total: Number(invRows[0].tax_total), total: Number(invRows[0].total), discount_percent: Number(invRows[0].discount_percent) };
    if (invoice.status !== 'draft') throw new ApiError(409, 'الفاتورة ليست في حالة مسودة');
    const lines = await fetchInvoiceLines(client, id);
    if (lines.length === 0) throw new ApiError(400, 'لا يمكن ترحيل فاتورة بلا أصناف');
    if (!invoice.warehouse_id && lines.some((l) => l.is_stock_tracked)) throw new ApiError(400, 'المستودع مطلوب لاستلام الأصناف المخزنية');

    const apAccount = await getAccountByCode(client, '2000');
    const invAccount = await getAccountByCode(client, '1200');
    const expenseAccount = await getAccountByCode(client, '5100');
    const inputVatAccount = await getAccountByCode(client, '1300');

    const discountFactor = 1 - (Number(invoice.discount_percent) || 0) / 100;
    // Each line's own costing (for receiveStock's moving average) is rounded individually —
    // fine, moving-average cost is inherently an approximation. The JOURNAL split below is
    // computed separately from each bucket's raw (unrounded) sum and then forced to reconcile
    // exactly against invoice.subtotal (the authoritative, already-rounded figure), so
    // postJournalEntry's strict debit=credit check (EPSILON 0.005) can never fail here no
    // matter how many lines or how the per-line rounding falls.
    let invSubtotalRaw = 0, expSubtotalRaw = 0;
    for (const l of lines) {
      const discountedLineSubtotal = round2(l.line_subtotal * discountFactor);
      if (l.is_stock_tracked) {
        invSubtotalRaw += l.line_subtotal;
        const unitCost = discountedLineSubtotal / l.qty;
        // نسبة الفاقد التقديري عند الشراء (فرز/ذبول — طلب D، produce/grocery): الكمية
        // الداخلة فعلياً للمخزون أقل من المفوترة، لكن المبلغ المدفوع (الإجمالي) ثابت كما هو
        // — فتكلفة الوحدة الفعلية ترتفع تلقائياً بالضبط بنفس النسبة. الفاتورة/الذمم الدائنة
        // والقيد المحاسبي كلها تبقى على الكمية والسعر المفوتَرين دون أي تغيير؛ فقط كمية
        // وتكلفة وحدة الاستلام الفعليتين في receiveStock/receiveBatch تتأثران.
        const lossPct = Number(l.purchase_loss_percent) || 0;
        let receivedQty = lossPct > 0 ? l.qty * (1 - lossPct / 100) : l.qty;
        let receivedUnitCost = lossPct > 0 ? (l.qty * unitCost) / receivedQty : unitCost;
        // استلام فعلي مختلف عن المفوتَر محسوب خارجياً (طلب J، استلام وايت الوقود عبر قراءتي
        // الخزان قبل/بعد التفريغ) — الفاتورة/الذمم الدائنة تبقى كما هي، فقط كمية وتكلفة وحدة
        // الاستلام الفعليتين تُستبدَلان؛ نفس مبدأ نسبة الفاقد أعلاه، فقط بقيمة مُدخَلة لا نسبة
        // ثابتة بالصنف. routes/fuelStation.js's recordTankerReceipt يضبط هذين العمودين.
        if (l.received_qty_override != null) {
          receivedQty = Number(l.received_qty_override);
          receivedUnitCost = Number(l.received_unit_cost_override);
        }
        // A line that named a roll/batch number (fabric rolls, paint drums, ...) receives
        // into a brand-new item_batches row instead of a plain aggregate receipt — same
        // services/units.js helper the standalone admin batch tool uses, so a roll bought on
        // a real supplier invoice gets exactly the same roll-level remaining-length tracking,
        // just folded into THIS invoice's own consolidated journal entry below instead of
        // receiveBatch's normal (unused here) separate one.
        if (l.uses_batches && l.batch_no) {
          const batch = await receiveBatch(client, {
            itemId: l.item_id, warehouseId: invoice.warehouse_id, batchNo: l.batch_no, lotNumber: l.lot_number,
            expiryDate: l.expiry_date, originalQty: receivedQty, unitId: l.unit_id, unitCost: receivedUnitCost, moveDate: invoice.invoice_date,
            note: `استلام دفعة/رول من فاتورة مشتريات ${invoice.number || ''}`, createdBy: req.user.id,
          });
          await client.query('UPDATE purchase_invoice_lines SET created_batch_id = $1 WHERE id = $2', [batch.id, l.id]);
        } else {
          await receiveStock(client, {
            itemId: l.item_id, warehouseId: invoice.warehouse_id, qty: receivedQty, unitCost: receivedUnitCost,
            moveDate: invoice.invoice_date, refType: 'purchase_invoice', refId: invoice.id, createdBy: req.user.id,
          });
        }
      } else {
        expSubtotalRaw += l.line_subtotal;
      }
    }
    let invDebit = round2(invSubtotalRaw * discountFactor);
    let expDebit = round2(expSubtotalRaw * discountFactor);
    const reconcileDiff = round2(invoice.subtotal - (invDebit + expDebit));
    if (reconcileDiff !== 0) { if (invDebit > 0) invDebit = round2(invDebit + reconcileDiff); else expDebit = round2(expDebit + reconcileDiff); }

    const journalLines = [];
    if (invDebit > 0) journalLines.push({ accountId: invAccount.id, debit: invDebit, credit: 0, entityId: invoice.warehouse_id });
    if (expDebit > 0) journalLines.push({ accountId: expenseAccount.id, debit: expDebit, credit: 0 });
    if (invoice.tax_total > 0) journalLines.push({ accountId: inputVatAccount.id, debit: invoice.tax_total, credit: 0 });
    journalLines.push({ accountId: apAccount.id, debit: 0, credit: invoice.total, entityId: invoice.supplier_entity_id });

    const number = await nextDocNumber(client, { name: 'purchase_invoice', date: invoice.invoice_date, prefix: 'PINV' });
    const entry = await postJournalEntry(client, {
      entryDate: invoice.invoice_date,
      description: `فاتورة مشتريات ${number}`,
      reference: number,
      sourceType: 'purchase_invoice',
      sourceId: invoice.id,
      createdBy: req.user.id,
      lines: journalLines,
    });

    await client.query(`UPDATE purchase_invoices SET status = 'posted', number = $1, journal_entry_id = $2, posted_by = $3, posted_at = now(), updated_at = now() WHERE id = $4`, [number, entry.id, req.user.id, id]);

    if (invoice.source_order_id) {
      for (const l of lines) {
        if (l.source_order_line_id) await client.query('UPDATE purchase_order_lines SET invoiced_qty = invoiced_qty + $1 WHERE id = $2', [l.qty, l.source_order_line_id]);
      }
      const { rows: olRows } = await client.query('SELECT qty, invoiced_qty FROM purchase_order_lines WHERE order_id = $1', [invoice.source_order_id]);
      const fullyInvoiced = olRows.every((r) => Number(r.invoiced_qty) >= Number(r.qty) - 0.0001);
      await client.query(`UPDATE purchase_orders SET status = $1, updated_at = now() WHERE id = $2`, [fullyInvoiced ? 'invoiced' : 'partially_invoiced', invoice.source_order_id]);
    }

    // استلام وايت وقود مرتبط بهذه الفاتورة (إن وُجد) — يُعلَّم "مُرحَّل" تلقائياً هنا بدل خطوة
    // يدوية منفصلة بعد الترحيل؛ الكمية/التكلفة الفعليتان استُهلكتا أعلاه بالفعل عبر الأعمدة
    // override (services/fuelStation.js's recordTankerReceipt ضبطها قبل هذا الترحيل).
    await client.query(`UPDATE fuel_tanker_receipts SET status = 'posted', posted_at = now() WHERE purchase_invoice_id = $1 AND status = 'draft'`, [id]);

    await recovery.logSecurityEvent(client, { eventType: 'purchase_invoice_posted', userId: req.user.id, email: req.user.username, detail: `ترحيل فاتورة مشتريات "${number}" (${invoice.total})` });
    return { id, number, journalEntryId: entry.id };
  });
  res.json(result);
}));

/** Cancels a POSTED invoice via a mirror reversing entry (never deletes the original) plus a
 * compensating stock issue for whatever was received — "الإلغاء بالعكس المحاسبي لا بالحذف". */
router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cancelDate } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: invRows } = await client.query('SELECT * FROM purchase_invoices WHERE id = $1', [id]);
    if (!invRows[0]) throw new ApiError(404, 'فاتورة المشتريات غير موجودة');
    const invoice = invRows[0];
    if (invoice.status !== 'posted') throw new ApiError(409, 'لا يمكن إلغاء فاتورة غير مُرحَّلة');
    const { rows: allocRows } = await client.query('SELECT COALESCE(SUM(allocated_amount),0) AS t FROM supplier_payment_allocations WHERE invoice_id = $1', [id]);
    if (Number(allocRows[0].t) > 0) throw new ApiError(409, 'لا يمكن إلغاء فاتورة سُدِّد عليها مبلغ — راجع السند المرتبط أولاً');
    const { rows: origLines } = await client.query('SELECT jl.* FROM journal_lines jl WHERE jl.entry_id = $1', [invoice.journal_entry_id]);
    const entryDate = cancelDate || invoice.invoice_date;
    const reversedLines = origLines.map((l) => ({ accountId: l.account_id, debit: Number(l.credit), credit: Number(l.debit), entityId: l.entity_id || undefined }));
    const reversal = await postJournalEntry(client, {
      entryDate, description: `إلغاء فاتورة مشتريات ${invoice.number}`, reference: invoice.number,
      sourceType: 'purchase_invoice_cancel', sourceId: invoice.id, createdBy: req.user.id, lines: reversedLines,
    });
    const lines = await fetchInvoiceLines(client, id);
    for (const l of lines) {
      if (l.is_stock_tracked) {
        // A line that created a batch/roll on posting is reversed through that exact batch
        // (fully depleting/retiring it) rather than a generic aggregate issue, which would
        // correctly reduce stock_balances but leave the batch row behind showing a roll that
        // was never actually sold off as still "in_stock" with stale remaining_qty.
        if (l.created_batch_id) {
          await deductFromBatch(client, {
            batchId: l.created_batch_id, qty: l.qty, moveDate: entryDate,
            note: 'إلغاء فاتورة مشتريات', refType: 'purchase_invoice_cancel', refId: invoice.id, createdBy: req.user.id, allowExpired: true,
          });
        } else {
          await issueStock(client, { itemId: l.item_id, warehouseId: invoice.warehouse_id, qty: l.qty, moveDate: entryDate, refType: 'purchase_invoice_cancel', refId: invoice.id, createdBy: req.user.id });
        }
      }
    }
    await client.query(`UPDATE purchase_invoices SET status = 'cancelled', cancellation_entry_id = $1, updated_at = now() WHERE id = $2`, [reversal.id, id]);
    if (invoice.source_order_id) {
      for (const l of lines) {
        if (l.source_order_line_id) await client.query('UPDATE purchase_order_lines SET invoiced_qty = invoiced_qty - $1 WHERE id = $2', [l.qty, l.source_order_line_id]);
      }
      await client.query(`UPDATE purchase_orders SET status = 'approved', updated_at = now() WHERE id = $1 AND status IN ('invoiced','partially_invoiced')`, [invoice.source_order_id]);
    }
    await recovery.logSecurityEvent(client, { eventType: 'purchase_invoice_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء فاتورة مشتريات "${invoice.number}" (قيد عكسي #${reversal.id})` });
    return { id, cancellationEntryId: reversal.id };
  });
  res.json(result);
}));

mountAttachmentRoutes(router, '', 'purchase_invoice', staff);

module.exports = router;
