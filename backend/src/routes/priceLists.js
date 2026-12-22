const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { bulkUpdatePrices, logPriceChange } = require('../services/priceLists');
const recovery = require('../services/recovery');

const router = express.Router();
const adminOnly = requireRole('admin');

router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM price_lists WHERE is_active ORDER BY is_default DESC, name');
  res.json(rows);
}));

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  const { name, kind } = req.body;
  if (!name) throw new ApiError(400, 'اسم قائمة الأسعار مطلوب');
  const { rows } = await pool.query(
    `INSERT INTO price_lists (name, kind) VALUES ($1,$2) RETURNING *`,
    [name, ['retail', 'wholesale', 'customer_specific', 'other'].includes(kind) ? kind : 'other']
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id', adminOnly, asyncHandler(async (req, res) => {
  const { name, isActive } = req.body;
  const { rows } = await pool.query('UPDATE price_lists SET name=$1, is_active=$2 WHERE id=$3 RETURNING *', [name, isActive !== false, req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'قائمة أسعار غير موجودة');
  res.json(rows[0]);
}));

router.get('/:id/items', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT pli.*, it.name AS item_name, it.sku, u.code AS unit_code, u.name_ar AS unit_name
     FROM price_list_items pli JOIN items it ON it.id = pli.item_id LEFT JOIN units u ON u.id = pli.unit_id
     WHERE pli.price_list_id = $1 ORDER BY it.name, pli.min_qty`,
    [req.params.id]
  );
  res.json(rows);
}));

router.put('/:id/items/:itemId', adminOnly, asyncHandler(async (req, res) => {
  const { unitId, minQty, price } = req.body;
  if (!(Number(price) >= 0)) throw new ApiError(400, 'السعر غير صحيح');
  const result = await withTransaction(async (client) => {
    const { rows: existing } = await client.query(
      'SELECT price FROM price_list_items WHERE price_list_id=$1 AND item_id=$2 AND (unit_id=$3 OR ($3 IS NULL AND unit_id IS NULL)) AND min_qty=$4',
      [req.params.id, req.params.itemId, unitId || null, Number(minQty) || 0]
    );
    const { rows } = await client.query(
      `INSERT INTO price_list_items (price_list_id, item_id, unit_id, min_qty, price) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (price_list_id, item_id, unit_id, min_qty) DO UPDATE SET price=$5 RETURNING *`,
      [req.params.id, req.params.itemId, unitId || null, Number(minQty) || 0, Number(price)]
    );
    await logPriceChange(client, {
      itemId: req.params.itemId, priceListId: req.params.id, unitId,
      oldPrice: existing[0]?.price ?? null, newPrice: Number(price), changedBy: req.user.id,
    });
    return rows[0];
  });
  res.json(result);
}));

router.delete('/:id/items/:priceListItemId', adminOnly, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM price_list_items WHERE id = $1 AND price_list_id = $2', [req.params.priceListItemId, req.params.id]);
  res.status(204).end();
}));

router.get('/:id/history', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT pcl.*, it.name AS item_name, u.name_ar AS unit_name, us.full_name AS changed_by_name
     FROM price_change_log pcl JOIN items it ON it.id = pcl.item_id
     LEFT JOIN units u ON u.id = pcl.unit_id LEFT JOIN users us ON us.id = pcl.changed_by
     WHERE pcl.price_list_id = $1 OR ($1 IS NULL AND pcl.price_list_id IS NULL)
     ORDER BY pcl.changed_at DESC LIMIT 500`,
    [req.params.id === 'base' ? null : req.params.id]
  );
  res.json(rows);
}));

/** Fast bulk price update across many items at once — mode: set | increase_pct | increase_amount.
 * priceListId: 'base' targets items.price directly instead of a price list. */
router.post('/bulk-update', adminOnly, asyncHandler(async (req, res) => {
  const { priceListId, itemIds, mode, value, unitId, note } = req.body;
  if (!Array.isArray(itemIds) || itemIds.length === 0) throw new ApiError(400, 'قائمة الأصناف مطلوبة');
  if (!['set', 'increase_pct', 'increase_amount'].includes(mode)) throw new ApiError(400, 'طريقة تحديث غير صحيحة');
  if (value == null || Number.isNaN(Number(value))) throw new ApiError(400, 'القيمة مطلوبة');
  const result = await withTransaction(async (client) => {
    const changes = await bulkUpdatePrices(client, {
      priceListId: priceListId === 'base' ? null : priceListId, itemIds, mode, value, unitId, changedBy: req.user.id, note,
    });
    await recovery.logSecurityEvent(client, {
      eventType: 'price_bulk_update', userId: req.user.id, email: req.user.username,
      detail: `تحديث جماعي للأسعار (${mode}, ${value}) — ${changes.length} صنف`,
    });
    return changes;
  });
  res.json({ updated: result });
}));

module.exports = router;
