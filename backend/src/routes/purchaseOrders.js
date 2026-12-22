// أمر الشراء — no journal entry (preliminary document; the purchase invoice is what posts).
// Tracks invoiced_qty per line so "حالة الاستلام" (partially_invoiced/invoiced) reflects how
// much of the order has actually been covered by posted purchase invoices so far.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { nextDocNumber, computeLine } = require('../services/docNumbering');
const { toStockQtyForLine } = require('../services/units');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/purchasingAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const approverOnly = requireRole('admin');

async function fetchOrderLines(client, orderId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit FROM purchase_order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1 ORDER BY i.name`,
    [orderId]
  );
  return rows.map((r) => ({
    ...r, qty: Number(r.qty), unit_price: Number(r.unit_price), discount_percent: Number(r.discount_percent),
    line_subtotal: Number(r.line_subtotal), line_tax: Number(r.line_tax), line_total: Number(r.line_total), invoiced_qty: Number(r.invoiced_qty),
    remaining_qty: Number(r.qty) - Number(r.invoiced_qty),
  }));
}

/** Same qty/entered_qty/unit_id convention as purchase_invoice_lines (see that file's own
 * note) — stored `qty` is always the item's stock-unit quantity, so later comparing it
 * against purchase_invoice_lines.qty (invoiced_qty tracking) stays valid regardless of which
 * unit the order or the invoice happened to be entered in. */
async function insertOrderLines(client, orderId, lines) {
  let subtotal = 0, taxTotal = 0;
  for (const l of lines) {
    if (!l.itemId || !(Number(l.qty) > 0)) continue;
    const taxStatus = ['subject', 'zero_rated', 'exempt'].includes(l.taxStatus) ? l.taxStatus : 'subject';
    const { lineSubtotal, lineTax, lineTotal } = computeLine({ qty: l.qty, unitPrice: l.unitPrice || 0, discountPercent: l.discountPercent || 0, taxStatus });
    subtotal += lineSubtotal; taxTotal += lineTax;
    const stockQty = await toStockQtyForLine(client, l.itemId, l.qty, l.unitId);
    await client.query(
      `INSERT INTO purchase_order_lines (order_id, item_id, qty, unit_price, discount_percent, tax_status, line_subtotal, line_tax, line_total, unit_id, entered_qty)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [orderId, l.itemId, stockQty, l.unitPrice || 0, l.discountPercent || 0, taxStatus, lineSubtotal, lineTax, lineTotal, l.unitId || null, l.qty]
    );
  }
  return { subtotal, taxTotal, total: subtotal + taxTotal };
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, supplierId, query, from, to } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND po.status = $${params.length}`; }
  if (supplierId) { params.push(supplierId); where += ` AND po.supplier_entity_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND po.order_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND po.order_date <= $${params.length}`; }
  if (query) { params.push(`%${query}%`); where += ` AND (po.number ILIKE $${params.length} OR se.name ILIKE $${params.length})`; }
  const { rows } = await pool.query(
    `SELECT po.*, se.name AS supplier_name, se.code AS supplier_code,
       COALESCE((SELECT SUM(l.line_total) FROM purchase_order_lines l WHERE l.order_id = po.id),0) AS total
     FROM purchase_orders po JOIN subledger_entities se ON se.id = po.supplier_entity_id
     WHERE ${where} ORDER BY po.order_date DESC, po.created_at DESC LIMIT 200`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total) })));
}));

router.get('/open', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT po.*, se.name AS supplier_name, se.code AS supplier_code
     FROM purchase_orders po JOIN subledger_entities se ON se.id = po.supplier_entity_id
     WHERE po.status IN ('approved','partially_invoiced') ORDER BY po.expected_date NULLS LAST, po.order_date`
  );
  res.json(rows.map((r) => ({ ...r, isOverdue: !!(r.expected_date && r.expected_date < new Date().toISOString().slice(0, 10)) })));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT po.*, se.name AS supplier_name, se.code AS supplier_code FROM purchase_orders po JOIN subledger_entities se ON se.id = po.supplier_entity_id WHERE po.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'أمر الشراء غير موجود');
  const lines = await fetchOrderLines(pool, id);
  const attachments = await getAttachments(pool, 'purchase_order', id);
  res.json({ ...rows[0], lines, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { supplierEntityId, orderDate, expectedDate, warehouseId, paymentTerms, note, lines, sourceRequisitionId } = req.body;
  if (!supplierEntityId) throw new ApiError(400, 'المورّد مطلوب');
  if (!orderDate) throw new ApiError(400, 'تاريخ الأمر مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  const result = await withTransaction(async (client) => {
    const { rows: supRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1', [supplierEntityId]);
    if (!supRows[0]) throw new ApiError(404, 'المورّد غير موجود');
    const effectivePaymentTerms = paymentTerms || supRows[0].extra?.paymentTerms || 'cash';
    const number = await nextDocNumber(client, { name: 'purchase_order', date: orderDate, prefix: 'PO' });
    const { rows } = await client.query(
      `INSERT INTO purchase_orders (number, supplier_entity_id, order_date, expected_date, warehouse_id, payment_terms, note, source_requisition_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [number, supplierEntityId, orderDate, expectedDate || null, warehouseId || null, effectivePaymentTerms, note || null, sourceRequisitionId || null, req.user.id]
    );
    const order = rows[0];
    await insertOrderLines(client, order.id, lines);
    if (sourceRequisitionId) await client.query(`UPDATE purchase_requisitions SET status = 'converted', updated_at = now() WHERE id = $1 AND status = 'approved'`, [sourceRequisitionId]);
    await recovery.logSecurityEvent(client, { eventType: 'purchase_order_created', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر شراء "${number}"` });
    return order;
  });
  res.status(201).json(result);
}));

router.post('/from-quote/:quoteId', staff, asyncHandler(async (req, res) => {
  const { quoteId } = req.params;
  const { orderDate, expectedDate, warehouseId } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: quoteRows } = await client.query('SELECT * FROM supplier_quotes WHERE id = $1', [quoteId]);
    if (!quoteRows[0]) throw new ApiError(404, 'عرض السعر غير موجود');
    const quote = quoteRows[0];
    if (!['received', 'selected'].includes(quote.status)) throw new ApiError(409, 'لا يمكن تحويل عرض سعر مرفوض أو مُحوَّل مسبقاً');
    const { rows: lineRows } = await client.query('SELECT * FROM supplier_quote_lines WHERE quote_id = $1', [quoteId]);
    const { rows: supRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1', [quote.supplier_entity_id]);
    const { rows: qrRows } = await client.query('SELECT * FROM purchase_quote_requests WHERE id = $1', [quote.request_id]);
    const effectiveOrderDate = orderDate || quote.quote_date;
    const effectiveWarehouseId = warehouseId || qrRows[0]?.warehouse_id || null;
    const number = await nextDocNumber(client, { name: 'purchase_order', date: effectiveOrderDate, prefix: 'PO' });
    const { rows } = await client.query(
      `INSERT INTO purchase_orders (number, supplier_entity_id, order_date, expected_date, warehouse_id, payment_terms, source_quote_id, source_requisition_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [number, quote.supplier_entity_id, effectiveOrderDate, expectedDate || null, effectiveWarehouseId, supRows[0]?.extra?.paymentTerms || 'cash', quoteId,
        qrRows[0]?.source_requisition_id || null, req.user.id]
    );
    const order = rows[0];
    for (const l of lineRows) {
      await client.query(
        `INSERT INTO purchase_order_lines (order_id, item_id, qty, unit_price, discount_percent, tax_status, line_subtotal, line_tax, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [order.id, l.item_id, l.qty, l.unit_price, l.discount_percent, l.tax_status, l.line_subtotal, l.line_tax, l.line_total]
      );
    }
    await client.query(`UPDATE supplier_quotes SET status = 'converted' WHERE id = $1`, [quoteId]);
    await client.query(`UPDATE purchase_quote_requests SET status = 'closed', updated_at = now() WHERE id = $1`, [quote.request_id]);
    await recovery.logSecurityEvent(client, { eventType: 'purchase_order_created_from_quote', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر شراء "${number}" من عرض سعر "${quote.number}"` });
    return order;
  });
  res.status(201).json(result);
}));

router.post('/:id/approve', approverOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE purchase_orders SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = $2 AND status = 'draft' RETURNING *`, [req.user.id, id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الاعتماد إلا من حالة مسودة');
    await recovery.logSecurityEvent(client, { eventType: 'purchase_order_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد أمر شراء "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE purchase_orders SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status IN ('draft','approved') RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن إلغاء أمر شراء له فواتير مرتبطة — استخدم مردود المشتريات بدلاً من ذلك');
    await recovery.logSecurityEvent(client, { eventType: 'purchase_order_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء أمر شراء "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

mountAttachmentRoutes(router, '', 'purchase_order', staff);

module.exports = router;
