// أوامر إعادة التعبئة/الوزن (طلب D، المرحلة 2) — تحويل صنف جملة (كيس بهارات 25كجم) إلى عدة
// أحجام معبّأة في حدث واحد. الشكل المعماري هنا هو عكس أمر العمل الاعتيادي تماماً (مدخل واحد
// -> عدة مخرجات مختلفة، لا مدخلات متعددة -> مخرج واحد)، فاتُّبع نفس نمط "أمر التجميع"
// (services/bulkOrders.js من مرحلة الأقمشة): مستند أب رفيع للتتبّع فقط + كل بند يُنشئ أمر عمل
// حقيقي خاص به (مُعتمَد تلقائياً فور الإنشاء، بلا خطوة اعتماد منفصلة — فهذا قرار داخلي محسوم
// مسبقاً، وليس عرضاً يحتاج موافقة لاحقة). الصرف الفعلي (صرف كمية من الصنف الجمعي) وإنهاء كل
// أمر عمل (توزيع الهالك/التكلفة على الكمية الجيدة المعبّأة) يتمّان بالكامل عبر محرك أمر العمل
// العام الموجود أصلاً وشاشته — لا منطق تكلفة جديد هنا إطلاقاً، هذا المستند مجرد مظلة تتبّع.
const { ApiError } = require('../middleware/asyncHandler');
const { nextDocNumber } = require('./docNumbering');
const wo = require('./workOrders');

async function createPackingOrder(client, { sourceItemId, sourceWarehouseId, orderDate, note, lines, createdBy }) {
  if (!sourceItemId || !sourceWarehouseId) throw new ApiError(400, 'الصنف الجملة والمستودع مطلوبان');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'يجب إضافة بند تعبئة واحد على الأقل');
  const date = orderDate || new Date().toISOString().slice(0, 10);
  const docNo = await nextDocNumber(client, { name: 'packing_order', date, prefix: 'PACK' });
  const { rows } = await client.query(
    `INSERT INTO packing_orders (doc_no, source_item_id, source_warehouse_id, order_date, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [docNo, sourceItemId, sourceWarehouseId, date, note || null, createdBy || null]
  );
  const order = rows[0];
  const createdLines = [];
  for (const l of lines) {
    if (!l.outputItemId || !l.bomId || !(Number(l.plannedQty) > 0)) continue;
    const { rows: bomRows } = await client.query('SELECT * FROM boms WHERE id = $1', [l.bomId]);
    if (!bomRows[0]) throw new ApiError(404, 'الوصفة (BOM) غير موجودة');
    if (bomRows[0].output_item_id !== l.outputItemId) throw new ApiError(400, 'الوصفة المختارة لا تخص الصنف المعبّأ المحدَّد');
    const { rows: componentRows } = await client.query('SELECT component_item_id FROM bom_lines WHERE bom_id = $1', [l.bomId]);
    if (!componentRows.some((c) => c.component_item_id === sourceItemId)) {
      throw new ApiError(400, 'الوصفة المختارة لا تستهلك الصنف الجملة المحدَّد لهذا الأمر');
    }
    const { rows: lineRows } = await client.query(
      `INSERT INTO packing_order_lines (packing_order_id, output_item_id, bom_id, planned_qty) VALUES ($1,$2,$3,$4) RETURNING *`,
      [order.id, l.outputItemId, l.bomId, l.plannedQty]
    );
    const line = lineRows[0];
    const workOrder = await wo.createWorkOrder(client, {
      kind: 'production', refType: 'packing_order_line', refId: line.id,
      bomId: l.bomId, outputItemId: l.outputItemId, plannedQty: l.plannedQty,
      sourceWarehouseId, targetWarehouseId: sourceWarehouseId, note: `تعبئة من ${docNo}`, createdBy,
    });
    await wo.approveWorkOrder(client, workOrder.id, createdBy);
    await client.query('UPDATE packing_order_lines SET work_order_id = $1 WHERE id = $2', [workOrder.id, line.id]);
    createdLines.push({ ...line, work_order_id: workOrder.id, work_order_doc_no: workOrder.doc_no });
  }
  if (createdLines.length === 0) throw new ApiError(400, 'لا توجد بنود صالحة لإنشاء أوامر تعبئة');
  return { ...order, lines: createdLines };
}

module.exports = { createPackingOrder };
