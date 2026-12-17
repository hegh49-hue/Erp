// DEFAULT_ADMIN_ONE behavior: on every boot, if the earliest admin account has never been
// deliberately customized (credentials_customized — see migration 029), reset it to
// username "1" / password "1" and clear any pending recovery lockout. This is DIFFERENT from
// services/resetFlag.js (the reset-admin.txt flag file): that one is a one-shot, explicit,
// file-triggered recovery for an account that WAS customized and is now forgotten, and it
// still forces the full "إعداد حساب المدير" screen afterward. This one runs unconditionally
// every single boot while nothing has been customized yet, needs no file and no manual step,
// and deliberately does NOT force any screen — the home page's own banner is the only
// reminder (see frontend's checkDefaultCredentialsAlert).
//
// Gated entirely by config/buildFlags.js's DEFAULT_ADMIN_ONE, which is a build-time literal,
// not a runtime environment variable this function could be tricked into reading differently
// on a customer's machine — see that file's own comment for why.
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../db/pool');
const { appLog } = require('./appLog');
const recovery = require('./recovery');
const { DEFAULT_ADMIN_ONE } = require('../config/buildFlags');

const RESET_USERNAME = '1';
const RESET_PASSWORD = '1';

async function ensureDefaultAdminIfNotCustomized() {
  if (!DEFAULT_ADMIN_ONE) return { applied: false, reason: 'disabled' };

  const { rows } = await pool.query("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1");
  const admin = rows[0];
  if (!admin) return { applied: false, reason: 'no_admin' };
  if (admin.credentials_customized) return { applied: false, reason: 'customized' };

  const alreadyDefault =
    admin.username === RESET_USERNAME &&
    admin.is_active &&
    !admin.recovery_locked_until &&
    admin.recovery_failed_attempts === 0 &&
    (await bcrypt.compare(RESET_PASSWORD, admin.password_hash).catch(() => false));
  if (alreadyDefault) return { applied: false, reason: 'already_default' };

  const passwordHash = await bcrypt.hash(RESET_PASSWORD, 10);
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE users
         SET username = $1, password_hash = $2, is_active = 1,
             recovery_failed_attempts = 0, recovery_locked_until = NULL
       WHERE id = $3`,
      [RESET_USERNAME, passwordHash, admin.id]
    );
    await recovery.logSecurityEvent(client, {
      eventType: 'default_admin_reset_boot',
      userId: admin.id,
      email: admin.email || admin.username,
      detail: `(DEFAULT_ADMIN_ONE) أُعيد ضبط حساب المدير (${admin.username || admin.id}) إلى الاسم "1" وكلمة المرور "1" ` +
        `عند الإقلاع — الحساب لم يُخصَّص بعد. يتوقف هذا نهائياً بمجرد تغيير اسم المستخدم أو كلمة المرور من الإعدادات.`,
    });
  });
  appLog('WARN', 'DEFAULT_ADMIN_ONE: تمت إعادة ضبط حساب المدير إلى 1/1 عند الإقلاع — الحساب لم يُخصَّص بعد');

  return { applied: true, adminId: admin.id };
}

module.exports = { ensureDefaultAdminIfNotCustomized };
