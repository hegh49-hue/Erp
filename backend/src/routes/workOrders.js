// أمر العمل العام — common-foundations Phase 3. One generic document, labeled per activity
// template at the frontend (production order / tailoring order / service ticket / maintenance
// card — see services/workOrders.js's header note for the full design rationale).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, hasPermission } = require('../middleware/auth');
const wo = require('../services/workOrders');
const recovery = require('../services/recovery');
const { performCheckout } = require('../services/posCheckout');
const { settleAdvanceDeposit } = require('../services/deposits');
const { getAttachments } = require('../services/tailoringAttachments');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const approverOnly = requireRole('admin');

router.get('/stages', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM work_order_stages WHERE is_active ORDER BY sort_order');
  res.json(rows);
}));

router.post('/stages', approverOnly, asyncHandler(async (req, res) => {
  const { code, label, sortOrder } = req.body;
  if (!code || !label) throw new ApiError(400, 'الرمز والاسم مطلوبان');
  const { rows } = await pool.query(
    'INSERT INTO work_order_stages (code, label, sort_order) VALUES ($1,$2,$3) RETURNING *',
    [code, label, Number(sortOrder) || 0]
  );
  res.status(201).json(rows[0]);
}));

router.put('/stages/:id', approverOnly, asyncHandler(async (req, res) => {
  const { label, sortOrder, isActive } = req.body;
  const { rows } = await pool.query(
    'UPDATE work_order_stages SET label=$1, sort_order=$2, is_active=$3 WHERE id=$4 RETURNING *',
    [label, Number(sortOrder) || 0, isActive !== false, req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'مرحلة غير موجودة');
  res.json(rows[0]);
}));

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, stageId, kind, refType, refId } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND w.status = $${params.length}`; }
  if (stageId) { params.push(stageId); where += ` AND w.current_stage_id = $${params.length}`; }
  if (kind) { params.push(kind); where += ` AND w.kind = $${params.length}`; }
  if (refType) { params.push(refType); where += ` AND w.ref_type = $${params.length}`; }
  if (refId) { params.push(refId); where += ` AND w.ref_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT w.*, i.name AS output_item_name, s.label AS stage_label, s.code AS stage_code, c.name AS customer_name
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE ${where} ORDER BY w.created_at DESC LIMIT 500`,
    params
  );
  const today = new Date().toISOString().slice(0, 10);
  res.json(rows.map((r) => ({ ...r, isOverdue: !!(r.due_date && r.due_date < today && !['completed', 'cancelled'].includes(r.status)) })));
}));

/** Tracking board: every open work order grouped by its current stage — reusable as-is by any
 * future sector (tailoring orders, service tickets, government-office transaction files). */
router.get('/board', staff, asyncHandler(async (req, res) => {
  const { rows: stages } = await pool.query('SELECT * FROM work_order_stages WHERE is_active ORDER BY sort_order');
  const { rows: orders } = await pool.query(
    `SELECT w.*, i.name AS output_item_name, c.name AS customer_name
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     WHERE w.status IN ('approved','in_progress') ORDER BY COALESCE(w.occasion_date, w.due_date) IS NULL, COALESCE(w.occasion_date, w.due_date)`
  );
  const today = new Date().toISOString().slice(0, 10);
  const byStage = new Map(stages.map((s) => [s.id, { stage: s, orders: [] }]));
  for (const o of orders) {
    const bucket = byStage.get(o.current_stage_id);
    const entry = { ...o, isOverdue: !!(o.due_date && o.due_date < today) };
    if (bucket) bucket.orders.push(entry);
  }
  res.json([...byStage.values()]);
}));

/** Overdue + "ready" (current stage code = 'ready') open work-order counts — fabric/tailoring
 * Phase 2's in-system notification. No notification mechanism existed anywhere else in the
 * app except the pending-password-reset-request badge (routes/users.js's own
 * pending-count + settingsTree.js's refreshPendingResetRequestsBadge), so this mirrors that
 * exact pattern rather than building a general notification system. Registered BEFORE /:id
 * (same reasoning as routes/units.js's own comment on that exact ordering trap) so Express
 * doesn't try to match "alerts-count" as a work-order id. */
router.get('/alerts-count', staff, asyncHandler(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const { rows: companyRows } = await pool.query('SELECT tailoring_occasion_alert_days FROM companies ORDER BY created_at LIMIT 1');
  const occasionAlertDays = Number(companyRows[0]?.tailoring_occasion_alert_days) || 3;
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE w.due_date < $1 AND w.status NOT IN ('completed','cancelled')) AS overdue,
       COUNT(*) FILTER (WHERE s.code = 'ready' AND w.status NOT IN ('completed','cancelled')) AS ready,
       COUNT(*) FILTER (WHERE w.occasion_date IS NOT NULL AND w.occasion_date >= $1 AND julianday(w.occasion_date) - julianday($1) <= $2
                        AND s.code NOT IN ('ready','delivered') AND w.status NOT IN ('completed','cancelled')) AS occasion_approaching
     FROM work_orders w LEFT JOIN work_order_stages s ON s.id = w.current_stage_id`,
    [today, occasionAlertDays]
  );
  res.json({
    overdue: Number(rows[0].overdue) || 0, ready: Number(rows[0].ready) || 0,
    occasionApproaching: Number(rows[0].occasion_approaching) || 0,
  });
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT w.*, i.name AS output_item_name, s.label AS stage_label, c.name AS customer_name
     FROM work_orders w LEFT JOIN items i ON i.id = w.output_item_id LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id WHERE w.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'أمر العمل غير موجود');
  const { rows: lines } = await pool.query(
    `SELECT l.*, i.name AS item_name, i.unit FROM work_order_lines l JOIN items i ON i.id = l.item_id WHERE l.work_order_id = $1`, [id]
  );
  const { rows: components } = await pool.query(
    `SELECT c.*, i.name AS item_name, i.unit FROM work_order_components c JOIN items i ON i.id = c.item_id WHERE c.work_order_id = $1 ORDER BY c.created_at`, [id]
  );
  const { rows: labor } = await pool.query(
    `SELECT l.*, e.name AS employee_name FROM work_order_labor l JOIN subledger_entities e ON e.id = l.employee_entity_id WHERE l.work_order_id = $1 ORDER BY l.created_at`, [id]
  );
  const { rows: stageLog } = await pool.query(
    `SELECT sl.*, s.label AS stage_label, u.full_name AS entered_by_name FROM work_order_stage_log sl JOIN work_order_stages s ON s.id = sl.stage_id
     LEFT JOIN users u ON u.id = sl.entered_by WHERE sl.work_order_id = $1 ORDER BY sl.entered_at`, [id]
  );
  const { rows: fabricBailments } = await pool.query('SELECT * FROM customer_fabric_bailments WHERE work_order_id = $1 ORDER BY received_at', [id]);
  const { rows: stageAssignments } = await pool.query(
    `SELECT a.*, s.label AS stage_label, e.name AS employee_name FROM work_order_stage_assignments a
     JOIN work_order_stages s ON s.id = a.stage_id JOIN subledger_entities e ON e.id = a.employee_entity_id
     WHERE a.work_order_id = $1 ORDER BY s.sort_order`, [id]
  );
  res.json({ ...rows[0], lines, components, labor, stageLog, fabricBailments, stageAssignments });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const {
    kind, refType, refId, customerEntityId, bomId, outputItemId, plannedQty, sourceWarehouseId, targetWarehouseId, dueDate, note, lines,
    occasionDate, urgency, isCustomerFabric, orderSubtype, referenceModel, customerFabric, stageAssignments,
  } = req.body;
  const result = await withTransaction(async (client) => {
    const workOrder = await wo.createWorkOrder(client, {
      kind, refType, refId, customerEntityId, bomId, outputItemId, plannedQty, sourceWarehouseId, targetWarehouseId, dueDate, note, lines, createdBy: req.user.id,
      occasionDate, urgency, isCustomerFabric, orderSubtype, referenceModel,
    });
    // قماش العميل (أمانة) — سطر واحد أو أكثر عند الإنشاء مباشرة، بلا أي صلة بالمخزون (انظر
    // تعليق الترحيل 041). اختياري: يمكن إضافته لاحقاً عبر /:id/fabric-bailments.
    if (isCustomerFabric && Array.isArray(customerFabric)) {
      for (const f of customerFabric) {
        if (!f.description || !(Number(f.qty) > 0)) continue;
        await client.query(
          `INSERT INTO customer_fabric_bailments (work_order_id, description, qty, unit, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
          [workOrder.id, f.description, f.qty, f.unit || null, f.note || null, req.user.id]
        );
      }
    }
    // عامل + أجر بالقطعة لكل مرحلة (اختياري عند الإنشاء) — نفس work_order_stage_assignments.
    if (Array.isArray(stageAssignments)) {
      for (const a of stageAssignments) {
        if (!a.stageId || !a.employeeEntityId) continue;
        await client.query(
          `INSERT INTO work_order_stage_assignments (work_order_id, stage_id, employee_entity_id, piece_rate) VALUES ($1,$2,$3,$4)`,
          [workOrder.id, a.stageId, a.employeeEntityId, Number(a.pieceRate) || 0]
        );
      }
    }
    return workOrder;
  });
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_created', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر عمل "${result.doc_no}"` });
  res.status(201).json(result);
}));

// قماش العميل (أمانة) — إضافة/إرجاع، لأمر تفصيل قائم مُعلَّم is_customer_fabric.
router.post('/:id/fabric-bailments', staff, asyncHandler(async (req, res) => {
  const { description, qty, unit, note } = req.body;
  if (!description || !(Number(qty) > 0)) throw new ApiError(400, 'الوصف والكمية مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO customer_fabric_bailments (work_order_id, description, qty, unit, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [req.params.id, description, qty, unit || null, note || null, req.user.id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'fabric_bailment_received', userId: req.user.id, email: req.user.username, detail: `استلام قماش عميل (أمانة) لأمر عمل` });
  res.status(201).json(rows[0]);
}));
router.get('/:id/fabric-bailments', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM customer_fabric_bailments WHERE work_order_id = $1 ORDER BY received_at', [req.params.id]);
  res.json(rows);
}));
router.post('/fabric-bailments/:bailmentId/return', staff, asyncHandler(async (req, res) => {
  const { returnedQty } = req.body;
  if (!(Number(returnedQty) >= 0)) throw new ApiError(400, 'الكمية المُرجَعة غير صحيحة');
  const { rows } = await pool.query(
    `UPDATE customer_fabric_bailments SET returned_qty = returned_qty + $1, returned_at = now() WHERE id = $2 RETURNING *`,
    [returnedQty, req.params.bailmentId]
  );
  if (!rows[0]) throw new ApiError(404, 'سجل الأمانة غير موجود');
  await recovery.logSecurityEvent(pool, { eventType: 'fabric_bailment_returned', userId: req.user.id, email: req.user.username, detail: `إرجاع قماش عميل (أمانة)` });
  res.json(rows[0]);
}));

// عامل + أجر بالقطعة لمرحلة على أمر قائم (طلب H) — يُستحَق الأجر تلقائياً عند الوصول الفعلي
// لتلك المرحلة عبر advanceStage الموجود أصلاً، لا عند الإنشاء.
router.put('/:id/stage-assignments', staff, asyncHandler(async (req, res) => {
  const { stageId, employeeEntityId, pieceRate } = req.body;
  if (!stageId || !employeeEntityId) throw new ApiError(400, 'المرحلة والعامل مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO work_order_stage_assignments (work_order_id, stage_id, employee_entity_id, piece_rate)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (work_order_id, stage_id) DO UPDATE SET employee_entity_id = $3, piece_rate = $4
     RETURNING *`,
    [req.params.id, stageId, employeeEntityId, Number(pieceRate) || 0]
  );
  res.json(rows[0]);
}));
router.get('/:id/stage-assignments', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT a.*, s.label AS stage_label, e.name AS employee_name FROM work_order_stage_assignments a
     JOIN work_order_stages s ON s.id = a.stage_id JOIN subledger_entities e ON e.id = a.employee_entity_id
     WHERE a.work_order_id = $1 ORDER BY s.sort_order`,
    [req.params.id]
  );
  res.json(rows);
}));

router.post('/:id/approve', approverOnly, asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => wo.approveWorkOrder(client, req.params.id, req.user.id));
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد أمر عمل "${result.doc_no}"` });
  res.json(result);
}));

router.post('/:id/advance-stage', staff, asyncHandler(async (req, res) => {
  const { stageId } = req.body;
  if (!stageId) throw new ApiError(400, 'المرحلة مطلوبة');
  const result = await withTransaction((client) => wo.advanceStage(client, req.params.id, stageId, req.user.id));
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_stage_advanced', userId: req.user.id, email: req.user.username, detail: `تحديث مرحلة أمر عمل "${result.doc_no}"` });
  res.json(result);
}));

router.post('/:id/consume', staff, asyncHandler(async (req, res) => {
  const { items, stageId } = req.body;
  if (!Array.isArray(items) || items.length === 0) throw new ApiError(400, 'لا توجد أصناف للصرف');
  const result = await withTransaction((client) => wo.consumeComponents(client, { workOrderId: req.params.id, items, stageId, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_components_consumed', userId: req.user.id, email: req.user.username, detail: `صرف مكوّنات بقيمة ${result.totalCost} لأمر عمل` });
  res.status(201).json(result);
}));

router.post('/:id/labor', staff, asyncHandler(async (req, res) => {
  const { employeeEntityId, stageId, label, hours, rate, amount } = req.body;
  const result = await withTransaction((client) => wo.recordLabor(client, {
    workOrderId: req.params.id, employeeEntityId, stageId, label, hours, rate, amount, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_labor_recorded', userId: req.user.id, email: req.user.username, detail: `تسجيل أجر ${result.amount} على أمر عمل` });
  res.status(201).json(result);
}));

router.post('/:id/complete', staff, asyncHandler(async (req, res) => {
  const { producedQty, wasteQty } = req.body;
  const result = await withTransaction((client) => wo.completeWorkOrder(client, { workOrderId: req.params.id, producedQty, wasteQty, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_completed', userId: req.user.id, email: req.user.username, detail: `إنهاء أمر عمل "${result.workOrder.doc_no}"` });
  res.json(result);
}));

router.post('/:id/cancel', staff, asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => wo.cancelWorkOrder(client, { workOrderId: req.params.id, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء أمر عمل "${result.doc_no}"` });
  res.json(result);
}));

/** Direct invoicing for a work order that has no backing sales order (a tailoring order sold
 * straight to a walk-in/retail customer) — reuses the exact same performCheckout() transaction
 * routes/salesInvoices.js's own from-order endpoint calls, just fed from the work order's
 * output item instead of an order's lines. Any open deposit against this work order
 * (common-foundations Phase 4, ref_type='work_order') is auto-settled the same way, and under
 * the exact same condition (credit_customer only — see salesInvoices.js's own comment on why a
 * cash/bank invoice never touched 1100 AR and so has nothing to settle a deposit against). */
router.post('/:id/invoice', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { cashierId, payMethod, payEntityId, payMethodLabel, unitPrice, qty, isFullTaxInvoice, extraItems } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM work_orders WHERE id = $1', [id]);
    const workOrder = rows[0];
    if (!workOrder) throw new ApiError(404, 'أمر العمل غير موجود');
    if (workOrder.status !== 'completed') throw new ApiError(409, 'يجب إنهاء أمر العمل أولاً قبل الفوترة');
    if (!workOrder.customer_entity_id) throw new ApiError(400, 'أمر العمل بلا عميل محدَّد');
    if (!workOrder.output_item_id) throw new ApiError(400, 'أمر العمل بلا صنف/خدمة ناتجة يمكن فوترتها');

    // بنود إضافية مستقلة (تطريز/تكسير/إكسسوارات...، كل منها بسعره وتكلفته الخاصين) — تُضاف
    // لفاتورة الأمر نفسها عبر مصفوفة items المتعددة التي يدعمها performCheckout أصلاً (ليست
    // مكوّناً يُحتسَب ضمن تكلفة WIP، بل صنف/خدمة منفصلة تُباع وتُفوتَر معه مباشرة).
    const items = [{ itemId: workOrder.output_item_id, qty: Number(qty) || Number(workOrder.produced_qty) || 1, unitPriceOverride: Number(unitPrice), taxableOverride: true }];
    if (Array.isArray(extraItems)) {
      for (const e of extraItems) {
        if (!e.itemId || !(Number(e.qty) > 0)) continue;
        items.push({ itemId: e.itemId, qty: Number(e.qty), unitPriceOverride: Number(e.unitPrice), taxableOverride: true });
      }
    }

    const invoice = await performCheckout(client, req.user, {
      cashierId, warehouseId: workOrder.target_warehouse_id || workOrder.source_warehouse_id,
      payMethod: payMethod || 'credit_customer', payEntityId, payMethodLabel,
      customerId: workOrder.customer_entity_id, isFullTaxInvoice,
      items,
      sourceWorkOrderId: id,
    });

    let depositSettlement = null;
    if ((payMethod || 'credit_customer') === 'credit_customer') {
      depositSettlement = await settleAdvanceDeposit(client, {
        refType: 'work_order', refId: id, invoiceId: invoice.id, invoiceTotal: invoice.total, createdBy: req.user.id,
      });
    }
    return { ...invoice, depositSettled: depositSettlement?.settledTotal || 0 };
  });
  await recovery.logSecurityEvent(pool, { eventType: 'work_order_invoiced', userId: req.user.id, email: req.user.username, detail: `فوترة أمر عمل مباشرة (${result.total})` });
  res.status(201).json(result);
}));

/** A تفصيل order's own attachments are customer reference photos/design notes — the same
 * privacy rule as measurement profiles applies (request H), but ONLY for that kind: a
 * production/bulk_tailoring work order's attachment (a supplier scan, a batch photo) isn't
 * customer-sensitive and must stay reachable by ordinary staff. Scoped by a DB lookup rather
 * than a blanket route-level gate, since the same generic attachment mechanism serves every
 * work-order kind across every sector. */
async function assertAttachmentAccess(req, workOrderId) {
  if (req.user.role === 'admin') return;
  const { rows } = await pool.query('SELECT kind FROM work_orders WHERE id = $1', [workOrderId]);
  if (rows[0]?.kind !== 'تفصيل') return;
  if (!(await hasPermission(pool, req.user, 'view_customer_measurements'))) {
    throw new ApiError(403, 'لا تملك صلاحية الوصول لمرفقات أمر التفصيل هذا');
  }
}

router.post('/:id/attachments', staff, asyncHandler(async (req, res) => {
  await assertAttachmentAccess(req, req.params.id);
  const { fileName, fileDataBase64 } = req.body;
  if (!fileName || !fileDataBase64) throw new ApiError(400, 'اسم الملف ومحتواه مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO tailoring_attachments (doc_type, doc_id, file_name, file_data, uploaded_by)
     VALUES ('work_order',$1,$2,$3,$4) RETURNING id, file_name, uploaded_at`,
    [req.params.id, fileName, fileDataBase64, req.user.id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'tailoring_attachment_added', userId: req.user.id, email: req.user.username, detail: `إضافة مرفق "${fileName}" (work_order)` });
  res.status(201).json(rows[0]);
}));
router.delete('/:id/attachments/:attachmentId', staff, asyncHandler(async (req, res) => {
  await assertAttachmentAccess(req, req.params.id);
  await pool.query('DELETE FROM tailoring_attachments WHERE id = $1 AND doc_type = $2 AND doc_id = $3', [req.params.attachmentId, 'work_order', req.params.id]);
  await recovery.logSecurityEvent(pool, { eventType: 'tailoring_attachment_removed', userId: req.user.id, email: req.user.username, detail: 'حذف مرفق (work_order)' });
  res.status(204).end();
}));
router.get('/:id/attachments', staff, asyncHandler(async (req, res) => {
  await assertAttachmentAccess(req, req.params.id);
  res.json(await getAttachments(pool, 'work_order', req.params.id));
}));

module.exports = router;
