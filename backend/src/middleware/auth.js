const jwt = require('jsonwebtoken');
const { pool } = require('../db/pool');
const { PERMISSION_KEYS } = require('../config/permissions');

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'مطلوب تسجيل الدخول' });
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'جلسة غير صالحة أو منتهية' });
  }
}

/**
 * Role gate. admin=everything, accountant=accounting+reports only,
 * cashier=POS+their own shift only. Use after requireAuth.
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'لا تملك صلاحية الوصول لهذه الشاشة' });
    }
    next();
  };
}

/**
 * Granular, role-independent permission gate — the first of its kind in the app (see
 * config/permissions.js's own header comment). admin always passes (same "admin=everything"
 * convention requireRole already uses); every other role needs an explicit grant row in
 * user_permissions. Checked fresh on every request rather than cached in the JWT so a revoked
 * grant takes effect immediately, not only at the user's next login.
 */
function requirePermission(key) {
  if (!PERMISSION_KEYS.includes(key)) throw new Error(`صلاحية غير مسجَّلة: ${key}`);
  return async (req, res, next) => {
    if (req.user.role === 'admin') return next();
    try {
      const { rows } = await pool.query(
        'SELECT 1 FROM user_permissions WHERE user_id = $1 AND permission_key = $2',
        [req.user.id, key]
      );
      if (!rows[0]) return res.status(403).json({ error: 'لا تملك صلاحية الوصول لهذه البيانات' });
      next();
    } catch (err) { next(err); }
  };
}

/** Same check, usable inline inside a handler (e.g. to strip sensitive fields from a mixed
 * response instead of blocking the whole endpoint) rather than as route middleware. */
async function hasPermission(client, user, key) {
  if (user.role === 'admin') return true;
  const { rows } = await client.query(
    'SELECT 1 FROM user_permissions WHERE user_id = $1 AND permission_key = $2',
    [user.id, key]
  );
  return !!rows[0];
}

/**
 * Like hasPermission, but for a permission that carries a numeric cap (migration 046's
 * user_permissions.cap_value — first use: pos_manual_discount_override, the cashier's maximum
 * manual-discount percentage). Returns Infinity for an admin or a grant with no stored cap
 * (granted, unlimited), the stored cap_value for a capped grant, or null if not granted at
 * all (the caller should then refuse the action outright).
 */
async function getPermissionCap(client, user, key) {
  if (user.role === 'admin') return Infinity;
  const { rows } = await client.query(
    'SELECT cap_value FROM user_permissions WHERE user_id = $1 AND permission_key = $2',
    [user.id, key]
  );
  if (!rows[0]) return null;
  return rows[0].cap_value != null ? Number(rows[0].cap_value) : Infinity;
}

module.exports = { requireAuth, requireRole, requirePermission, hasPermission, getPermissionCap };
