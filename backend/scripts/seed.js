require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db/pool');
const { DEFAULT_USERNAME, DEFAULT_EMAIL, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');

// Runs on every launch (not just the very first one): if the users table is empty —
// whether because this truly is a fresh install, or because an earlier crash left
// migrations applied but the database otherwise untouched — a default admin is
// created so the app is never left with no way to log in. routes/setup.js then
// detects that this default account still has its factory password and prompts the
// buyer to replace it with their own, rather than leaving a known password in place.
async function runSeed() {
  const { rows } = await pool.query('SELECT COUNT(*) AS n FROM users');
  const userCount = Number(rows[0].n);
  if (userCount > 0) {
    console.log(`seed: ${userCount} user(s) already exist, skipping default admin creation`);
    return { userCount, adminCreated: false };
  }
  const hash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
  await pool.query(
    'INSERT INTO users (username, email, password_hash, full_name, role) VALUES ($1,$2,$3,$4,$5)',
    [DEFAULT_USERNAME, DEFAULT_EMAIL, hash, 'مدير النظام', 'admin']
  );
  console.log(`seed: created default admin user: ${DEFAULT_USERNAME} / ${DEFAULT_PASSWORD}`);
  return { userCount: 1, adminCreated: true };
}

if (require.main === module) {
  runSeed().catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { runSeed };
