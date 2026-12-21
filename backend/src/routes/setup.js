const express = require('express');
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../config/defaultAdmin');
const { BUSINESS_TYPES } = require('../config/businessTypes');
const recovery = require('../services/recovery');
const licensing = require('../services/licensing');

const router = express.Router();

// True only while the admin account scripts/seed.js created still has its exact
// factory username+password — i.e. nobody has gone through setup (or changed the
// password the normal way) yet. Deliberately re-checked on every call rather than
// cached, so it can never be used to re-open setup after the buyer has moved on.
async function needsSetup() {
  const { rows } = await pool.query('SELECT * FROM users');
  if (rows.length !== 1) return false;
  const user = rows[0];
  if (user.username !== DEFAULT_USERNAME) return false;
  return bcrypt.compare(DEFAULT_PASSWORD, user.password_hash);
}

router.get('/status', asyncHandler(async (req, res) => {
  const { rows: whRows } = await pool.query(
    `SELECT se.id, se.name FROM subledger_entities se JOIN accounts a ON a.id = se.control_account_id WHERE a.code = '1200' AND se.is_active ORDER BY se.name`
  );
  const { rows: companyRows } = await pool.query('SELECT name, login_show_fiscal_year FROM companies ORDER BY created_at LIMIT 1');
  const { rows: openYearRows } = await pool.query("SELECT id, name, start_date, end_date FROM fiscal_years WHERE status = 'open' ORDER BY start_date DESC");
  const multipleBranches = whRows.length > 1;
  const license = await licensing.getActiveLicense(pool);
  const licenseStatus = licensing.computeLicenseStatus(license);
  res.json({
    needsSetup: await needsSetup(),
    // Shown at the top of the login card (no auth needed — the facility's own display
    // name is no more sensitive than the branch names already exposed right below it).
    companyName: companyRows[0]?.name || '',
    // Lets the login screen decide, before any authentication, whether to show the optional
    // "الفرع"/"السنة المالية" fields at all — per-user branch restriction is still enforced at
    // login itself (see POST /auth/login). Names only, no auth required, same sensitivity
    // level as the rest of this no-auth status check.
    multipleBranches,
    branches: multipleBranches ? whRows.map((w) => ({ id: w.id, name: w.name })) : [],
    loginShowFiscalYear: !!companyRows[0]?.login_show_fiscal_year,
    openFiscalYears: openYearRows,
    // Whether the "دخول المورّد" link at the login screen needs a facility-approved
    // challenge number alongside the access code — never reveals anything about the
    // license itself beyond this one yes/no, same minimal-disclosure principle as the
    // existing vendor-recovery "available" check.
    vendorChallengeRequired: !!licenseStatus.challengeRequired,
  });
}));

router.post('/admin', asyncHandler(async (req, res) => {
  if (!(await needsSetup())) {
    throw new ApiError(409, 'الإعداد الأولي تم مسبقاً — استخدم شاشة تسجيل الدخول');
  }
  const { username, password, companyName, businessType } = req.body;
  if (!username || !password) throw new ApiError(400, 'اسم المستخدم وكلمة المرور مطلوبان');
  if (password.length < 8) throw new ApiError(400, 'كلمة المرور يجب ألا تقل عن 8 أحرف');
  // اسم المنشأة ونوع النشاط إلزاميان هنا فقط (الإعداد الأول لنسخة جديدة بلا بيانات) — لاحقاً
  // يمكن تعديل اسم المنشأة من الإعدادات ← بيانات المنشأة دون أي إلزام.
  if (!companyName || !companyName.trim()) throw new ApiError(400, 'اسم المنشأة مطلوب');
  if (!businessType || !BUSINESS_TYPES.includes(businessType)) throw new ApiError(400, 'نوع النشاط مطلوب');

  const hash = await bcrypt.hash(password, 10);
  try {
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        'UPDATE users SET username = $1, password_hash = $2, credentials_customized = 1 WHERE username = $3 RETURNING id, username, full_name, role',
        [username.trim(), hash, DEFAULT_USERNAME]
      );
      const user = rows[0];
      // The companies row always already exists (seeded in 002_seed_accounts.sql with the
      // generic placeholder name) — first-run setup is always an UPDATE, never an INSERT.
      await client.query(
        'UPDATE companies SET name = $1, business_type = $2, updated_at = now() WHERE id = (SELECT id FROM companies ORDER BY created_at LIMIT 1)',
        [companyName.trim(), businessType]
      );
      // The very first thing this installation's admin gets: their one-time recovery code
      // (point 1 of the password-recovery feature) — shown exactly once, by the setup
      // screen, with a print button and a "احفظه في مكان آمن" warning before continuing.
      const recoveryCode = await recovery.generateAndStoreRecoveryCode(client, user.id);
      await recovery.logSecurityEvent(client, { eventType: 'recovery_code_regenerated', userId: user.id, email: user.username, detail: 'إنشاء رمز استرداد عند الإعداد الأول' });
      return { user, recoveryCode };
    });
    res.json(result);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'اسم المستخدم مستخدم من حساب آخر');
    throw err;
  }
}));

module.exports = router;
