const express = require('express');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const backup = require('../services/backup');

const router = express.Router();

router.get('/status', asyncHandler(async (req, res) => res.json(await backup.getStatus())));
router.get('/log', asyncHandler(async (req, res) => res.json(await backup.getLog())));

router.post('/choose-folder', asyncHandler(async (req, res) => res.json(await backup.chooseFolder())));

router.post('/export', asyncHandler(async (req, res) => res.json(await backup.runManualExport({ createdBy: req.user.id }))));

// Two steps on purpose: validate() shows the admin exactly what was picked and whether it's
// restorable *before* asking for their password and committing to the irreversible swap.
router.post('/restore/validate', asyncHandler(async (req, res) => {
  const picked = await backup.pickRestoreFile();
  if (picked.cancelled) return res.json({ cancelled: true });
  const validation = backup.validateCandidateDb(picked.path);
  res.json({ path: picked.path, ...validation });
}));

router.post('/restore/confirm', asyncHandler(async (req, res) => {
  const { path: candidatePath, adminPassword } = req.body;
  if (!candidatePath) throw new ApiError(400, 'لم يتم اختيار ملف للاستعادة');
  if (!adminPassword) throw new ApiError(400, 'كلمة مرور المدير مطلوبة لتأكيد الاستعادة');
  await backup.runRestore({ candidatePath, userId: req.user.id, adminPassword });
  // runRestore() calls app.exit() on success — execution never actually reaches here.
  res.json({ ok: true });
}));

module.exports = router;
