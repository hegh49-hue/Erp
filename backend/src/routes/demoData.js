// طلب F: تحميل/حذف البيانات التجريبية — admin فقط دائماً (مُطبَّق هنا أيضاً لا فقط عبر mount في
// server.js، احتياطاً). كلا الفعلين يتطلبان تأكيداً صريحاً (confirm) في الجسم — لا تنفيذ بأول
// نقرة — ونسخة احتياطية إلزامية (services/demoData/demoDataService.js's backupFirst) قبل أي
// منهما، فشلها يُلغي العملية كاملة.
const express = require('express');
const { requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const demoDataService = require('../services/demoData/demoDataService');

const router = express.Router();
router.use(requireRole('admin'));

const AVAILABLE_TEMPLATES = ['retail', 'restaurant', 'apparel', 'produce', 'fabric_tailoring', 'govt_office'];

router.get('/status', asyncHandler(async (req, res) => {
  const { pool } = require('../db/pool');
  const [realData, counts] = await Promise.all([demoDataService.hasRealData(pool), demoDataService.countDemoRows(pool)]);
  res.json({ hasRealData: realData, demoCounts: counts, availableTemplates: AVAILABLE_TEMPLATES });
}));

router.post('/load', asyncHandler(async (req, res) => {
  const { templates, confirm, force } = req.body;
  if (!confirm) throw new ApiError(400, 'يتطلب تأكيداً صريحاً (confirm) — هذا الإجراء ينشئ بيانات حقيقية في قاعدة البيانات');
  const templateKeys = Array.isArray(templates) ? templates : [];
  const unknown = templateKeys.filter((k) => !AVAILABLE_TEMPLATES.includes(k));
  if (unknown.length > 0) throw new ApiError(400, `قوالب غير معروفة: ${unknown.join(', ')}`);
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const result = await demoDataService.loadDemoData({ user: req.user, token, templateKeys, force: !!force });
  res.json(result);
}));

router.post('/delete', asyncHandler(async (req, res) => {
  if (!req.body.confirm) throw new ApiError(400, 'يتطلب تأكيداً صريحاً (confirm) — هذا الإجراء يحذف كل البيانات التجريبية نهائياً');
  const result = await demoDataService.deleteDemoData(req.user);
  res.json(result);
}));

module.exports = router;
