// قواعد عمولة البائعين — إدارة (طلب E، مرحلة 2؛ طلب G أضاف 'transaction_type' — migration 049؛
// طلب I أضاف 'staff' — migration 051). انظر services/commissions.js للتطبيق عند الدفع؛ هذا
// admin-only فقط. قاعدة واحدة عالمية (scope_type='global') وأي عدد من قواعد الأقسام
// (scope_type='department')، أنواع المعاملات (scope_type='transaction_type')، أو الموظفين
// (scope_type='staff'، scope_value = معرّف الموظف) — لا قيد فريد على القيمة هنا عمداً؛ لو
// تكررت قاعدتان لنفس القيمة services/commissions.js's resolveRule يختار أول تطابق
// (Array.find) فقط، فالمدير مسؤول عن عدم ترك أكثر من قاعدة نشطة لنفس القيمة تفادياً للالتباس
// — لا يستحق قيداً بنيوياً.
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
const adminOnly = requireRole('admin');

router.get('/', adminOnly, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM commission_rules ORDER BY created_at DESC');
  res.json(rows);
}));

function validate(body) {
  const { scopeType, scopeValue, ratePercent, fixedAmount } = body;
  if (!['global', 'department', 'transaction_type', 'staff'].includes(scopeType)) throw new ApiError(400, 'نطاق غير صحيح');
  if (scopeType === 'department' && !scopeValue) throw new ApiError(400, 'يرجى إدخال اسم القسم');
  if (scopeType === 'transaction_type' && !scopeValue) throw new ApiError(400, 'يرجى إدخال رمز نوع المعاملة/الخدمة');
  if (scopeType === 'staff' && !scopeValue) throw new ApiError(400, 'يرجى تحديد الموظف');
  if (!(Number(ratePercent) > 0) && !(Number(fixedAmount) > 0)) throw new ApiError(400, 'أدخل نسبة العمولة أو مبلغاً ثابتاً لكل وحدة');
}

router.post('/', adminOnly, asyncHandler(async (req, res) => {
  validate(req.body);
  const { scopeType, scopeValue, ratePercent, fixedAmount } = req.body;
  const { rows } = await pool.query(
    `INSERT INTO commission_rules (scope_type, scope_value, rate_percent, fixed_amount, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [scopeType, scopeType !== 'global' ? scopeValue : null, ratePercent || null, fixedAmount || null, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id/toggle', adminOnly, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('UPDATE commission_rules SET is_active = $1 WHERE id = $2 RETURNING *', [!!req.body.isActive, req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'قاعدة غير موجودة');
  res.json(rows[0]);
}));

router.delete('/:id', adminOnly, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM commission_rules WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

module.exports = router;
