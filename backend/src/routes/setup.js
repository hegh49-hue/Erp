const express = require('express');
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { DEFAULT_EMAIL, DEFAULT_PASSWORD } = require('../config/defaultAdmin');
const recovery = require('../services/recovery');

const router = express.Router();

// True only while the admin account scripts/seed.js created still has its exact
// factory email+password — i.e. nobody has gone through setup (or changed the
// password the normal way) yet. Deliberately re-checked on every call rather than
// cached, so it can never be used to re-open setup after the buyer has moved on.
async function needsSetup() {
  const { rows } = await pool.query('SELECT * FROM users');
  if (rows.length !== 1) return false;
  const user = rows[0];
  if (user.email !== DEFAULT_EMAIL) return false;
  return bcrypt.compare(DEFAULT_PASSWORD, user.password_hash);
}

router.get('/status', asyncHandler(async (req, res) => {
  res.json({ needsSetup: await needsSetup() });
}));

router.post('/admin', asyncHandler(async (req, res) => {
  if (!(await needsSetup())) {
    throw new ApiError(409, 'الإعداد الأولي تم مسبقاً — استخدم شاشة تسجيل الدخول');
  }
  const { email, password } = req.body;
  if (!email || !password) throw new ApiError(400, 'البريد وكلمة المرور مطلوبان');
  if (password.length < 8) throw new ApiError(400, 'كلمة المرور يجب ألا تقل عن 8 أحرف');

  const hash = await bcrypt.hash(password, 10);
  try {
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        'UPDATE users SET email = $1, password_hash = $2 WHERE email = $3 RETURNING id, email, full_name, role',
        [email.trim(), hash, DEFAULT_EMAIL]
      );
      const user = rows[0];
      // The very first thing this installation's admin gets: their one-time recovery code
      // (point 1 of the password-recovery feature) — shown exactly once, by the setup
      // screen, with a print button and a "احفظه في مكان آمن" warning before continuing.
      const recoveryCode = await recovery.generateAndStoreRecoveryCode(client, user.id);
      await recovery.logSecurityEvent(client, { eventType: 'recovery_code_regenerated', userId: user.id, email: user.email, detail: 'إنشاء رمز استرداد عند الإعداد الأول' });
      return { user, recoveryCode };
    });
    res.json(result);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'البريد الإلكتروني مستخدم من حساب آخر');
    throw err;
  }
}));

module.exports = router;
