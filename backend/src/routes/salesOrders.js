// أمر البيع — no journal entry (preliminary document; the sales invoice — i.e. the existing
// pos_invoices/checkout — is what posts). Tracks invoiced_qty per line so a partially-invoiced
// order's remaining-to-invoice quantity is always known, exactly like purchase_order_lines.
// reserve_stock, approve, and cancel now create/release real stock_reservations rows (see the
// approve/cancel handlers below) — reservation consumption on invoicing happens automatically
// inside services/posCheckout.js's performCheckout, not here.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { nextDocNumber, computeLine } = require('../services/docNumbering');
const { toStockQtyForLine } = require('../services/units');
const { createReservation, releaseReservationsBySource } = require('../services/stockReservations');
const { createWorkOrder } = require('../services/workOrders');
const recovery = require('../services/recovery');
const { getAttachments, mountAttachmentRoutes } = require('../services/salesAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const approverOnly = requireRole('admin');

async function fetchOrderLines(client, orderId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku, i.unit FROM sales_order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1 ORDER BY i.name`,
    [orderId]
  );
  return rows.map((r) => ({
    ...r, qty: Number(r.qty), unit_price: Number(r.unit_price), discount_percent: Number(r.discount_percent),
    line_subtotal: Number(r.line_subtotal), line_tax: Number(r.line_tax), line_total: Number(r.line_total), invoiced_qty: Number(r.invoiced_qty),
    remaining_qty: Number(r.qty) - Number(r.invoiced_qty),
  }));
}

/** Same qty/entered_qty/unit_id convention as purchase_order_lines — stored `qty` is always
 * the item's stock-unit quantity, so invoiced_qty tracking against pos_invoice_lines.qty
 * stays valid regardless of which unit the order was entered in. */
async function insertOrderLines(client, orderId, lines) {
  for (const l of lines) {
    if (!l.itemId || !(Number(l.qty) > 0)) continue;
    const taxStatus = ['subject', 'zero_rated', 'exempt'].includes(l.taxStatus) ? l.taxStatus : 'subject';
    const { lineSubtotal, lineTax, lineTotal } = computeLine({ qty: l.qty, unitPrice: l.unitPrice || 0, discountPercent: l.discountPercent || 0, taxStatus });
    const stockQty = await toStockQtyForLine(client, l.itemId, l.qty, l.unitId);
    await client.query(
      `INSERT INTO sales_order_lines (order_id, item_id, qty, unit_price, discount_percent, tax_status, line_subtotal, line_tax, line_total, unit_id, entered_qty)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [orderId, l.itemId, stockQty, l.unitPrice || 0, l.discountPercent || 0, taxStatus, lineSubtotal, lineTax, lineTotal, l.unitId || null, l.qty]
    );
  }
}

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, customerId, from, to } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND so.status = $${params.length}`; }
  if (customerId) { params.push(customerId); where += ` AND so.customer_entity_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND so.order_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND so.order_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT so.*, se.name AS customer_name, se.code AS customer_code,
       COALESCE((SELECT SUM(l.line_total) FROM sales_order_lines l WHERE l.order_id = so.id),0) AS total
     FROM sales_orders so JOIN subledger_entities se ON se.id = so.customer_entity_id
     WHERE ${where} ORDER BY so.order_date DESC, so.created_at DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total) })));
}));

router.get('/open', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT so.*, se.name AS customer_name, se.code AS customer_code
     FROM sales_orders so JOIN subledger_entities se ON se.id = so.customer_entity_id
     WHERE so.status IN ('approved','partially_invoiced') ORDER BY so.expected_delivery_date IS NULL, so.expected_delivery_date`
  );
  const today = new Date().toISOString().slice(0, 10);
  res.json(rows.map((r) => ({ ...r, isOverdue: !!(r.expected_delivery_date && r.expected_delivery_date < today) })));
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT so.*, se.name AS customer_name, se.code AS customer_code FROM sales_orders so JOIN subledger_entities se ON se.id = so.customer_entity_id WHERE so.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'أمر البيع غير موجود');
  const lines = await fetchOrderLines(pool, id);
  const attachments = await getAttachments(pool, 'sales_order', id);
  res.json({ ...rows[0], lines, attachments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, orderDate, expectedDeliveryDate, warehouseId, reserveStock, note, lines } = req.body;
  if (!customerEntityId) throw new ApiError(400, 'العميل مطلوب');
  if (!orderDate) throw new ApiError(400, 'تاريخ الأمر مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل');
  if (reserveStock && !warehouseId) throw new ApiError(400, 'حجز المخزون يتطلب تحديد المستودع');
  const result = await withTransaction(async (client) => {
    const { rows: custRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1', [customerEntityId]);
    if (!custRows[0]) throw new ApiError(404, 'العميل غير موجود');
    const number = await nextDocNumber(client, { name: 'sales_order', date: orderDate, prefix: 'SO' });
    const { rows } = await client.query(
      `INSERT INTO sales_orders (number, customer_entity_id, order_date, expected_delivery_date, warehouse_id, reserve_stock, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [number, customerEntityId, orderDate, expectedDeliveryDate || null, warehouseId || null, !!reserveStock, note || null, req.user.id]
    );
    const order = rows[0];
    await insertOrderLines(client, order.id, lines);
    await recovery.logSecurityEvent(client, { eventType: 'sales_order_created', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر بيع "${number}"` });
    return order;
  });
  res.status(201).json(result);
}));

router.post('/:id/approve', approverOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE sales_orders SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = $2 AND status = 'draft' RETURNING *`, [req.user.id, id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن الاعتماد إلا من حالة مسودة');
    const order = rows[0];
    // reserve_stock (Phase 1 of the sales cycle) was disclosed as informational-only; this is
    // where it becomes real: approving a reserve_stock order actually withholds the qty via
    // stock_reservations (common-foundations Phase 2), one reservation per stock-tracked line,
    // held for this exact customer+warehouse. invoicing this same order later (see
    // salesInvoices.js's from-order handler, which reuses this exact customer_entity_id and
    // warehouse_id) fulfills it automatically through performCheckout's own
    // consumeReservationForSale call — no separate "release on invoice" step needed here.
    if (order.reserve_stock) {
      if (!order.warehouse_id) throw new ApiError(400, 'لا يمكن حجز المخزون بلا تحديد مستودع لأمر البيع');
      const { rows: tracked } = await client.query(
        `SELECT l.item_id, l.qty FROM sales_order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1 AND i.is_stock_tracked`,
        [id]
      );
      const { rows: companyRows } = await client.query('SELECT reservation_default_hold_hours FROM companies ORDER BY created_at LIMIT 1');
      for (const l of tracked) {
        await createReservation(client, {
          itemId: l.item_id, warehouseId: order.warehouse_id, qty: Number(l.qty), heldForEntityId: order.customer_entity_id,
          sourceType: 'sales_order', sourceId: order.id,
          holdHours: companyRows[0]?.reservation_default_hold_hours, createdBy: req.user.id,
        });
      }
    }
    await recovery.logSecurityEvent(client, { eventType: 'sales_order_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد أمر بيع "${order.number}"` });
    return order;
  });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(`UPDATE sales_orders SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status IN ('draft','approved') RETURNING *`, [id]);
    if (!rows[0]) throw new ApiError(409, 'لا يمكن إلغاء أمر بيع له فواتير مرتبطة');
    if (rows[0].reserve_stock) await releaseReservationsBySource(client, 'sales_order', id, 'released');
    await recovery.logSecurityEvent(client, { eventType: 'sales_order_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء أمر بيع "${rows[0].number}"` });
    return rows[0];
  });
  res.json(result);
}));

/** Chaining (common-foundations Phase 3): for whichever order lines need production/assembly/
 * service rather than being fulfilled straight from stock (i.e. have an active BOM), create a
 * work order per such line, referencing this order (ref_type='sales_order'). Completing those
 * work orders puts the produced qty into the order's own warehouse, after which invoicing the
 * order (salesInvoices.js's existing from-order flow) works exactly as it already does — no
 * change needed there. Lines whose item has no BOM (sold straight from stock) are skipped. */
router.post('/:id/create-work-orders', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { lineIds, dueDate } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query('SELECT * FROM sales_orders WHERE id = $1', [id]);
    const order = orderRows[0];
    if (!order) throw new ApiError(404, 'أمر البيع غير موجود');
    if (!order.warehouse_id) throw new ApiError(400, 'أمر البيع بلا مستودع محدَّد — لا يمكن إنشاء أوامر عمل منه');
    const { rows: lines } = await client.query(
      `SELECT l.* FROM sales_order_lines l WHERE l.order_id = $1 ${Array.isArray(lineIds) && lineIds.length ? 'AND l.id = ANY($2::uuid[])' : ''}`,
      Array.isArray(lineIds) && lineIds.length ? [id, lineIds] : [id]
    );
    const created = [];
    for (const line of lines) {
      const remaining = Number(line.qty) - Number(line.invoiced_qty);
      if (remaining <= 0) continue;
      const { rows: bomRows } = await client.query(
        `SELECT id FROM boms WHERE output_item_id = $1 AND is_active ORDER BY created_at DESC LIMIT 1`, [line.item_id]
      );
      const bom = bomRows[0];
      if (!bom) continue; // sold straight from stock — nothing to produce
      const workOrder = await createWorkOrder(client, {
        kind: 'sales_order_production', refType: 'sales_order', refId: order.id, customerEntityId: order.customer_entity_id,
        bomId: bom.id, outputItemId: line.item_id, plannedQty: remaining,
        sourceWarehouseId: order.warehouse_id, targetWarehouseId: order.warehouse_id,
        dueDate: dueDate || order.expected_delivery_date, note: `من أمر البيع ${order.number}`, createdBy: req.user.id,
      });
      created.push(workOrder);
    }
    if (created.length === 0) throw new ApiError(400, 'لا توجد بنود تحتاج إنتاجاً (كلها تُباع مباشرة من المخزون أو لا يوجد متبقٍّ لفوترته)');
    return created;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'work_orders_created_from_sales_order', userId: req.user.id, email: req.user.username, detail: `إنشاء ${result.length} أمر عمل من أمر بيع` });
  res.status(201).json(result);
}));

mountAttachmentRoutes(router, '', 'sales_order', staff);

module.exports = router;
