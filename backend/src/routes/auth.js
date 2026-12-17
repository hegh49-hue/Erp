const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireAuth } = require('../middleware/auth');
const recovery = require('../services/recovery');
const { notifyAdminsOfResetRequest, sendMail, isSmtpConfigured } = require('../services/mailer');
const { appLog } = require('../services/appLog');
const crypto = require('crypto');

const router = express.Router();

function validateNewPassword(newPassword, confirmPassword) {
  if (!newPassword || newPassword !== confirmPassword) throw new ApiError(400, 'كلمة المرور الجديدة غير مطابقة للتأكيد');
  if (newPassword.length < 8) throw new ApiError(400, 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
}

function signToken(user) {
  return jwt.sign(
    {
      id: user.id, username: user.username, email: user.email, fullName: user.full_name, role: user.role,
      cashierEntityId: user.cashier_entity_id, branchWarehouseId: user.branch_warehouse_id,
      mustChangePassword: !!user.must_change_password, mustSetupIdentity: !!user.must_setup_identity,
      credentialsCustomized: !!user.credentials_customized,
    },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );
}
function userResponse(user) {
  return {
    id: user.id, username: user.username, email: user.email, phone: user.phone, fullName: user.full_name, role: user.role,
    cashierEntityId: user.cashier_entity_id, branchWarehouseId: user.branch_warehouse_id,
    mustChangePassword: !!user.must_change_password, mustSetupIdentity: !!user.must_setup_identity,
    credentialsCustomized: !!user.credentials_customized,
  };
}

/** Admin accounts only, found by username — cashier/accountant password resets go through an
 * admin-approved request instead (POST /forgot-password/request), so self-service recovery-code
 * recovery is deliberately scoped to admins (the account this feature protects access to). */
async function findRecoverableAdmin(username) {
  const { rows } = await pool.query("SELECT * FROM users WHERE username = $1 AND role = 'admin' AND is_active", [username]);
  return rows[0] || null;
}

router.post('/login', asyncHandler(async (req, res) => {
  const { username, password, branchWarehouseId, fiscalYearId } = req.body;
  if (!username || !password) {
    appLog('INFO', 'محاولة دخول فاشلة: اسم مستخدم أو كلمة مرور فارغة (فشل تحقق الشروط قبل أي بحث في القاعدة)');
    throw new ApiError(400, 'اسم المستخدم وكلمة المرور مطلوبان');
  }
  // Exact, case-sensitive match on the trimmed username — no minimum length anywhere in
  // this path (deliberately: the DEFAULT_ADMIN_ONE bootstrap identity is the single
  // character "1", see services/defaultAdminReset.js, and must never be rejected here).
  const { rows: allMatches } = await pool.query('SELECT * FROM users WHERE username = $1', [username.trim()]);
  const user = allMatches.find((u) => u.is_active);
  // The response to the client is always the same generic message either way (never reveal
  // whether a username exists) — this distinction is for main.log only, for diagnosing a
  // locked-out admin who typed the wrong username vs. the wrong password vs. an account
  // that exists but is disabled.
  if (!user) {
    if (allMatches.length > 0) {
      appLog('INFO', `محاولة دخول فاشلة: اسم المستخدم "${username.trim()}" موجود لكن الحساب غير مفعّل (is_active=0)`);
    } else {
      appLog('INFO', `محاولة دخول فاشلة: اسم المستخدم "${username.trim()}" غير موجود`);
    }
    throw new ApiError(401, 'بيانات الدخول غير صحيحة');
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    appLog('INFO', `محاولة دخول فاشلة: كلمة مرور خاطئة لاسم المستخدم "${username.trim()}"`);
    throw new ApiError(401, 'بيانات الدخول غير صحيحة');
  }

  // A user already fixed to one branch (the common case) always uses that branch, regardless
  // of what the login form submitted — the selector only matters for a user with none set.
  const effectiveBranchId = user.branch_warehouse_id || branchWarehouseId || null;

  const token = signToken(user);
  res.json({ token, user: { ...userResponse(user), branchWarehouseId: effectiveBranchId, fiscalYearId: fiscalYearId || null } });
}));

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

router.put('/me', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newUsername, newEmail, newPhone, newPassword, confirmPassword } = req.body;
  if (!currentPassword) throw new ApiError(400, 'كلمة المرور الحالية مطلوبة');
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const user = rows[0];
  if (!user) throw new ApiError(404, 'المستخدم غير موجود');
  const ok = await bcrypt.compare(currentPassword, user.password_hash);
  if (!ok) throw new ApiError(403, 'كلمة المرور الحالية غير صحيحة');

  let passwordHash = user.password_hash;
  let mustChangePassword = user.must_change_password;
  const passwordChanged = !!(newPassword || confirmPassword);
  if (passwordChanged) {
    if (newPassword !== confirmPassword) throw new ApiError(400, 'كلمة المرور الجديدة غير مطابقة للتأكيد');
    if (newPassword.length < 8) throw new ApiError(400, 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
    passwordHash = await bcrypt.hash(newPassword, 10);
    mustChangePassword = false; // the whole point of a forced change — it's now satisfied
  }

  // اسم المستخدم: يمكن تغييره لاحقاً بمفرده من "ملف مدير النظام" في الإعدادات، لكن إن كان
  // هذا الحساب لا يزال بحاجة لإعداد هويته (بعد إعادة تعيين طارئة عبر ملف العلامة — انظر
  // services/resetFlag.js)، فلا يُسمح بإكمال تلك الشاشة الإلزامية دون اسم مستخدم وكلمة مرور
  // جديدين معاً في نفس الطلب.
  const usernameChanged = newUsername !== undefined && newUsername.trim() !== (user.username || '');
  if (user.must_setup_identity && (!usernameChanged || !passwordChanged)) {
    throw new ApiError(400, 'يجب تعيين اسم مستخدم جديد وكلمة مرور جديدة معاً لإكمال إعداد الحساب');
  }
  if (usernameChanged && !newUsername.trim()) throw new ApiError(400, 'اسم المستخدم مطلوب');
  const username = usernameChanged ? newUsername.trim() : user.username;
  const mustSetupIdentity = user.must_setup_identity && usernameChanged && passwordChanged ? false : user.must_setup_identity;
  // credentials_customized is a one-way latch (migration 029, services/defaultAdminReset.js):
  // the moment the username OR password is deliberately changed through this endpoint,
  // DEFAULT_ADMIN_ONE's every-boot reset-to-1/1 stops touching this account forever — it
  // never flips back to false by anything the app itself does.
  const credentialsCustomized = user.credentials_customized || usernameChanged || passwordChanged;

  // email/phone are the admin-only "ملف مدير النظام" profile fields (see settings tree) —
  // harmless no-ops for any other role, since nothing in their own UI ever sends these.
  const emailChanged = newEmail !== undefined && newEmail.trim() !== (user.email || '');
  const phoneChanged = newPhone !== undefined && newPhone.trim() !== (user.phone || '');
  const email = newEmail !== undefined ? newEmail.trim() : user.email;
  const phone = newPhone !== undefined ? newPhone.trim() : user.phone;

  try {
    const { rows: updated } = await pool.query(
      'UPDATE users SET username = $1, email = $2, phone = $3, password_hash = $4, must_change_password = $5, must_setup_identity = $6, credentials_customized = $7 WHERE id = $8 RETURNING *',
      [username, email || null, phone || null, passwordHash, mustChangePassword, mustSetupIdentity, credentialsCustomized, user.id]
    );
    if (emailChanged || phoneChanged || usernameChanged) {
      await recovery.logSecurityEvent(pool, {
        eventType: 'admin_profile_updated', userId: user.id, email: updated[0].email,
        detail: `تحديث ${usernameChanged ? `اسم المستخدم (إلى "${username}")` : ''}` +
          `${usernameChanged && (emailChanged || phoneChanged) ? ' و' : ''}` +
          `${emailChanged ? 'البريد' : ''}${emailChanged && phoneChanged ? ' و' : ''}${phoneChanged ? 'الجوال' : ''}`,
      });
    }
    res.json({ user: userResponse(updated[0]) });
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'اسم المستخدم أو البريد الإلكتروني مستخدم من حساب آخر');
    throw err;
  }
}));

// ---------- Regular-user password recovery ("نسيت كلمة المرور؟" → admin approval) ----------
const RESET_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;
const RESET_REQUEST_MAX_PER_WINDOW = 5;

router.post('/forgot-password/request', asyncHandler(async (req, res) => {
  // Always the same response, whether or not the username exists, belongs to an admin, is
  // rate-limited, or already has a pending request — never reveal which case applied.
  const generic = { ok: true, message: 'إذا كان اسم المستخدم صحيحاً، فقد أُرسل طلب الاستعادة إلى مدير النظام لمراجعته.' };
  const { username } = req.body;
  if (!username) return res.json(generic);

  const { rows } = await pool.query("SELECT * FROM users WHERE username = $1 AND is_active", [username.trim()]);
  const user = rows[0];
  if (!user || user.role === 'admin') return res.json(generic);

  const { rows: pendingRows } = await pool.query("SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = $1 AND status = 'pending'", [user.id]);
  if (Number(pendingRows[0].n) > 0) return res.json(generic);

  const cutoff = new Date(Date.now() - RESET_REQUEST_WINDOW_MS).toISOString();
  const { rows: recentRows } = await pool.query('SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = $1 AND requested_at > $2', [user.id, cutoff]);
  if (Number(recentRows[0].n) >= RESET_REQUEST_MAX_PER_WINDOW) return res.json(generic);

  const deviceInfo = req.headers['user-agent'] || null;
  await pool.query(
    'INSERT INTO password_reset_requests (user_id, username_entered, device_info) VALUES ($1,$2,$3)',
    [user.id, username.trim(), deviceInfo]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'password_reset_requested', userId: user.id, email: user.username, detail: deviceInfo });
  notifyAdminsOfResetRequest({ username: user.username, requestedAt: new Date().toISOString() }).catch(() => {});
  res.json(generic);
}));

// ---------- Admin password recovery ("نسيت كلمة المرور؟") ----------

router.get('/forgot-password/vendor-available', (req, res) => {
  res.json({ available: recovery.vendorRecoveryAvailable() });
});

// Third, optional admin-recovery method: a one-time code emailed to the admin — only
// meaningful when SMTP is configured at all (whether a *particular* username's admin
// account also has an email on file is checked only when a code is actually requested,
// never exposed here, to avoid turning this into a username-existence probe).
router.get('/forgot-password/email-otp-available', asyncHandler(async (req, res) => {
  res.json({ available: await isSmtpConfigured() });
}));

const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;

router.post('/forgot-password/email-otp/request', asyncHandler(async (req, res) => {
  // Always the same response — never reveal whether the username/admin/email/SMTP combination
  // was actually eligible, same principle as the regular-user request endpoint above.
  const generic = { ok: true, message: 'إذا كانت البيانات صحيحة ومُفعّلة، فسيصلك رمز عبر البريد خلال دقائق.' };
  const { username } = req.body;
  if (!username) return res.json(generic);

  const user = await findRecoverableAdmin(username.trim());
  if (!user || !user.email) return res.json(generic);
  if (!(await isSmtpConfigured())) return res.json(generic);

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const codeHash = await bcrypt.hash(code, 10);
  const expiresAt = new Date(Date.now() + EMAIL_OTP_TTL_MS).toISOString();
  await pool.query('UPDATE users SET email_otp_hash = $1, email_otp_expires_at = $2 WHERE id = $3', [codeHash, expiresAt, user.id]);
  await recovery.logSecurityEvent(pool, { eventType: 'admin_email_otp_requested', userId: user.id, email: user.username, detail: `صالح حتى ${expiresAt}` });

  // Fire-and-forget, same as the regular-user notification: must never slow down or fail
  // this response, and only works when the internet happens to be reachable.
  sendMail({
    to: user.email,
    subject: 'رمز استعادة كلمة المرور',
    text: `رمز استعادة كلمة المرور الخاص بك: ${code}\nصالح لمدة 10 دقائق فقط.\n\n(هذه رسالة تلقائية — لم يطلع عليها أحد غيرك)`,
  }).catch(() => {});
  res.json(generic);
}));

router.post('/forgot-password/email-otp/reset', asyncHandler(async (req, res) => {
  const { username, code, newPassword, confirmPassword } = req.body;
  if (!username || !code) throw new ApiError(400, 'اسم المستخدم والرمز مطلوبان');

  const user = await findRecoverableAdmin(username.trim());
  if (!user || !user.email_otp_hash || !user.email_otp_expires_at) {
    await recovery.logSecurityEvent(pool, { eventType: 'admin_email_otp_failed', email: username, detail: 'لا يوجد رمز نشط' });
    throw new ApiError(400, 'الرمز غير صحيح أو منتهي الصلاحية');
  }
  if (recovery.isLocked(user)) {
    throw new ApiError(429, `تم تعطيل الاسترداد مؤقتاً بسبب محاولات خاطئة متكررة — حاول مرة أخرى بعد ${recovery.LOCKOUT_MINUTES} دقيقة`);
  }
  if (new Date(user.email_otp_expires_at).getTime() < Date.now()) {
    throw new ApiError(400, 'الرمز غير صحيح أو منتهي الصلاحية');
  }

  const codeOk = await bcrypt.compare(String(code).trim(), user.email_otp_hash);
  if (!codeOk) {
    const { locked } = await recovery.registerFailedAttempt(pool, user);
    await recovery.logSecurityEvent(pool, {
      eventType: locked ? 'recovery_locked' : 'admin_email_otp_failed', userId: user.id, email: user.username,
      detail: locked ? 'تم القفل المؤقت بعد تجاوز عدد المحاولات' : 'رمز غير صحيح',
    });
    throw new ApiError(400, 'الرمز غير صحيح أو منتهي الصلاحية');
  }

  validateNewPassword(newPassword, confirmPassword);
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const newRecoveryCode = await withTransaction(async (client) => {
    await client.query('UPDATE users SET password_hash = $1, email_otp_hash = NULL, email_otp_expires_at = NULL WHERE id = $2', [passwordHash, user.id]);
    const code2 = await recovery.generateAndStoreRecoveryCode(client, user.id);
    await recovery.logSecurityEvent(client, { eventType: 'admin_email_otp_success', userId: user.id, email: user.username, detail: 'إعادة تعيين كلمة المرور عبر رمز البريد' });
    return code2;
  });
  res.json({ ok: true, newRecoveryCode });
}));

// Step 1 of the normal flow: redeem the admin's own recovery code (shown once at setup,
// or whenever it was last regenerated) for a brand-new password. Generic error messages
// throughout — never reveal whether the username itself matched an account.
router.post('/forgot-password/reset-with-code', asyncHandler(async (req, res) => {
  const { username, code, newPassword, confirmPassword } = req.body;
  if (!username || !code) throw new ApiError(400, 'اسم المستخدم ورمز الاسترداد مطلوبان');

  const user = await findRecoverableAdmin(username.trim());
  if (!user || !user.recovery_code_hash) {
    await recovery.logSecurityEvent(pool, { eventType: 'recovery_attempt_failed', email: username, detail: 'لا يوجد حساب أو رمز استرداد مطابق' });
    throw new ApiError(400, 'اسم المستخدم أو رمز الاسترداد غير صحيح');
  }
  if (recovery.isLocked(user)) {
    throw new ApiError(429, `تم تعطيل الاسترداد مؤقتاً بسبب محاولات خاطئة متكررة — حاول مرة أخرى بعد ${recovery.LOCKOUT_MINUTES} دقيقة`);
  }

  const codeOk = await bcrypt.compare(String(code).trim(), user.recovery_code_hash);
  if (!codeOk) {
    const { locked } = await recovery.registerFailedAttempt(pool, user);
    await recovery.logSecurityEvent(pool, {
      eventType: locked ? 'recovery_locked' : 'recovery_attempt_failed', userId: user.id, email: user.username,
      detail: locked ? 'تم القفل المؤقت بعد تجاوز عدد المحاولات' : 'رمز استرداد خاطئ',
    });
    throw new ApiError(400, 'اسم المستخدم أو رمز الاسترداد غير صحيح');
  }

  validateNewPassword(newPassword, confirmPassword);
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const newRecoveryCode = await withTransaction(async (client) => {
    await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, user.id]);
    const code2 = await recovery.generateAndStoreRecoveryCode(client, user.id);
    await recovery.logSecurityEvent(client, { eventType: 'recovery_attempt_success', userId: user.id, email: user.username, detail: 'إعادة تعيين كلمة المرور عبر رمز الاسترداد' });
    return code2;
  });
  res.json({ ok: true, newRecoveryCode });
}));

// "لا أملك الرمز" step 1: issue a single-use, 30-minute, device-bound challenge for the
// admin to send to the vendor. Requires a public key to actually have been configured —
// see tools/vendor-recovery-tool/README.md.
router.post('/forgot-password/vendor-challenge', asyncHandler(async (req, res) => {
  if (!recovery.vendorRecoveryAvailable()) throw new ApiError(400, 'ميزة فتح المورّد غير مفعّلة على هذا الإصدار من البرنامج');
  const { username } = req.body;
  if (!username) throw new ApiError(400, 'اسم المستخدم مطلوب');
  const user = await findRecoverableAdmin(username.trim());
  if (!user) throw new ApiError(400, 'اسم المستخدم غير صحيح');

  const { challenge, expiresAt } = await recovery.issueVendorChallenge(pool, user.id);
  await recovery.logSecurityEvent(pool, { eventType: 'vendor_challenge_issued', userId: user.id, email: user.username, detail: `صالح حتى ${expiresAt}` });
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
    const { rows } = await client.query('SELECT username FROM users WHERE id = $1', [userId]);
    await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
    const code2 = await recovery.generateAndStoreRecoveryCode(client, userId);
    await recovery.logSecurityEvent(client, { eventType: 'vendor_unlock_success', userId, email: rows[0]?.username, detail: 'إعادة تعيين كلمة المرور عبر فتح المورّد' });
    return code2;
  });
  res.json({ ok: true, newRecoveryCode });
}));

module.exports = router;
