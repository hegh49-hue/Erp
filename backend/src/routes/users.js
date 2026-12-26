const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode } = require('../services/inventory');
const recovery = require('../services/recovery');
const { getActiveLicense } = require('../services/licensing');

const router = express.Router();

const USER_SELECT_COLS = 'u.id, u.username, u.full_name, u.role, u.is_active, u.must_change_password, u.cashier_entity_id, c.name AS cashier_name, u.branch_warehouse_id, w.name AS branch_warehouse_name, u.created_at';

router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT ${USER_SELECT_COLS}
     FROM users u
     LEFT JOIN subledger_entities c ON c.id = u.cashier_entity_id
     LEFT JOIN subledger_entities w ON w.id = u.branch_warehouse_id
     ORDER BY u.created_at`
  );
  res.json(rows);
}));

router.post('/', asyncHandler(async (req, res) => {
  const { username, password, fullName, role, cashierName } = req.body;
  if (!username || !password || !fullName || !role) throw new ApiError(400, 'كل الحقول مطلوبة');
  if (!['admin', 'accountant', 'cashier'].includes(role)) throw new ApiError(400, 'دور غير صالح');
  if (password.length < 8) throw new ApiError(400, 'كلمة المرور يجب ألا تقل عن 8 أحرف');

  const license = await getActiveLicense(pool);
  if (license && license.max_users) {
    const { rows: countRows } = await pool.query('SELECT COUNT(*) AS n FROM users WHERE is_active');
    if (Number(countRows[0].n) >= license.max_users) {
      throw new ApiError(403, `الترخيص الحالي يسمح بحد أقصى ${license.max_users} مستخدمين نشطين — عطّل حساباً غير مستخدَم أو جدّد الترخيص لزيادة الحد.`);
    }
  }

  let cashierEntityId = null;
  if (role === 'cashier') {
    const cashAccount = await getAccountByCode(pool, '1000');
    const { rows: countRows } = await pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [cashAccount.id]);
    const code = `CSH-${countRows[0].n + 1}`;
    const { rows: entityRows } = await pool.query(
      `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
      [cashAccount.id, code, cashierName?.trim() || fullName]
    );
    cashierEntityId = entityRows[0].id;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO users (username, password_hash, full_name, role, cashier_entity_id) VALUES ($1,$2,$3,$4,$5)
         RETURNING id, username, full_name, role, is_active, cashier_entity_id, created_at`,
        [username.trim(), passwordHash, fullName, role, cashierEntityId]
      );
      const user = rows[0];
      // Every admin account gets its own recovery code (point 1 of the earlier recovery
      // feature) — not just the first one created at setup — returned once here for whoever
      // created the account to hand to (or print for) the new admin. Regular (non-admin)
      // accounts never get one: their own recovery is the admin-approved request flow.
      let recoveryCode = null;
      if (role === 'admin') {
        recoveryCode = await recovery.generateAndStoreRecoveryCode(client, user.id);
        await recovery.logSecurityEvent(client, { eventType: 'recovery_code_regenerated', userId: user.id, email: user.username, detail: 'إنشاء رمز استرداد عند إنشاء حساب مدير جديد' });
      }
      return { user, recoveryCode };
    });
    res.status(201).json(result);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'اسم المستخدم مستخدم مسبقاً');
    throw err;
  }
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { fullName, username, role, isActive, newPassword, branchWarehouseId } = req.body;
  if (role && !['admin', 'accountant', 'cashier'].includes(role)) throw new ApiError(400, 'دور غير صالح');

  const { rows: existing } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
  if (!existing[0]) throw new ApiError(404, 'المستخدم غير موجود');

  let passwordHash = existing[0].password_hash;
  if (newPassword) {
    if (newPassword.length < 8) throw new ApiError(400, 'كلمة المرور يجب ألا تقل عن 8 أحرف');
    passwordHash = await bcrypt.hash(newPassword, 10);
  }
  try {
    const { rows } = await pool.query(
      `UPDATE users SET full_name = $1, username = $2, role = COALESCE($3, role), is_active = $4, password_hash = $5, branch_warehouse_id = $6 WHERE id = $7
       RETURNING id, username, full_name, role, is_active, cashier_entity_id, branch_warehouse_id, created_at`,
      [fullName ?? existing[0].full_name, username?.trim() || existing[0].username, role || null,
        isActive !== undefined ? !!isActive : existing[0].is_active, passwordHash,
        branchWarehouseId !== undefined ? (branchWarehouseId || null) : existing[0].branch_warehouse_id, id]
    );
    res.json(rows[0]);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'اسم المستخدم مستخدم مسبقاً');
    throw err;
  }
}));

// ---------- Password-reset requests (admin review of regular users' "نسيت كلمة المرور؟") ----------
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
function randomTempPassword(len = 10) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += TEMP_PASSWORD_ALPHABET[crypto.randomInt(TEMP_PASSWORD_ALPHABET.length)];
  return out;
}

router.get('/reset-requests', requireRole('admin'), asyncHandler(async (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : null;
  const params = [];
  let where = '';
  if (status) { params.push(status); where = 'WHERE r.status = $1'; }
  const { rows } = await pool.query(
    `SELECT r.*, u.full_name AS user_full_name, u.username AS user_username, ru.full_name AS resolved_by_name
     FROM password_reset_requests r
     JOIN users u ON u.id = r.user_id
     LEFT JOIN users ru ON ru.id = r.resolved_by
     ${where} ORDER BY r.requested_at DESC LIMIT 200`,
    params
  );
  res.json(rows);
}));

router.get('/reset-requests/pending-count', requireRole('admin'), asyncHandler(async (req, res) => {
  const { rows } = await pool.query("SELECT COUNT(*) AS n FROM password_reset_requests WHERE status = 'pending'");
  res.json({ count: Number(rows[0].n) });
}));

router.post('/reset-requests/:id/approve', requireRole('admin'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { newPassword } = req.body;
  const tempPassword = (newPassword && newPassword.trim()) || randomTempPassword();
  if (tempPassword.length < 8) throw new ApiError(400, 'كلمة المرور المؤقتة يجب ألا تقل عن 8 أحرف');

  const result = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM password_reset_requests WHERE id = $1 AND status = 'pending'", [id]);
    const request = rows[0];
    if (!request) throw new ApiError(404, 'الطلب غير موجود أو تمت معالجته مسبقاً');

    const passwordHash = await bcrypt.hash(tempPassword, 10);
    await client.query('UPDATE users SET password_hash = $1, must_change_password = true WHERE id = $2', [passwordHash, request.user_id]);
    await client.query(
      "UPDATE password_reset_requests SET status = 'approved', resolved_at = $1, resolved_by = $2 WHERE id = $3",
      [new Date().toISOString(), req.user.id, id]
    );
    const { rows: userRows } = await client.query('SELECT username FROM users WHERE id = $1', [request.user_id]);
    await recovery.logSecurityEvent(client, {
      eventType: 'password_reset_approved', userId: request.user_id, email: userRows[0]?.username,
      detail: `كلمة مرور مؤقتة عُيّنت بواسطة ${req.user.fullName || req.user.id}`,
    });
    return { tempPassword };
  });
  res.json(result);
}));

router.post('/reset-requests/:id/reject', requireRole('admin'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query("SELECT * FROM password_reset_requests WHERE id = $1 AND status = 'pending'", [id]);
  if (!rows[0]) throw new ApiError(404, 'الطلب غير موجود أو تمت معالجته مسبقاً');
  await pool.query(
    "UPDATE password_reset_requests SET status = 'rejected', resolved_at = $1, resolved_by = $2 WHERE id = $3",
    [new Date().toISOString(), req.user.id, id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'password_reset_rejected', userId: rows[0].user_id, detail: `رفض بواسطة ${req.user.fullName || req.user.id}` });
  res.json({ ok: true });
}));

// صلاحيات دقيقة مستقلة عن الدور (طلب H) — هذا الراوتر بالكامل admin-only أصلاً عند التركيب
// في server.js، فمنح/سحب صلاحية يبقى بيد المدير فقط دون أي حارس إضافي هنا.
const { PERMISSION_DEFS } = require('../config/permissions');

router.get('/permissions/registry', (req, res) => res.json(PERMISSION_DEFS));

router.get('/:id/permissions', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT permission_key FROM user_permissions WHERE user_id = $1', [req.params.id]);
  res.json(rows.map((r) => r.permission_key));
}));

// حدود القيم الرقمية (cap_value) لصلاحيات الفاتورة الممنوحة لهذا المستخدم — نداء منفصل عن
// GET العلوي عمداً حتى لا يتغيّر شكل استجابته (مصفوفة مفاتيح نصية فقط) لأي مستهلك موجود.
router.get('/:id/permissions/caps', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT permission_key, cap_value FROM user_permissions WHERE user_id = $1 AND cap_value IS NOT NULL', [req.params.id]);
  res.json(Object.fromEntries(rows.map((r) => [r.permission_key, Number(r.cap_value)])));
}));

router.put('/:id/permissions', asyncHandler(async (req, res) => {
  const { permissionKeys, capValues } = req.body;
  if (!Array.isArray(permissionKeys)) throw new ApiError(400, 'قائمة الصلاحيات مطلوبة');
  const valid = permissionKeys.filter((k) => PERMISSION_DEFS.some((p) => p.key === k));
  await withTransaction(async (client) => {
    await client.query('DELETE FROM user_permissions WHERE user_id = $1', [req.params.id]);
    for (const key of valid) {
      const capValue = capValues && capValues[key] != null && capValues[key] !== '' ? Number(capValues[key]) : null;
      await client.query(
        'INSERT INTO user_permissions (user_id, permission_key, granted_by, cap_value) VALUES ($1,$2,$3,$4)',
        [req.params.id, key, req.user.id, capValue]
      );
    }
  });
  await recovery.logSecurityEvent(pool, { eventType: 'user_permissions_updated', userId: req.user.id, email: req.user.username, detail: `تعديل صلاحيات المستخدم ${req.params.id}: ${valid.join(', ') || 'لا شيء'}` });
  res.json(valid);
}));

module.exports = router;
