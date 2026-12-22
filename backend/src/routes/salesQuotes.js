// عرض سعر للعميل — unlike the supplier side's RFQ (which collects several suppliers' prices
// for comparison), here WE propose the price directly to one customer, so this is structurally
// closer to a draft sales invoice (header discount + priced/taxed lines) than to
// purchase_quote_requests. No journal entry (preliminary document).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { nextDocNumber, computeLine, applyDocumentDiscount } = require('../services/docNumbering');
const { toStockQtyForLine } = require('../services/units');
const { round2 } = require('../services/money');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/salesAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

async function fetchLines(client, quoteId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit FROM sales_quote_lines l JOIN items i ON i.id = l.item_id WHERE l.quote_id = $1 ORDER BY i.name`,
    [quoteId]
  );
  return rows.map((r) => ({
    ...r, qty: Number(r.qty), unit_price: Number(r.unit_price), discount_percent: Number(r.discount_percent),
    line_subtotal: Number(r.line_subtotal), line_tax: Number(r.line_tax), line_total: Number(r.line_total),
  }));
}

async function replaceLines(client, quoteId, lines) {
  await client.query('DELETE FROM sales_quote_lines WHERE quote_id = $1', [quoteId]);
  let subtotal = 0, taxTotal = 0;
  for (const l of lines) {
    if (!l.itemId || !(Number(l.qty) > 0)) continue;
    const taxStatus = ['subject', 'zero_rated', 'exempt'].includes(l.taxStatus) ? l.taxStatus : 'subject';
    const { lineSubtotal, lineTax, lineTotal } = computeLine({ qty: l.qty, unitPrice: l.unitPrice || 0, discountPercent: l.discountPercent || 0, taxStatus });
    subtotal += lineSubtotal; taxTotal += lineTax;
    const stockQty = await toStockQtyForLine(client, l.itemId, l.qty, l.unitId);
    await client.query(
      `INSERT INTO sales_quote_lines (quote_id, item_id, qty, unit_price, discount_percent, tax_status, line_subtotal, line_tax, line_total, unit_id, entered_qty)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [quoteId, l.itemId, stockQty, l.unitPrice || 0, l.discountPercent || 0, taxStatus, lineSubtotal, lineTax, lineTotal, l.unitId || null, l.qty]
    );
  }
  return { subtotal: round2(subtotal), taxTotal: round2(taxTotal) };
}

async function recomputeTotals(client, quoteId) {
  const { rows: qRows } = await client.query('SELECT * FROM sales_quotes WHERE id = $1', [quoteId]);
  const { rows: agg } = await client.query('SELECT COALESCE(SUM(line_subtotal),0) AS s, COALESCE(SUM(line_tax),0) AS t FROM sales_quote_lines WHERE quote_id = $1', [quoteId]);
  const { subtotal, taxTotal, total } = applyDocumentDiscount({ subtotal: Number(agg[0].s), taxTotal: Number(agg[0].t), discountPercent: qRows[0].discount_percent });
  await client.query('UPDATE sales_quotes SET subtotal = $1, tax_total = $2, total = $3, updated_at = now() WHERE id = $4', [subtotal, taxTotal, total, quoteId]);
  return { subtotal, tax_total: taxTotal, total };
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, customerId, from, to } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND sq.status = $${params.length}`; }
  if (customerId) { params.push(customerId); where += ` AND sq.customer_entity_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND sq.quote_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND sq.quote_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT sq.*, se.name AS customer_name, se.code AS customer_code FROM sales_quotes sq JOIN subledger_entities se ON se.id = sq.customer_entity_id WHERE ${where} ORDER BY sq.quote_date DESC, sq.created_at DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), tax_total: Number(r.tax_total), total: Number(r.total) })));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT sq.*, se.name AS customer_name, se.code AS customer_code FROM sales_quotes sq JOIN subledger_entities se ON se.id = sq.customer_entity_id WHERE sq.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'عرض السعر غير موجود');
  const lines = await fetchLines(pool, id);
  const attachments = await getAttachments(pool, 'sales_quote', id);
  res.json({ ...rows[0], subtotal: Number(rows[0].subtotal), tax_total: Number(rows[0].tax_total), total: Number(rows[0].total), lines, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, quoteDate, validUntil, warehouseId, discountPercent, note, lines } = req.body;
  if (!customerEntityId) throw new ApiError(400, 'العميل مطلوب');
  if (!quoteDate) throw new ApiError(400, 'تاريخ العرض مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  const result = await withTransaction(async (client) => {
    const number = await nextDocNumber(client, { name: 'sales_quote', date: quoteDate, prefix: 'CQ' });
    const { rows } = await client.query(
      `INSERT INTO sales_quotes (number, customer_entity_id, quote_date, valid_until, warehouse_id, discount_percent, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [number, customerEntityId, quoteDate, validUntil || null, warehouseId || null, discountPercent || 0, note || null, req.user.id]
    );
    const quote = rows[0];
    await replaceLines(client, quote.id, lines);
    const totals = await recomputeTotals(client, quote.id);
    await recovery.logSecurityEvent(client, { eventType: 'sales_quote_created', userId: req.user.id, email: req.user.username, detail: `إنشاء عرض سعر "${number}" لعميل` });
    return { ...quote, ...totals };
  });
  res.status(201).json(result);
}));

router.put('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { quoteDate, validUntil, warehouseId, discountPercent, note, lines } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: existing } = await client.query('SELECT * FROM sales_quotes WHERE id = $1', [id]);
    if (!existing[0]) throw new ApiError(404, 'عرض السعر غير موجود');
    if (existing[0].status !== 'draft') throw new ApiError(409, 'لا يمكن تعديل عرض سعر بعد إرساله');
    await client.query(
      `UPDATE sales_quotes SET quote_date = $1, valid_until = $2, warehouse_id = $3, discount_percent = $4, note = $5, updated_at = now() WHERE id = $6`,
      [quoteDate || existing[0].quote_date, validUntil ?? existing[0].valid_until, warehouseId ?? existing[0].warehouse_id, discountPercent ?? existing[0].discount_percent, note ?? existing[0].note, id]
    );
    if (Array.isArray(lines)) await replaceLines(client, id, lines);
    const totals = await recomputeTotals(client, id);
    return { id, ...totals };
  });
  res.json(result);
}));

router.post('/:id/send', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE sales_quotes SET status = 'sent', updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الإرسال إلا من حالة مسودة');
    await recovery.logSecurityEvent(client, { eventType: 'sales_quote_sent', userId: req.user.id, email: req.user.username, detail: `إرسال عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/accept', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE sales_quotes SET status = 'accepted', updated_at = now() WHERE id = $1 AND status = 'sent' RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن القبول إلا من حالة مُرسل');
    await recovery.logSecurityEvent(client, { eventType: 'sales_quote_accepted', userId: req.user.id, email: req.user.username, detail: `قبول عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/reject', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE sales_quotes SET status = 'rejected', updated_at = now() WHERE id = $1 AND status = 'sent' RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الرفض إلا من حالة مُرسل');
    await recovery.logSecurityEvent(client, { eventType: 'sales_quote_rejected', userId: req.user.id, email: req.user.username, detail: `رفض عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE sales_quotes SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status NOT IN ('converted','cancelled') RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن إلغاء هذا العرض في حالته الحالية');
    await recovery.logSecurityEvent(client, { eventType: 'sales_quote_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/convert-to-order', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { orderDate, expectedDeliveryDate, reserveStock } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: qRows } = await client.query('SELECT * FROM sales_quotes WHERE id = $1', [id]);
    if (!qRows[0]) throw new ApiError(404, 'عرض السعر غير موجود');
    if (qRows[0].status !== 'accepted') throw new ApiError(409, 'يجب قبول عرض السعر أولاً');
    const lines = await fetchLines(client, id);
    const effectiveOrderDate = orderDate || qRows[0].quote_date;
    const number = await nextDocNumber(client, { name: 'sales_order', date: effectiveOrderDate, prefix: 'SO' });
    const { rows } = await client.query(
      `INSERT INTO sales_orders (number, customer_entity_id, order_date, expected_delivery_date, warehouse_id, reserve_stock, source_quote_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [number, qRows[0].customer_entity_id, effectiveOrderDate, expectedDeliveryDate || null, qRows[0].warehouse_id, !!reserveStock, id, req.user.id]
    );
    const order = rows[0];
    // sales_orders has no header-level discount field of its own (same as purchase_orders) — the
    // quote's own discount_percent is baked into each copied line's stored amounts now, so the
    // order's lines already reflect the final agreed price instead of silently losing the
    // discount the customer was quoted.
    const discountFactor = 1 - (Number(qRows[0].discount_percent) || 0) / 100;
    for (const l of lines) {
      const discountedSubtotal = round2(l.line_subtotal * discountFactor);
      const discountedTax = round2(l.line_tax * discountFactor);
      await client.query(
        `INSERT INTO sales_order_lines (order_id, item_id, qty, unit_price, discount_percent, tax_status, line_subtotal, line_tax, line_total, unit_id, entered_qty)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [order.id, l.item_id, l.qty, l.unit_price, l.discount_percent, l.tax_status, discountedSubtotal, discountedTax, round2(discountedSubtotal + discountedTax), l.unit_id, l.entered_qty]
      );
    }
    await client.query(`UPDATE sales_quotes SET status = 'converted', updated_at = now() WHERE id = $1`, [id]);
    await recovery.logSecurityEvent(client, { eventType: 'sales_quote_converted', userId: req.user.id, email: req.user.username, detail: `تحويل عرض سعر "${qRows[0].number}" إلى أمر بيع "${number}"` });
    return order;
  });
  res.status(201).json(result);
}));

mountAttachmentRoutes(router, '', 'sales_quote', staff);

module.exports = router;
