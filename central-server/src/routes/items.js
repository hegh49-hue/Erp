const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

// Everyone (admin + reps) can browse the catalog — a rep needs it to build a sale.
router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM items WHERE is_active ORDER BY category, name');
  res.json(rows);
}));

router.post('/', requireRole('admin'), asyncHandler(async (req, res) => {
  const { sku, name, category, unit, price, distributorPrice, taxable } = req.body;
  if (!name) throw new ApiError(400, 'اسم الصنف مطلوب');
  const { rows } = await pool.query(
    `INSERT INTO items (sku, name, category, unit, price, distributor_price, taxable)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [sku || null, name, category || 'عام', unit || 'قطعة', Number(price) || 0, distributorPrice !== undefined && distributorPrice !== '' ? Number(distributorPrice) : null, taxable !== false]
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id', requireRole('admin'), asyncHandler(async (req, res) => {
  const { rows: existingRows } = await pool.query('SELECT * FROM items WHERE id = $1', [req.params.id]);
  if (!existingRows[0]) throw new ApiError(404, 'الصنف غير موجود');
  const e = existingRows[0];
  const { sku, name, category, unit, price, distributorPrice, taxable, isActive } = req.body;
  const { rows } = await pool.query(
    `UPDATE items SET sku=$1, name=$2, category=$3, unit=$4, price=$5, distributor_price=$6, taxable=$7, is_active=$8, updated_at=now()
     WHERE id=$9 RETURNING *`,
    [sku !== undefined ? sku : e.sku, name || e.name, category || e.category, unit || e.unit,
      price !== undefined ? Number(price) : e.price,
      distributorPrice !== undefined ? (distributorPrice === '' || distributorPrice === null ? null : Number(distributorPrice)) : e.distributor_price,
      taxable !== undefined ? !!taxable : e.taxable, isActive !== undefined ? !!isActive : e.is_active, req.params.id]
  );
  res.json(rows[0]);
}));

module.exports = router;
