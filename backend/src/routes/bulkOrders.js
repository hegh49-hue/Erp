// أوامر الجملة/المجموعات (مدارس، شركات، مصانع) — fabric/tailoring Phase 2.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const bo = require('../services/bulkOrders');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const approverOnly = requireRole('admin');

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, customerId } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND bo.status = $${params.length}`; }
  if (customerId) { params.push(customerId); where += ` AND bo.customer_entity_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT bo.*, c.name AS customer_name,
       (SELECT COUNT(*)::int FROM bulk_order_lines l WHERE l.bulk_order_id = bo.id) AS line_count,
       (SELECT COALESCE(SUM(l.qty),0) FROM bulk_order_lines l WHERE l.bulk_order_id = bo.id) AS total_qty,
       (SELECT COALESCE(SUM(l.delivered_qty),0) FROM bulk_order_lines l WHERE l.bulk_order_id = bo.id) AS delivered_qty
     FROM bulk_orders bo JOIN subledger_entities c ON c.id = bo.customer_entity_id
     WHERE ${where} ORDER BY bo.created_at DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total_qty: Number(r.total_qty), delivered_qty: Number(r.delivered_qty) })));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT bo.*, c.name AS customer_name FROM bulk_orders bo JOIN subledger_entities c ON c.id = bo.customer_entity_id WHERE bo.id = $1`,
    [req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'أمر الجملة غير موجود');
  const lines = await bo.fetchLines(pool, req.params.id);
  const linesWithWorkOrders = await Promise.all(lines.map(async (l) => {
    const { rows: workOrders } = await pool.query(
      `SELECT w.id, w.doc_no, w.status, w.planned_qty, w.produced_qty, w.waste_qty, s.label AS stage_label
       FROM work_orders w LEFT JOIN work_order_stages s ON s.id = w.current_stage_id WHERE w.ref_type = 'bulk_order_line' AND w.ref_id = $1 ORDER BY w.created_at`,
      [l.id]
    );
    return { ...l, workOrders };
  }));
  const consumption = await bo.totalConsumption(pool, req.params.id);
  res.json({ ...rows[0], lines: linesWithWorkOrders, consumption });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, orderDate, dueDate, sourceWarehouseId, targetWarehouseId, note, lines } = req.body;
  const result = await withTransaction((client) => bo.createBulkOrder(client, {
    customerEntityId, orderDate, dueDate, sourceWarehouseId, targetWarehouseId, note, lines, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'bulk_order_created', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر جملة "${result.doc_no}"` });
  res.status(201).json(result);
}));

router.post('/:id/approve', approverOnly, asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => bo.approveBulkOrder(client, { bulkOrderId: req.params.id, userId: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'bulk_order_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد أمر جملة "${result.bulkOrder.doc_no}" — ${result.workOrders.length} أمر عمل` });
  res.json(result);
}));

router.post('/lines/:lineId/batch', staff, asyncHandler(async (req, res) => {
  const { qty } = req.body;
  const result = await withTransaction((client) => bo.createBatchWorkOrder(client, { lineId: req.params.lineId, qty, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'bulk_order_batch_created', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر عمل دفعة إضافية "${result.doc_no}"` });
  res.status(201).json(result);
}));

router.post('/work-orders/:workOrderId/complete', staff, asyncHandler(async (req, res) => {
  const { producedQty, wasteQty } = req.body;
  const result = await withTransaction((client) => bo.completeBatchWorkOrder(client, { workOrderId: req.params.workOrderId, producedQty, wasteQty, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'bulk_order_batch_completed', userId: req.user.id, email: req.user.username, detail: `إنهاء دفعة أمر جملة` });
  res.json(result);
}));

router.post('/:id/invoice', staff, asyncHandler(async (req, res) => {
  const { lineQuantities, cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice } = req.body;
  const result = await withTransaction((client) => bo.invoiceBulkOrder(client, {
    bulkOrderId: req.params.id, lineQuantities, cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice,
    user: req.user, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'bulk_order_invoiced', userId: req.user.id, email: req.user.username, detail: `فوترة أمر جملة (${result.total})` });
  res.status(201).json(result);
}));

/** Narrow Excel import of the bulk-order line-items table — see services/bulkOrders.js's own
 * header comment. Items are matched by SKU against this company's own catalog; any row whose
 * SKU doesn't match a real item is reported back as an error rather than silently dropped or
 * guessed at. Returns parsed lines ready to hand straight to POST / as `lines`, plus any
 * row-level errors — it does NOT create the bulk order itself, so the caller can review/edit
 * before submitting. */
router.post('/import-lines', staff, asyncHandler(async (req, res) => {
  const { fileDataBase64 } = req.body;
  if (!fileDataBase64) throw new ApiError(400, 'محتوى ملف الإكسل مطلوب');
  const base64 = fileDataBase64.includes(',') ? fileDataBase64.split(',')[1] : fileDataBase64;
  const buffer = Buffer.from(base64, 'base64');
  const { rows, errors } = await bo.parseBulkOrderLinesWorkbook(buffer);
  const skus = [...new Set(rows.map((r) => r.sku))];
  const { rows: items } = await pool.query('SELECT id, sku, name FROM items WHERE sku = ANY($1::text[])', [skus]);
  const itemBySku = new Map(items.map((i) => [i.sku, i]));
  const lines = [];
  for (const r of rows) {
    const item = itemBySku.get(r.sku);
    if (!item) { errors.push({ row: r.rowNumber, message: `لا يوجد صنف بالرمز "${r.sku}"` }); continue; }
    lines.push({
      itemId: item.id, itemName: item.name, qty: r.qty, unitPrice: r.unitPrice,
      sizeLabel: r.sizeLabel, personName: r.personName, personNote: r.personNote,
    });
  }
  res.json({ lines, errors });
}));

module.exports = router;
