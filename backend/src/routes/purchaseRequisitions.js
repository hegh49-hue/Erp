// طلب الشراء الداخلي — a real line-itemed, approvable internal requisition (distinct from the
// pre-existing free-text purchase_requests wish-list at /api/purchase-requests, which has no
// items/quantities/approval-to-PO workflow at all — see this migration's own comment). No
// journal entry (preliminary document).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { nextDocNumber } = require('../services/docNumbering');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/purchasingAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const approverOnly = requireRole('admin');

async function fetchLines(client, requisitionId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit FROM purchase_requisition_lines l JOIN items i ON i.id = l.item_id WHERE l.requisition_id = $1 ORDER BY i.name`,
    [requisitionId]
  );
  return rows.map((r) => ({ ...r, qty: Number(r.qty) }));
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, query, from, to } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND status = $${params.length}`; }
  if (from) { params.push(from); where += ` AND request_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND request_date <= $${params.length}`; }
  if (query) { params.push(`%${query}%`); where += ` AND (number ILIKE $${params.length} OR note ILIKE $${params.length})`; }
  const { rows } = await pool.query(`SELECT * FROM purchase_requisitions WHERE ${where} ORDER BY request_date DESC, created_at DESC LIMIT 200`, params);
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query('SELECT * FROM purchase_requisitions WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'طلب الشراء غير موجود');
  const lines = await fetchLines(pool, id);
  const attachments = await getAttachments(pool, 'requisition', id);
  res.json({ ...rows[0], lines, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { requestDate, neededByDate, warehouseId, note, lines } = req.body;
  if (!requestDate) throw new ApiError(400, 'تاريخ الطلب مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  const result = await withTransaction(async (client) => {
    const number = await nextDocNumber(client, { name: 'purchase_requisition', date: requestDate, prefix: 'PR' });
    const { rows } = await client.query(
      `INSERT INTO purchase_requisitions (number, request_date, needed_by_date, warehouse_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [number, requestDate, neededByDate || null, warehouseId || null, note || null, req.user.id]
    );
    const requisition = rows[0];
    for (const l of lines) {
      if (!l.itemId || !(Number(l.qty) > 0)) continue;
      await client.query('INSERT INTO purchase_requisition_lines (requisition_id, item_id, qty, note) VALUES ($1,$2,$3,$4)', [requisition.id, l.itemId, l.qty, l.note || null]);
    }
    await recovery.logSecurityEvent(client, { eventType: 'requisition_created', userId: req.user.id, email: req.user.username, detail: `إنشاء طلب شراء داخلي "${number}"` });
    return requisition;
  });
  res.status(201).json(result);
}));

router.post('/:id/approve', approverOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE purchase_requisitions SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = $2 AND status = 'draft' RETURNING *`,
      [req.user.id, id]
    );
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الاعتماد إلا من حالة مسودة');
    await recovery.logSecurityEvent(client, { eventType: 'requisition_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد طلب شراء داخلي "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/reject', approverOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE purchase_requisitions SET status = 'rejected', updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING *`,
      [id]
    );
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الرفض إلا من حالة مسودة');
    await recovery.logSecurityEvent(client, { eventType: 'requisition_rejected', userId: req.user.id, email: req.user.username, detail: `رفض طلب شراء داخلي "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE purchase_requisitions SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status NOT IN ('cancelled','converted') RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن إلغاء هذا الطلب في حالته الحالية');
    await recovery.logSecurityEvent(client, { eventType: 'requisition_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء طلب شراء داخلي "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

// ---------- تحويل إلى طلب عرض سعر ----------
router.post('/:id/convert-to-quote-request', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { requestDate } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: reqRows } = await client.query('SELECT * FROM purchase_requisitions WHERE id = $1', [id]);
    if (!reqRows[0]) throw new ApiError(404, 'طلب الشراء غير موجود');
    if (reqRows[0].status !== 'approved') throw new ApiError(409, 'يجب اعتماد طلب الشراء أولاً');
    const lines = await fetchLines(client, id);
    const number = await nextDocNumber(client, { name: 'purchase_quote_request', date: requestDate || reqRows[0].request_date, prefix: 'RFQ' });
    const { rows: qrRows } = await client.query(
      `INSERT INTO purchase_quote_requests (number, request_date, needed_by_date, warehouse_id, note, source_requisition_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [number, requestDate || reqRows[0].request_date, reqRows[0].needed_by_date, reqRows[0].warehouse_id, reqRows[0].note, id, req.user.id]
    );
    for (const l of lines) {
      await client.query('INSERT INTO purchase_quote_request_lines (request_id, item_id, qty, note) VALUES ($1,$2,$3,$4)', [qrRows[0].id, l.item_id, l.qty, l.note]);
    }
    await client.query(`UPDATE purchase_requisitions SET status = 'converted', updated_at = now() WHERE id = $1`, [id]);
    await recovery.logSecurityEvent(client, { eventType: 'requisition_converted', userId: req.user.id, email: req.user.username, detail: `تحويل طلب شراء "${reqRows[0].number}" إلى طلب عرض سعر "${number}"` });
    return qrRows[0];
  });
  res.status(201).json(result);
}));

mountAttachmentRoutes(router, '', 'requisition', staff);

module.exports = router;
