const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
const adminOrAccountant = requireRole('admin', 'accountant');

// A branch user is any user whose branch_warehouse_id is set (see migration 019); admins may
// act for any branch by passing warehouseId explicitly.
function resolveWarehouseId(req, bodyWarehouseId) {
  if (req.user.role === 'admin' && bodyWarehouseId) return bodyWarehouseId;
  if (req.user.branchWarehouseId) return req.user.branchWarehouseId;
  throw new ApiError(400, 'هذا المستخدم غير مرتبط بفرع (مستودع) — يرجى ربطه من شاشة المستخدمين');
}

async function loadOrderOr404(client, id) {
  const { rows } = await client.query('SELECT * FROM branch_orders WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'طلبية غير موجودة');
  return rows[0];
}

function assertCanView(req, order) {
  if (req.user.role === 'admin' || req.user.role === 'accountant') return;
  if (order.warehouse_id !== req.user.branchWarehouseId) throw new ApiError(403, 'لا تملك صلاحية الوصول لهذه الطلبية');
}

function assertCanEdit(req, order) {
  assertCanView(req, order);
  if (req.user.role === 'admin') return; // "إلا بصلاحية" — admin can always edit/reopen.
  if (!['draft', 'submitted'].includes(order.status)) {
    throw new ApiError(403, 'لا يمكن تعديل الطلبية بعد اعتمادها');
  }
}

async function withLines(rowsOrOrder) {
  if (rowsOrOrder === null) return null;
  const orders = Array.isArray(rowsOrOrder) ? rowsOrOrder : [rowsOrOrder];
  if (orders.length === 0) return Array.isArray(rowsOrOrder) ? [] : null;
  const ids = orders.map((o) => o.id);
  const { rows: lines } = await pool.query(
    `SELECT bol.*, i.name AS item_name, i.unit AS item_unit
     FROM branch_order_lines bol JOIN items i ON i.id = bol.item_id
     WHERE bol.branch_order_id = ANY($1::uuid[]) ORDER BY i.name`,
    [ids]
  );
  const byOrder = new Map();
  for (const l of lines) {
    if (!byOrder.has(l.branch_order_id)) byOrder.set(l.branch_order_id, []);
    byOrder.get(l.branch_order_id).push(l);
  }
  const withL = orders.map((o) => ({ ...o, lines: byOrder.get(o.id) || [] }));
  return Array.isArray(rowsOrOrder) ? withL : withL[0];
}

// ---------- Branch's own order ----------
router.get('/mine', asyncHandler(async (req, res) => {
  const { date } = req.query;
  if (!date) throw new ApiError(400, 'التاريخ مطلوب');
  const warehouseId = resolveWarehouseId(req, req.query.warehouseId);
  const { rows } = await pool.query(
    'SELECT * FROM branch_orders WHERE warehouse_id = $1 AND order_date = $2', [warehouseId, date]
  );
  res.json(await withLines(rows[0] || null));
}));

router.post('/', asyncHandler(async (req, res) => {
  const { date, requestedDeliveryAt, note, warehouseId: bodyWarehouseId } = req.body;
  if (!date) throw new ApiError(400, 'التاريخ مطلوب');
  const warehouseId = resolveWarehouseId(req, bodyWarehouseId);
  try {
    const { rows } = await pool.query(
      `INSERT INTO branch_orders (warehouse_id, order_date, requested_delivery_at, note, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [warehouseId, date, requestedDeliveryAt || null, note || null, req.user.id]
    );
    res.status(201).json(await withLines(rows[0]));
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'توجد طلبية مسجّلة مسبقاً لهذا الفرع في هذا التاريخ');
    throw err;
  }
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanView(req, order);
  res.json(await withLines(order));
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanEdit(req, order);
  const { requestedDeliveryAt, note } = req.body;
  const { rows } = await pool.query(
    `UPDATE branch_orders SET requested_delivery_at = $1, note = $2, updated_at = now() WHERE id = $3 RETURNING *`,
    [requestedDeliveryAt !== undefined ? requestedDeliveryAt : order.requested_delivery_at,
      note !== undefined ? note : order.note, order.id]
  );
  res.json(await withLines(rows[0]));
}));

router.post('/:id/lines', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanEdit(req, order);
  const { itemId, qty, note } = req.body;
  const qtyNum = Number(qty);
  if (!itemId || !(qtyNum > 0)) throw new ApiError(400, 'الصنف والكمية مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO branch_order_lines (branch_order_id, item_id, qty_requested, note)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (branch_order_id, item_id) DO UPDATE SET qty_requested = $3, note = $4, rejected = false, reject_reason = NULL
     RETURNING *`,
    [order.id, itemId, qtyNum, note || null]
  );
  res.status(201).json(rows[0]);
}));

router.delete('/:id/lines/:lineId', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanEdit(req, order);
  await pool.query('DELETE FROM branch_order_lines WHERE id = $1 AND branch_order_id = $2', [req.params.lineId, order.id]);
  res.status(204).send();
}));

router.post('/:id/submit', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanEdit(req, order);
  if (order.status !== 'draft') throw new ApiError(400, 'الطلبية ليست في حالة مسودة');
  const { rows: lineCount } = await pool.query('SELECT COUNT(*) AS n FROM branch_order_lines WHERE branch_order_id = $1', [order.id]);
  if (Number(lineCount[0].n) === 0) throw new ApiError(400, 'أضف صنفاً واحداً على الأقل قبل الإرسال');
  const { rows } = await pool.query(
    `UPDATE branch_orders SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
    [order.id]
  );
  res.json(await withLines(rows[0]));
}));

router.post('/:id/cancel', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanEdit(req, order);
  if (!['draft', 'submitted', 'approved'].includes(order.status) && req.user.role !== 'admin') {
    throw new ApiError(400, 'لا يمكن إلغاء الطلبية في هذه المرحلة');
  }
  const { rows } = await pool.query(
    `UPDATE branch_orders SET status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *`, [order.id]
  );
  res.json(rows[0]);
}));

router.put('/:id/confirm-delivery', asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  assertCanView(req, order);
  if (order.status !== 'ready') throw new ApiError(400, 'الطلبية ليست جاهزة للتسليم بعد');
  const { rows } = await pool.query(
    `UPDATE branch_orders SET status = 'delivered', updated_at = now() WHERE id = $1 RETURNING *`, [order.id]
  );
  res.json(rows[0]);
}));

// ---------- Admin: all branches for a date ----------
router.get('/', adminOrAccountant, asyncHandler(async (req, res) => {
  const { date } = req.query;
  if (!date) throw new ApiError(400, 'التاريخ مطلوب');
  const { rows } = await pool.query(
    `SELECT bo.*, w.name AS warehouse_name, w.code AS warehouse_code
     FROM branch_orders bo JOIN subledger_entities w ON w.id = bo.warehouse_id
     WHERE bo.order_date = $1 ORDER BY w.code`,
    [date]
  );
  res.json(await withLines(rows));
}));

router.get('/aggregate/by-date', adminOrAccountant, asyncHandler(async (req, res) => {
  const { date } = req.query;
  if (!date) throw new ApiError(400, 'التاريخ مطلوب');
  const { rows } = await pool.query(
    `SELECT bol.item_id, i.name AS item_name, i.unit AS item_unit,
            bo.warehouse_id, w.name AS warehouse_name,
            bol.qty_requested, bol.qty_approved, bol.rejected, bol.reject_reason, bol.id AS line_id, bo.id AS branch_order_id, bo.status AS order_status
     FROM branch_order_lines bol
     JOIN branch_orders bo ON bo.id = bol.branch_order_id
     JOIN items i ON i.id = bol.item_id
     JOIN subledger_entities w ON w.id = bo.warehouse_id
     WHERE bo.order_date = $1 AND bo.status != 'cancelled'
     ORDER BY i.name, w.code`,
    [date]
  );
  const byItem = new Map();
  for (const r of rows) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, { itemId: r.item_id, itemName: r.item_name, unit: r.item_unit, totalRequested: 0, totalApproved: 0, branches: [] });
    const g = byItem.get(r.item_id);
    const effective = r.rejected ? 0 : Number(r.qty_approved ?? r.qty_requested);
    g.totalRequested += Number(r.qty_requested);
    g.totalApproved += effective;
    g.branches.push({
      lineId: r.line_id, branchOrderId: r.branch_order_id, warehouseId: r.warehouse_id, warehouseName: r.warehouse_name,
      qtyRequested: Number(r.qty_requested), qtyApproved: r.qty_approved === null ? null : Number(r.qty_approved),
      rejected: r.rejected, rejectReason: r.reject_reason, orderStatus: r.order_status,
    });
  }
  res.json([...byItem.values()].sort((a, b) => a.itemName.localeCompare(b.itemName, 'ar')));
}));

router.put('/lines/:lineId/review', adminOrAccountant, asyncHandler(async (req, res) => {
  const { qtyApproved, rejected, rejectReason } = req.body;
  if (rejected && !rejectReason) throw new ApiError(400, 'سبب الرفض مطلوب');
  const { rows } = await pool.query(
    `UPDATE branch_order_lines SET qty_approved = $1, rejected = $2, reject_reason = $3 WHERE id = $4 RETURNING *`,
    [qtyApproved === undefined || qtyApproved === null ? null : Number(qtyApproved), !!rejected, rejected ? rejectReason : null, req.params.lineId]
  );
  if (!rows[0]) throw new ApiError(404, 'سطر غير موجود');
  res.json(rows[0]);
}));

router.post('/approve-day', requireRole('admin'), asyncHandler(async (req, res) => {
  const { date } = req.body;
  if (!date) throw new ApiError(400, 'التاريخ مطلوب');
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM branch_orders WHERE order_date = $1 AND status = 'submitted'`, [date]
    );
    if (rows.length === 0) throw new ApiError(400, 'لا توجد طلبيات مُرسلة لهذا اليوم');
    const ids = rows.map((r) => r.id);
    await client.query(
      `UPDATE branch_orders SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = ANY($2::uuid[])`,
      [req.user.id, ids]
    );
    return { approvedCount: ids.length };
  });
  res.json(result);
}));

module.exports = router;
