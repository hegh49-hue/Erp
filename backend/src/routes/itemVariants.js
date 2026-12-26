// جداول المقاسات وتوليد المتغيّرات بالجملة + مصفوفة لون×مقاس — طلب E (ملابس وأحذية وشماغات)،
// المرحلة 1. انظر services/itemVariants.js لتفصيل إعادة الاستخدام (رابط parent_item_id
// والحقول المخصصة الموجودان أصلاً منذ migration 035، أول استخدام فعلي لهما هنا).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { generateVariants, getVariantMatrix } = require('../services/itemVariants');
const recovery = require('../services/recovery');

const router = express.Router();
const adminOnly = requireRole('admin');

router.get('/size-charts', asyncHandler(async (req, res) => {
  const { rows: charts } = await pool.query('SELECT * FROM size_charts WHERE is_active ORDER BY name');
  const { rows: values } = await pool.query('SELECT * FROM size_chart_values ORDER BY sort_order, value');
  const byChart = new Map();
  for (const v of values) { if (!byChart.has(v.size_chart_id)) byChart.set(v.size_chart_id, []); byChart.get(v.size_chart_id).push(v); }
  res.json(charts.map((c) => ({ ...c, values: byChart.get(c.id) || [] })));
}));

router.post('/size-charts', adminOnly, asyncHandler(async (req, res) => {
  const { name, note, values } = req.body;
  if (!name) throw new ApiError(400, 'اسم جدول المقاسات مطلوب');
  if (!Array.isArray(values) || values.length === 0) throw new ApiError(400, 'أضف مقاساً واحداً على الأقل');
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('INSERT INTO size_charts (name, note) VALUES ($1,$2) RETURNING *', [name, note || null]);
    const chart = rows[0];
    const createdValues = [];
    for (let i = 0; i < values.length; i++) {
      const v = String(values[i]).trim();
      if (!v) continue;
      const { rows: vRows } = await client.query(
        'INSERT INTO size_chart_values (size_chart_id, value, sort_order) VALUES ($1,$2,$3) RETURNING *', [chart.id, v, i]
      );
      createdValues.push(vRows[0]);
    }
    return { ...chart, values: createdValues };
  });
  res.status(201).json(result);
}));

router.put('/size-charts/:id', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { name, note, values, isActive } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM size_charts WHERE id = $1', [id]);
    if (!rows[0]) throw new ApiError(404, 'جدول المقاسات غير موجود');
    const { rows: updated } = await client.query(
      'UPDATE size_charts SET name = $1, note = $2, is_active = $3 WHERE id = $4 RETURNING *',
      [name || rows[0].name, note !== undefined ? (note || null) : rows[0].note, isActive !== false, id]
    );
    let createdValues = null;
    if (Array.isArray(values)) {
      await client.query('DELETE FROM size_chart_values WHERE size_chart_id = $1', [id]);
      createdValues = [];
      for (let i = 0; i < values.length; i++) {
        const v = String(values[i]).trim();
        if (!v) continue;
        const { rows: vRows } = await client.query(
          'INSERT INTO size_chart_values (size_chart_id, value, sort_order) VALUES ($1,$2,$3) RETURNING *', [id, v, i]
        );
        createdValues.push(vRows[0]);
      }
    }
    return { ...updated[0], values: createdValues };
  });
  res.json(result);
}));

router.post('/items/:id/generate-variants', adminOnly, asyncHandler(async (req, res) => {
  const { colors, sizeChartId } = req.body;
  const result = await withTransaction((client) => generateVariants(client, {
    parentItemId: req.params.id, colors, sizeChartId, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, {
    eventType: 'item_variants_generated', userId: req.user.id, email: req.user.username,
    detail: `توليد ${result.length} متغيّر للصنف ${req.params.id}`,
  });
  res.status(201).json(result);
}));

router.get('/items/:id/variant-matrix', asyncHandler(async (req, res) => {
  const matrix = await getVariantMatrix(pool, req.params.id, req.query.warehouseId || null);
  res.json(matrix);
}));

// الرصيد عبر كل الفروع (= المستودعات) لصنف واحد — يُستخدم في بطاقة الصنف وفي الكاشير للاطلاع
// على رصيد مقاس/متغيّر بفروع أخرى قبل تحويله أو إحالة الزبون إليه.
router.get('/items/:id/branch-balances', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT sb.warehouse_id, e.name AS warehouse_name, sb.qty, sb.avg_cost
     FROM stock_balances sb JOIN subledger_entities e ON e.id = sb.warehouse_id
     WHERE sb.item_id = $1 AND sb.qty <> 0 ORDER BY e.name`,
    [req.params.id]
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), avg_cost: Number(r.avg_cost) })));
}));

module.exports = router;
