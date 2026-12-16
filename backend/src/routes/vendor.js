const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireAuth, requireRole } = require('../middleware/auth');
const vendorAccess = require('../services/vendorAccess');
const { getActiveLicense } = require('../services/licensing');
const recovery = require('../services/recovery');

const router = express.Router();

const SCOPE_RANK = { read: 1, read_config: 2, full: 3 };

/** Gate for the vendor-tier routes below — a vendorSession JWT carries no `role` claim, so
 * it can never satisfy requireRole('admin'/'accountant'/'cashier') on any ordinary business
 * route; this is the one place it's recognized, and only for the small, explicitly-listed
 * set of things a vendor session is allowed to do. Re-checks the backing support_sessions
 * row on every request (not just the JWT's own expiry) so the facility's "إنهاء الجلسة"
 * button revokes access immediately, even mid-JWT-lifetime. */
function requireVendorSession(minScope) {
  return asyncHandler(async (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new ApiError(401, 'مطلوب تسجيل دخول المورّد');
    let payload;
    try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch { throw new ApiError(401, 'جلسة مورّد غير صالحة أو منتهية'); }
    if (!payload.vendorSession) throw new ApiError(401, 'مطلوب تسجيل دخول المورّد');
    const session = await vendorAccess.getSupportSession(pool, payload.sessionId);
    if (!session || session.ended_at || new Date(session.expires_at).getTime() < Date.now()) {
      throw new ApiError(401, 'انتهت جلسة المورّد أو تم إنهاؤها');
    }
    if (SCOPE_RANK[session.scope] < SCOPE_RANK[minScope]) throw new ApiError(403, 'نطاق الجلسة لا يكفي لهذا الإجراء');
    req.vendorSession = session;
    next();
  });
}

// ---------- Public: vendor login (the "دخول المورّد" link on the login screen) ----------
router.post('/login', asyncHandler(async (req, res) => {
  const { accessCode, challengeNonce } = req.body;
  if (!accessCode) throw new ApiError(400, 'رمز الدخول مطلوب');
  const verified = await vendorAccess.verifyAccessCode(pool, { accessCode, challengeNonce });
  const session = await withTransaction(async (client) => {
    const s = await vendorAccess.startSupportSession(client, verified);
    await vendorAccess.appendAuditLog(client, {
      licenseId: verified.licenseId, level: verified.level, issuedToLabel: verified.issuedToLabel,
      eventType: 'session_started', detail: `نطاق: ${verified.scope}`, affectedRecord: s.id,
    });
    return s;
  });
  const token = jwt.sign({ vendorSession: true, sessionId: session.id }, process.env.JWT_SECRET, { expiresIn: Math.ceil((verified.expiresAt - Date.now()) / 1000) });
  res.json({ token, level: verified.level, scope: verified.scope, issuedToLabel: verified.issuedToLabel, expiresAt: new Date(verified.expiresAt).toISOString() });
}));

// ---------- Facility-admin-authenticated: generate a "بإذن العميل" challenge ----------
router.post('/challenge', requireAuth, requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await vendorAccess.issueVendorChallenge(pool, req.user.id);
  res.json(result);
}));

// ---------- Vendor-session routes ----------
router.get('/session', requireVendorSession('read'), asyncHandler(async (req, res) => {
  res.json({
    level: req.vendorSession.level, scope: req.vendorSession.scope, issuedToLabel: req.vendorSession.issued_to_label,
    startedAt: req.vendorSession.started_at, expiresAt: req.vendorSession.expires_at,
  });
}));

router.get('/overview', requireVendorSession('read'), asyncHandler(async (req, res) => {
  const { rows: companyRows } = await pool.query('SELECT name, created_at FROM companies ORDER BY created_at LIMIT 1');
  const { rows: userCountRows } = await pool.query("SELECT role, COUNT(*) AS n FROM users WHERE is_active GROUP BY role");
  const license = await getActiveLicense(pool);
  res.json({ company: companyRows[0] || null, usersByRole: userCountRows, license: license ? { licenseId: license.license_id, customerName: license.customer_name, subscriptionEnd: license.subscription_end } : null });
}));

/** The one requirement-7 "owner can reset the facility admin's password" action — level
 * must be 'owner' specifically (support cannot do this), scope 'full'. Reuses the exact
 * same must_change_password mechanism Phase 2 already built for the regular reset-request
 * flow, and logs to BOTH audit trails (vendor_audit_log for the vendor's own tamper-evident
 * record, security_audit_log so it shows up alongside every other password-related event
 * the facility already sees in its own history). */
router.post('/reset-facility-admin-password', requireVendorSession('full'), asyncHandler(async (req, res) => {
  if (req.vendorSession.level !== 'owner') throw new ApiError(403, 'هذا الإجراء مقتصر على مستوى المالك');
  const { username } = req.body;
  if (!username) throw new ApiError(400, 'اسم مستخدم مدير المنشأة مطلوب');
  const { rows } = await pool.query("SELECT id, username FROM users WHERE username = $1 AND role = 'admin' AND is_active", [username.trim()]);
  const target = rows[0];
  if (!target) throw new ApiError(404, 'لا يوجد حساب مدير بهذا الاسم');

  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const tempPassword = Array.from({ length: 12 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
  const hash = await bcrypt.hash(tempPassword, 10);

  await withTransaction(async (client) => {
    await client.query('UPDATE users SET password_hash = $1, must_change_password = 1 WHERE id = $2', [hash, target.id]);
    await vendorAccess.appendAuditLog(client, {
      licenseId: req.vendorSession.license_id, level: req.vendorSession.level, issuedToLabel: req.vendorSession.issued_to_label,
      eventType: 'facility_admin_password_reset', detail: `إعادة تعيين كلمة مرور الحساب: ${target.username}`, affectedRecord: target.id,
    });
    await recovery.logSecurityEvent(client, {
      eventType: 'facility_admin_password_reset_by_owner', userId: target.id, email: target.username,
      detail: `أعاد المالك تعيين كلمة المرور عبر جلسة دعم فني (${req.vendorSession.issued_to_label || 'بدون اسم'})`,
    });
  });
  res.json({ tempPassword });
}));

/** Ends a vendor session — callable by the vendor session itself ("إنهاء الجلسة" from
 * inside its own view) OR by any regular facility admin (the persistent banner's own
 * "إنهاء الجلسة" button, which runs under the FACILITY admin's normal JWT, not the
 * vendor's — this is the forcible-kick-out path point 6 requires). */
router.post('/session/end', asyncHandler(async (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new ApiError(401, 'مطلوب تسجيل الدخول');
  let payload;
  try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch { throw new ApiError(401, 'جلسة غير صالحة'); }

  let sessionId = req.body.sessionId;
  if (payload.vendorSession) sessionId = payload.sessionId;
  else if (payload.role !== 'admin') throw new ApiError(403, 'لا تملك صلاحية إنهاء جلسات الدعم الفني');
  if (!sessionId) throw new ApiError(400, 'معرّف الجلسة مطلوب');

  const session = await vendorAccess.getSupportSession(pool, sessionId);
  if (!session) throw new ApiError(404, 'الجلسة غير موجودة');
  await withTransaction(async (client) => {
    await vendorAccess.endSupportSession(client, sessionId, 'manually_ended');
    await vendorAccess.appendAuditLog(client, {
      licenseId: session.license_id, level: session.level, issuedToLabel: session.issued_to_label,
      eventType: 'session_ended', detail: payload.vendorSession ? 'أنهاها المورّد بنفسه' : `أنهاها مدير المنشأة (${payload.username})`, affectedRecord: sessionId,
    });
  });
  res.status(204).end();
}));

// ---------- Facility-admin read-only transparency views ("حسابات المورّد") ----------
router.get('/sessions-history', requireAuth, requireRole('admin'), asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM support_sessions ORDER BY started_at DESC LIMIT 200');
  res.json(rows);
}));

router.get('/audit-log', requireAuth, requireRole('admin'), asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM vendor_audit_log ORDER BY seq DESC LIMIT 500');
  const integrity = await vendorAccess.verifyAuditChainIntegrity(pool);
  res.json({ rows, integrity });
}));

module.exports = router;
