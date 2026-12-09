const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { computeMaterialNeeds, convertBranchOrdersToProduction, finishProductionOrder } = require('../services/production');

const router = express.Router();
const adminOnly = requireRole('admin');

async function loadOrderOr404(client, id) {
  const { rows } = await client.query('SELECT * FROM production_orders WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'أمر إنتاج غير موجود');
  return rows[0];
}

async function linesWithSources(client, productionOrderId) {
  const { rows: lines } = await client.query(
    `SELECT pol.*, i.name AS item_name, i.unit AS item_unit
     FROM production_order_lines pol JOIN items i ON i.id = pol.item_id
     WHERE pol.production_order_id = $1 ORDER BY i.name`,
    [productionOrderId]
  );
  const lineIds = lines.map((l) => l.id);
  const { rows: sources } = lineIds.length
    ? await client.query(
        `SELECT pols.*, w.name AS branch_warehouse_name
         FROM production_order_line_sources pols
         JOIN branch_order_lines bol ON bol.id = pols.branch_order_line_id
         JOIN branch_orders bo ON bo.id = bol.branch_order_id
         JOIN subledger_entities w ON w.id = bo.warehouse_id
         WHERE pols.production_order_line_id = ANY($1::uuid[])`,
        [lineIds]
      )
    : { rows: [] };
  const byLine = new Map();
  for (const s of sources) {
    if (!byLine.has(s.production_order_line_id)) byLine.set(s.production_order_line_id, []);
    byLine.get(s.production_order_line_id).push(s);
  }
  return lines.map((l) => ({ ...l, sources: byLine.get(l.id) || [] }));
}

router.get('/', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { date } = req.query;
  const { rows } = await pool.query(
    `SELECT po.*, sw.name AS source_warehouse_name, tw.name AS target_warehouse_name
     FROM production_orders po
     JOIN subledger_entities sw ON sw.id = po.source_warehouse_id
     JOIN subledger_entities tw ON tw.id = po.target_warehouse_id
     WHERE ($1::date IS NULL OR po.order_date = $1)
     ORDER BY po.created_at DESC`,
    [date || null]
  );
  res.json(rows);
}));

router.get('/:id', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  const lines = await linesWithSources(pool, order.id);
  const materialNeeds = await computeMaterialNeeds(pool, {
    lines: lines.map((l) => ({ itemId: l.item_id, qty: Number(l.planned_qty) })),
    warehouseId: order.source_warehouse_id,
  });
  res.json({ ...order, lines, materialNeeds });
}));

router.post('/convert', adminOnly, asyncHandler(async (req, res) => {
  const { date, sourceWarehouseId, targetWarehouseId } = req.body;
  if (!date || !sourceWarehouseId || !targetWarehouseId) {
    throw new ApiError(400, 'التاريخ والمستودع المصدر (الخام) والمستودع الهدف (التام) مطلوبة');
  }
  const result = await withTransaction((client) => convertBranchOrdersToProduction(client, {
    date, sourceWarehouseId, targetWarehouseId, createdBy: req.user.id,
  }));
  const lines = await linesWithSources(pool, result.productionOrder.id);
  res.status(201).json({ ...result.productionOrder, lines, materialNeeds: result.materialNeeds });
}));

router.put('/:id/approve', adminOnly, asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  if (order.status !== 'draft') throw new ApiError(400, 'أمر الإنتاج ليس في حالة مسودة');
  const { rows } = await pool.query(
    `UPDATE production_orders SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = $2 RETURNING *`,
    [req.user.id, order.id]
  );
  res.json(rows[0]);
}));

router.put('/:id/start', adminOnly, asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  if (order.status !== 'approved') throw new ApiError(400, 'أمر الإنتاج يجب اعتماده أولاً');
  const { rows } = await pool.query(
    `UPDATE production_orders SET status = 'in_progress', started_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
    [order.id]
  );
  res.json(rows[0]);
}));

router.put('/:id/finish', adminOnly, asyncHandler(async (req, res) => {
  const { lines } = req.body;
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'أدخل الكمية المنتجة لكل صنف');
  const result = await withTransaction(async (client) => {
    const order = await loadOrderOr404(client, req.params.id);
    if (!['approved', 'in_progress'].includes(order.status)) {
      throw new ApiError(400, 'لا يمكن إنهاء أمر الإنتاج في هذه الحالة');
    }
    return finishProductionOrder(client, {
      productionOrder: order,
      lineResults: lines.map((l) => ({ lineId: l.lineId, producedQty: Number(l.producedQty) || 0, wasteQty: Number(l.wasteQty) || 0 })),
      createdBy: req.user.id,
    });
  });
  const order = await loadOrderOr404(pool, req.params.id);
  const finalLines = await linesWithSources(pool, order.id);
  res.json({ ...order, lines: finalLines, ...result });
}));

router.put('/:id/cancel', adminOnly, asyncHandler(async (req, res) => {
  const order = await loadOrderOr404(pool, req.params.id);
  if (!['draft', 'approved'].includes(order.status)) throw new ApiError(400, 'لا يمكن إلغاء أمر الإنتاج بعد بدء التشغيل');
  const { rows } = await pool.query(
    `UPDATE production_orders SET status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *`, [order.id]
  );
  res.json(rows[0]);
}));

module.exports = router;
