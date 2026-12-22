// طلب عرض سعر وعروض أسعار الموردين — no journal entries (preliminary document). One request
// can receive quotes from several suppliers; they're compared side by side and the chosen one
// converts straight into a purchase order (routes/purchaseOrders.js).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { nextDocNumber, computeLine } = require('../services/docNumbering');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/purchasingAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

async function fetchRequestLines(client, requestId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit FROM purchase_quote_request_lines l JOIN items i ON i.id = l.item_id WHERE l.request_id = $1 ORDER BY i.name`,
    [requestId]
  );
  return rows.map((r) => ({ ...r, qty: Number(r.qty) }));
}

async function fetchQuotesForRequest(client, requestId) {
  const { rows: quotes } = await client.query(
    `SELECT sq.*, se.name AS supplier_name, se.code AS supplier_code FROM supplier_quotes sq JOIN subledger_entities se ON se.id = sq.supplier_entity_id WHERE sq.request_id = $1 ORDER BY sq.created_at`,
    [requestId]
  );
  const result = [];
  for (const q of quotes) {
    const { rows: lines } = await client.query(
      `SELECT l.*, i.name AS item_name, i.sku, i.unit FROM supplier_quote_lines l JOIN items i ON i.id = l.item_id WHERE l.quote_id = $1 ORDER BY i.name`,
      [q.id]
    );
    result.push({
      ...q,
      lines: lines.map((l) => ({ ...l, qty: Number(l.qty), unit_price: Number(l.unit_price), discount_percent: Number(l.discount_percent), line_subtotal: Number(l.line_subtotal), line_tax: Number(l.line_tax), line_total: Number(l.line_total) })),
    });
  }
  return result;
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, query, from, to } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND status = $${params.length}`; }
  if (from) { params.push(from); where += ` AND request_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND request_date <= $${params.length}`; }
  if (query) { params.push(`%${query}%`); where += ` AND (number ILIKE $${params.length} OR note ILIKE $${params.length})`; }
  const { rows } = await pool.query(`SELECT * FROM purchase_quote_requests WHERE ${where} ORDER BY request_date DESC, created_at DESC LIMIT 200`, params);
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query('SELECT * FROM purchase_quote_requests WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'طلب عرض السعر غير موجود');
  const lines = await fetchRequestLines(pool, id);
  const quotes = await fetchQuotesForRequest(pool, id);
  const attachments = await getAttachments(pool, 'quote_request', id);
  res.json({ ...rows[0], lines, quotes, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { requestDate, neededByDate, warehouseId, note, lines } = req.body;
  if (!requestDate) throw new ApiError(400, 'تاريخ الطلب مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  const result = await withTransaction(async (client) => {
    const number = await nextDocNumber(client, { name: 'purchase_quote_request', date: requestDate, prefix: 'RFQ' });
    const { rows } = await client.query(
      `INSERT INTO purchase_quote_requests (number, request_date, needed_by_date, warehouse_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [number, requestDate, neededByDate || null, warehouseId || null, note || null, req.user.id]
    );
    const request = rows[0];
    for (const l of lines) {
      if (!l.itemId || !(Number(l.qty) > 0)) continue;
      await client.query('INSERT INTO purchase_quote_request_lines (request_id, item_id, qty, note) VALUES ($1,$2,$3,$4)', [request.id, l.itemId, l.qty, l.note || null]);
    }
    await recovery.logSecurityEvent(client, { eventType: 'quote_request_created', userId: req.user.id, email: req.user.username, detail: `إنشاء طلب عرض سعر "${number}"` });
    return request;
  });
  res.status(201).json(result);
}));

router.post('/:id/send', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE purchase_quote_requests SET status = 'sent', updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الإرسال إلا من حالة مسودة');
    await recovery.logSecurityEvent(client, { eventType: 'quote_request_sent', userId: req.user.id, email: req.user.username, detail: `إرسال طلب عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE purchase_quote_requests SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status != 'cancelled' RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(404, 'طلب عرض السعر غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'quote_request_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء طلب عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

// ---------- عروض أسعار الموردين (ردود الموردين على الطلب) ----------
router.post('/:id/quotes', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { supplierEntityId, quoteDate, validUntil, note, lines } = req.body;
  if (!supplierEntityId) throw new ApiError(400, 'المورّد مطلوب');
  if (!quoteDate) throw new ApiError(400, 'تاريخ العرض مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  const result = await withTransaction(async (client) => {
    const { rows: reqRows } = await client.query('SELECT * FROM purchase_quote_requests WHERE id = $1', [id]);
    if (!reqRows[0]) throw new ApiError(404, 'طلب عرض السعر غير موجود');
    const number = await nextDocNumber(client, { name: 'supplier_quote', date: quoteDate, prefix: 'SQ' });
    const { rows } = await client.query(
      `INSERT INTO supplier_quotes (number, request_id, supplier_entity_id, quote_date, valid_until, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [number, id, supplierEntityId, quoteDate, validUntil || null, note || null, req.user.id]
    );
    const quote = rows[0];
    for (const l of lines) {
      if (!l.itemId || !(Number(l.qty) > 0)) continue;
      const taxStatus = ['subject', 'zero_rated', 'exempt'].includes(l.taxStatus) ? l.taxStatus : 'subject';
      const { lineSubtotal, lineTax, lineTotal } = computeLine({ qty: l.qty, unitPrice: l.unitPrice || 0, discountPercent: l.discountPercent || 0, taxStatus });
      await client.query(
        `INSERT INTO supplier_quote_lines (quote_id, item_id, qty, unit_price, discount_percent, tax_status, line_subtotal, line_tax, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [quote.id, l.itemId, l.qty, l.unitPrice || 0, l.discountPercent || 0, taxStatus, lineSubtotal, lineTax, lineTotal]
      );
    }
    await recovery.logSecurityEvent(client, { eventType: 'supplier_quote_received', userId: req.user.id, email: req.user.username, detail: `تسجيل عرض سعر "${number}" من مورّد` });
    return quote;
  });
  res.status(201).json(result);
}));

router.post('/quotes/:quoteId/select', staff, asyncHandler(async (req, res) => {
  const { quoteId } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE supplier_quotes SET status = 'selected' WHERE id = $1 AND status = 'received' RETURNING *`, [quoteId]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن اختيار هذا العرض (ربما سبق اختياره أو تحويله)');
    await client.query(`UPDATE supplier_quotes SET status = 'rejected' WHERE request_id = $1 AND id != $2 AND status = 'received'`, [rows[0].request_id, quoteId]);
    await recovery.logSecurityEvent(client, { eventType: 'supplier_quote_selected', userId: req.user.id, email: req.user.username, detail: `اختيار عرض سعر "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

mountAttachmentRoutes(router, '', 'quote_request', staff);

module.exports = router;
