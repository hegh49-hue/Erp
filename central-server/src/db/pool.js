const { Pool } = require('pg');

// A real network database (unlike the desktop app's single-writer SQLite file) — many rep
// phones hit this concurrently, which is exactly what Postgres is for. Route/service code
// here is plain Postgres SQL ($1-style placeholders, ANY($1::uuid[]), jsonb, now()) — no
// translation layer needed, unlike backend/src/db/pool.js's SQLite shim.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false },
});

/** Runs `fn` against one dedicated connection wrapped in BEGIN/COMMIT/ROLLBACK — the same
 * shape backend/src/db/pool.js exposes, so service code (postJournalEntry, issueStock, ...)
 * is copy-paste portable between the two servers. */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn({ query: (text, params) => client.query(text, params) });
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection may already be dead */ }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, withTransaction };
