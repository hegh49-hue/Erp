require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db/pool');
const { DEFAULT_EMAIL, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');

/** Runs on every launch, same as the desktop app: if there are no users yet, create a
 * default admin so the service is never left with no way to log in. Change its password
 * immediately after first login (PUT /auth/me). */
async function runSeed() {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n > 0) {
    console.log(`seed: ${rows[0].n} user(s) already exist, skipping default admin creation`);
    return { userCount: rows[0].n, adminCreated: false };
  }
  const hash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
  await pool.query(
    'INSERT INTO users (email, password_hash, full_name, role) VALUES ($1,$2,$3,$4)',
    [DEFAULT_EMAIL, hash, 'مدير التوزيع', 'admin']
  );
  console.log(`seed: created default admin user: ${DEFAULT_EMAIL} / ${DEFAULT_PASSWORD} — غيّر كلمة المرور فوراً بعد أول دخول`);
  return { userCount: 1, adminCreated: true };
}

if (require.main === module) {
  runSeed().then(() => pool.end()).catch((err) => { console.error(err); pool.end().finally(() => process.exit(1)); });
}

module.exports = { runSeed };
