// Emergency "I don't know the admin username or password anymore" unlock for the owner's
// OWN installed copies — checked once at every backend boot (see electron/backendHost.js).
// Deliberately file-based rather than a built-in username/password, so it requires something
// a remote attacker cannot produce over the network: a file dropped into THIS machine's own
// app-data folder, the same folder that already holds the plaintext-path-accessible SQLite
// database (see db/pool.js) — anyone who can write there could just as easily stop the app
// and edit that database file directly with any SQLite tool, so this adds no new capability
// for a local attacker; it only makes the legitimate owner's own recovery convenient and,
// unlike directly editing the database, fully logged (see below).
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../db/pool');
const { appLog } = require('./appLog');
const recovery = require('./recovery');

const FLAG_FILE_NAMES = ['reset-admin.txt', 'reset-admin'];
const RESET_USERNAME = '1';
const RESET_PASSWORD = '1';

function resolveAppDataDir() {
  const dbPath = process.env.SQLITE_PATH || path.join(__dirname, '..', '..', 'data', 'erp.db');
  return path.dirname(dbPath);
}

function findFlagFile() {
  const dir = resolveAppDataDir();
  for (const name of FLAG_FILE_NAMES) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Runs once per boot, after migrations AND after the default-admin seed (so there is
 * always at least one admin row to act on by the time this runs) — see
 * electron/backendHost.js. A no-op (returns immediately) unless the flag file is actually
 * present; never touches anything otherwise. */
async function runResetFlagCheck() {
  const flagPath = findFlagFile();
  if (!flagPath) return { triggered: false };

  const { rows } = await pool.query("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1");
  const admin = rows[0];
  if (!admin) {
    // No admin account exists yet to reset onto (should not normally happen — the seed
    // step that runs right before this always ensures at least one). Leave the flag file
    // in place so the next boot, once an admin exists, can still act on it.
    appLog('WARN', `ملف العلامة "${path.basename(flagPath)}" موجود لكن لا يوجد أي حساب مدير بعد — تم تجاهله مؤقتاً`);
    return { triggered: false, reason: 'no_admin_yet' };
  }

  const passwordHash = await bcrypt.hash(RESET_PASSWORD, 10);
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE users
         SET username = $1, password_hash = $2, is_active = 1,
             must_change_password = 1, must_setup_identity = 1,
             recovery_failed_attempts = 0, recovery_locked_until = NULL
       WHERE id = $3`,
      [RESET_USERNAME, passwordHash, admin.id]
    );
    await recovery.logSecurityEvent(client, {
      eventType: 'emergency_admin_reset_via_flag_file',
      userId: admin.id,
      email: admin.email || admin.username,
      detail: `أُعيد تعيين حساب المدير (${admin.username || admin.email || admin.id}) إلى الاسم "1" وكلمة المرور "1" ` +
        `عبر ملف العلامة "${path.basename(flagPath)}" — يُجبر الحساب على إعداد اسم مستخدم وكلمة مرور جديدين عند أول دخول.`,
    });
  });

  appLog('WARN', `تمت إعادة تعيين حساب المدير الرئيسي إلى 1/1 عبر ملف العلامة "${path.basename(flagPath)}" — سيُطلب إعداد حساب جديد عند أول دخول`);

  try {
    fs.unlinkSync(flagPath);
  } catch (err) {
    appLog('ERROR', `تمت إعادة التعيين لكن تعذّر حذف ملف العلامة بعد التنفيذ (${err.message}) — احذفه يدوياً كي لا يتكرر التنفيذ عند إعادة التشغيل القادمة`);
  }

  return { triggered: true, adminId: admin.id };
}

module.exports = { runResetFlagCheck, resolveAppDataDir, FLAG_FILE_NAMES };
