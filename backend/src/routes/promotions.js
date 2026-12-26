// العروض والخصومات — إدارة (طلب E، مرحلة 2). انظر services/promotions.js للتطبيق التلقائي
// عند الدفع؛ هذا الراوتر هو شاشة الإدارة (إنشاء/تعديل/إيقاف) فقط، admin-only.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
const adminOnly = requireRole('admin');

router.get('/', adminOnly, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM promotions ORDER BY created_at DESC');
  res.json(rows);
}));

function validatePromotionBody(body) {
  const { name, kind, scopeType, itemId, scopeValue, discountPercent, discountAmount, buyQty, fixedPrice } = body;
  if (!name || !String(name).trim()) throw new ApiError(400, 'اسم العرض مطلوب');
  if (!['percent_off', 'amount_off', 'buy_x_get_discount', 'fixed_price'].includes(kind)) throw new ApiError(400, 'نوع خصم غير صحيح');
  if (!['item', 'brand', 'season', 'department', 'all'].includes(scopeType)) throw new ApiError(400, 'نطاق غير صحيح');
  if (scopeType === 'item' && !itemId) throw new ApiError(400, 'يرجى اختيار الصنف');
  if (['brand', 'season', 'department'].includes(scopeType) && !scopeValue) throw new ApiError(400, 'يرجى إدخال قيمة النطاق');
  if (kind === 'percent_off' && !(Number(discountPercent) > 0)) throw new ApiError(400, 'نسبة الخصم يجب أن تكون أكبر من صفر');
  if (kind === 'amount_off' && !(Number(discountAmount) > 0)) throw new ApiError(400, 'مبلغ الخصم يجب أن يكون أكبر من صفر');
  if (kind === 'fixed_price' && !(Number(fixedPrice) >= 0)) throw new ApiError(400, 'السعر الثابت مطلوب');
  if (kind === 'buy_x_get_discount') {
    if (!(Number(buyQty) > 0)) throw new ApiError(400, 'الكمية المطلوبة للعرض يجب أن تكون أكبر من صفر');
    if (!(Number(discountPercent) > 0) && !(Number(discountAmount) > 0)) throw new ApiError(400, 'أدخل نسبة أو مبلغ الخصم');
  }
}

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  validatePromotionBody(req.body);
  const { name, kind, scopeType, itemId, scopeValue, discountPercent, discountAmount, buyQty, fixedPrice, startsAt, endsAt } = req.body;
  const { rows } = await pool.query(
    `INSERT INTO promotions (name, kind, scope_type, item_id, scope_value, discount_percent, discount_amount, buy_qty, fixed_price, starts_at, ends_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [name.trim(), kind, scopeType, scopeType === 'item' ? itemId : null, ['brand', 'season', 'department'].includes(scopeType) ? scopeValue : null,
      discountPercent || null, discountAmount || null, buyQty || null, fixedPrice != null ? fixedPrice : null, startsAt || null, endsAt || null, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

// تبديل تفعيل/إيقاف فقط — بلا حاجة لإعادة إرسال كل الحقول (نفس أسلوب PUT size-charts في
// مرحلة 1 لهذا الطلب).
router.put('/:id/toggle', adminOnly, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('UPDATE promotions SET is_active = $1 WHERE id = $2 RETURNING *', [!!req.body.isActive, req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'عرض غير موجود');
  res.json(rows[0]);
}));

router.put('/:id', adminOnly, asyncHandler(async (req, res) => {
  const { rows: existing } = await pool.query('SELECT * FROM promotions WHERE id = $1', [req.params.id]);
  if (!existing[0]) throw new ApiError(404, 'عرض غير موجود');
  validatePromotionBody(req.body);
  const { name, kind, scopeType, itemId, scopeValue, discountPercent, discountAmount, buyQty, fixedPrice, startsAt, endsAt, isActive } = req.body;
  const { rows } = await pool.query(
    `UPDATE promotions SET name=$1, kind=$2, scope_type=$3, item_id=$4, scope_value=$5, discount_percent=$6, discount_amount=$7,
       buy_qty=$8, fixed_price=$9, starts_at=$10, ends_at=$11, is_active=$12 WHERE id=$13 RETURNING *`,
    [name.trim(), kind, scopeType, scopeType === 'item' ? itemId : null, ['brand', 'season', 'department'].includes(scopeType) ? scopeValue : null,
      discountPercent || null, discountAmount || null, buyQty || null, fixedPrice != null ? fixedPrice : null, startsAt || null, endsAt || null,
      isActive !== false, req.params.id]
  );
  res.json(rows[0]);
}));

router.delete('/:id', adminOnly, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM promotions WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

module.exports = router;
