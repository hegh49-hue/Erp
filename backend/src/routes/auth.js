const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const recovery = require('../services/recovery');

const router = express.Router();

function validateNewPassword(newPassword, confirmPassword) {
  if (!newPassword || newPassword !== confirmPassword) throw new ApiError(400, 'كلمة المرور الجديدة غير مطابقة للتأكيد');
  if (newPassword.length < 8) throw new ApiError(400, 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
}

/** Admin accounts only, found by email — cashier/accountant password resets already go
 * through an admin via Users, so self-service recovery is deliberately scoped to admins
 * (the account this whole feature exists to protect against being the only way in). */
async function findRecoverableAdmin(email) {
  const { rows } = await pool.query("SELECT * FROM users WHERE email = $1 AND role = 'admin' AND is_active", [email]);
  return rows[0] || null;
}

router.post('/login', asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) throw new ApiError(400, 'البريد وكلمة المرور مطلوبان');
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1 AND is_active', [email]);
  const user = rows[0];
  if (!user) throw new ApiError(401, 'بيانات الدخول غير صحيحة');
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) throw new ApiError(401, 'بيانات الدخول غير صحيحة');
  const token = jwt.sign(
    { id: user.id, email: user.email, fullName: user.full_name, role: user.role, cashierEntityId: user.cashier_entity_id, branchWarehouseId: user.branch_warehouse_id },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );
  res.json({ token, user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role, cashierEntityId: user.cashier_entity_id, branchWarehouseId: user.branch_warehouse_id } });
}));

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

router.put('/me', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newEmail, newPassword, confirmPassword } = req.body;
  if (!currentPassword) throw new ApiError(400, 'كلمة المرور الحالية مطلوبة');
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const user = rows[0];
  if (!user) throw new ApiError(404, 'المستخدم غير موجود');
  const ok = await bcrypt.compare(currentPassword, user.password_hash);
  if (!ok) throw new ApiError(403, 'كلمة المرور الحالية غير صحيحة');

  let passwordHash = user.password_hash;
  if (newPassword || confirmPassword) {
    if (newPassword !== confirmPassword) throw new ApiError(400, 'كلمة المرور الجديدة غير مطابقة للتأكيد');
    if (newPassword.length < 8) throw new ApiError(400, 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
    passwordHash = await bcrypt.hash(newPassword, 10);
  }
  const email = newEmail?.trim() || user.email;

  try {
    const { rows: updated } = await pool.query(
      'UPDATE users SET email = $1, password_hash = $2 WHERE id = $3 RETURNING id, email, full_name, role',
      [email, passwordHash, user.id]
    );
    res.json({ user: updated[0] });
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'البريد الإلكتروني مستخدم من حساب آخر');
    throw err;
  }
}));

// ---------- Admin password recovery ("نسيت كلمة المرور؟") ----------

router.get('/forgot-password/vendor-available', (req, res) => {
  res.json({ available: recovery.vendorRecoveryAvailable() });
});

// Step 1 of the normal flow: redeem the admin's own recovery code (shown once at setup,
// or whenever it was last regenerated) for a brand-new password. Generic error messages
// throughout — never reveal whether the email itself matched an account.
router.post('/forgot-password/reset-with-code', asyncHandler(async (req, res) => {
  const { email, code, newPassword, confirmPassword } = req.body;
  if (!email || !code) throw new ApiError(400, 'البريد ورمز الاسترداد مطلوبان');

  const user = await findRecoverableAdmin(email.trim());
  if (!user || !user.recovery_code_hash) {
    await recovery.logSecurityEvent(pool, { eventType: 'recovery_attempt_failed', email, detail: 'لا يوجد حساب أو رمز استرداد مطابق' });
    throw new ApiError(400, 'البريد أو رمز الاسترداد غير صحيح');
  }
  if (recovery.isLocked(user)) {
    throw new ApiError(429, `تم تعطيل الاسترداد مؤقتاً بسبب محاولات خاطئة متكررة — حاول مرة أخرى بعد ${recovery.LOCKOUT_MINUTES} دقيقة`);
  }

  const codeOk = await bcrypt.compare(String(code).trim(), user.recovery_code_hash);
  if (!codeOk) {
    const { locked } = await recovery.registerFailedAttempt(pool, user);
    await recovery.logSecurityEvent(pool, {
      eventType: locked ? 'recovery_locked' : 'recovery_attempt_failed', userId: user.id, email: user.email,
      detail: locked ? 'تم القفل المؤقت بعد تجاوز عدد المحاولات' : 'رمز استرداد خاطئ',
    });
    throw new ApiError(400, 'البريد أو رمز الاسترداد غير صحيح');
  }

  validateNewPassword(newPassword, confirmPassword);
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const newRecoveryCode = await withTransaction(async (client) => {
    await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, user.id]);
    const code2 = await recovery.generateAndStoreRecoveryCode(client, user.id);
    await recovery.logSecurityEvent(client, { eventType: 'recovery_attempt_success', userId: user.id, email: user.email, detail: 'إعادة تعيين كلمة المرور عبر رمز الاسترداد' });
    return code2;
  });
  res.json({ ok: true, newRecoveryCode });
}));

// "لا أملك الرمز" step 1: issue a single-use, 30-minute, device-bound challenge for the
// admin to send to the vendor. Requires a public key to actually have been configured —
// see tools/vendor-recovery-tool/README.md.
router.post('/forgot-password/vendor-challenge', asyncHandler(async (req, res) => {
  if (!recovery.vendorRecoveryAvailable()) throw new ApiError(400, 'ميزة فتح المورّد غير مفعّلة على هذا الإصدار من البرنامج');
  const { email } = req.body;
  if (!email) throw new ApiError(400, 'البريد الإلكتروني مطلوب');
  const user = await findRecoverableAdmin(email.trim());
  if (!user) throw new ApiError(400, 'البريد الإلكتروني غير صحيح');

  const { challenge, expiresAt } = await recovery.issueVendorChallenge(pool, user.id);
  await recovery.logSecurityEvent(pool, { eventType: 'vendor_challenge_issued', userId: user.id, email: user.email, detail: `صالح حتى ${expiresAt}` });
  res.json({ challenge, expiresAt });
}));

// "لا أملك الرمز" step 2: redeem the vendor's signed unlock code for a brand-new password.
router.post('/forgot-password/vendor-unlock', asyncHandler(async (req, res) => {
  const { unlockCode, newPassword, confirmPassword } = req.body;
  if (!unlockCode) throw new ApiError(400, 'رمز الفتح مطلوب');
  validateNewPassword(newPassword, confirmPassword);

  let userId;
  try {
    userId = await recovery.verifyVendorUnlockCode(pool, unlockCode);
  } catch (err) {
    await recovery.logSecurityEvent(pool, { eventType: 'vendor_unlock_failed', detail: err.message });
    throw err;
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  const newRecoveryCode = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT email FROM users WHERE id = $1', [userId]);
    await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
    const code2 = await recovery.generateAndStoreRecoveryCode(client, userId);
    await recovery.logSecurityEvent(client, { eventType: 'vendor_unlock_success', userId, email: rows[0]?.email, detail: 'إعادة تعيين كلمة المرور عبر فتح المورّد' });
    return code2;
  });
  res.json({ ok: true, newRecoveryCode });
}));

module.exports = router;
