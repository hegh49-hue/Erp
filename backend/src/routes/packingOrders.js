// أوامر إعادة التعبئة/الوزن — طلب D (خضار وفواكه وبهارات)، المرحلة 2. انظر
// services/packingOrders.js لتفصيل القرار المعماري (مظلة تتبّع رفيعة فوق عدة أوامر عمل حقيقية،
// كل بند بأمر عمله الخاص المُعتمَد تلقائياً — لا منطق تكلفة جديد هنا).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const po = require('../services/packingOrders');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

router.get('/', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.*, i.name AS source_item_name, w.name AS source_warehouse_name,
       (SELECT COUNT(*)::int FROM packing_order_lines l WHERE l.packing_order_id = p.id) AS line_count
     FROM packing_orders p JOIN items i ON i.id = p.source_item_id JOIN subledger_entities w ON w.id = p.source_warehouse_id
     ORDER BY p.created_at DESC LIMIT 500`
  );
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.*, i.name AS source_item_name, w.name AS source_warehouse_name
     FROM packing_orders p JOIN items i ON i.id = p.source_item_id JOIN subledger_entities w ON w.id = p.source_warehouse_id
     WHERE p.id = $1`,
    [req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'أمر التعبئة غير موجود');
  const { rows: lines } = await pool.query(
    `SELECT l.*, i.name AS output_item_name, b.name AS bom_name,
       wrk.status AS work_order_status, wrk.doc_no AS work_order_doc_no, wrk.planned_qty, wrk.produced_qty, wrk.waste_qty
     FROM packing_order_lines l
     JOIN items i ON i.id = l.output_item_id
     JOIN boms b ON b.id = l.bom_id
     LEFT JOIN work_orders wrk ON wrk.id = l.work_order_id
     WHERE l.packing_order_id = $1 ORDER BY l.created_at`,
    [req.params.id]
  );
  res.json({ ...rows[0], lines });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { sourceItemId, sourceWarehouseId, orderDate, note, lines } = req.body;
  const result = await withTransaction((client) => po.createPackingOrder(client, {
    sourceItemId, sourceWarehouseId, orderDate, note, lines, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'packing_order_created', userId: req.user.id, email: req.user.username, detail: `إنشاء أمر تعبئة "${result.doc_no}" بعدد ${result.lines.length} بند` });
  res.status(201).json(result);
}));

module.exports = router;
