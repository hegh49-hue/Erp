const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

// The SQLite file lives wherever the host process says to put it — the Electron
// main process points this at app.getPath('userData') so a customer's data survives
// every future app update; plain `node src/server.js` (dev/CLI use) falls back to a
// local ./data/erp.db next to the backend so nothing needs configuring there either.
const dbPath = process.env.SQLITE_PATH || path.join(__dirname, '..', '..', 'data', 'erp.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.function('gen_random_uuid', () => crypto.randomUUID());

/**
 * Translates the Postgres-flavoured SQL this codebase was written against into
 * SQLite-compatible text, and returns which original ($N) parameter each resulting
 * `?` placeholder should pull from (so a repeated $1 in one query correctly reuses
 * the same bound value instead of needing it twice in the params array).
 */
function convertSql(rawSql) {
  let sql = rawSql
    // Postgres array-membership test -> SQLite json_each() membership test.
    // The array itself is still bound as one parameter (auto-JSON-stringified below).
    .replace(/=\s*ANY\(\$(\d+)(?:::\w+(?:\[\])?)?\)/gi, (_, n) => `IN (SELECT value FROM json_each($${n}))`)
    // Postgres type casts have no SQLite equivalent and aren't needed (dynamic typing).
    .replace(/::\w+(\[\])?/g, '')
    .replace(/\bILIKE\b/gi, 'LIKE')
    .replace(/\bFOR UPDATE\b/gi, '')
    .replace(/\bnow\(\)/gi, "strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  const paramIndices = [];
  sql = sql.replace(/\$(\d+)/g, (_, n) => { paramIndices.push(Number(n) - 1); return '?'; });
  return { sql, paramIndices };
}

function coerceParam(p) {
  if (typeof p === 'boolean') return p ? 1 : 0;
  if (p === undefined) return null;
  if (p instanceof Date) return p.toISOString();
  if (p !== null && typeof p === 'object' && !Buffer.isBuffer(p)) return JSON.stringify(p);
  return p;
}

/** better-sqlite3 returns jsonb-ish TEXT columns (and JSON1 ->/->> results) as plain
 * strings; auto-parsing anything that looks like JSON restores the same shape the app
 * got from `pg` (which parsed jsonb columns into objects automatically). No column in
 * this schema legitimately stores free text starting with '{' or '[', so this is safe. */
function tryParseJson(value) {
  if (typeof value === 'string' && value.length > 1 && (value[0] === '{' || value[0] === '[')) {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value;
}
function mapRow(row) {
  const out = {};
  for (const key of Object.keys(row)) out[key] = tryParseJson(row[key]);
  return out;
}

const statementCache = new Map();
function prepare(sql) {
  let stmt = statementCache.get(sql);
  if (!stmt) { stmt = db.prepare(sql); statementCache.set(sql, stmt); }
  return stmt;
}

async function query(rawSql, params = []) {
  const { sql, paramIndices } = convertSql(rawSql);
  const boundParams = paramIndices.map((i) => coerceParam(params[i]));
  const stmt = prepare(sql);
  const isReadish = /^\s*(SELECT|WITH|PRAGMA)/i.test(sql) || /\bRETURNING\b/i.test(sql);
  if (isReadish) {
    const rows = stmt.all(...boundParams).map(mapRow);
    return { rows, rowCount: rows.length };
  }
  const info = stmt.run(...boundParams);
  return { rows: [], rowCount: info.changes };
}

// SQLite has a single connection and no true concurrent transactions — a desktop
// app used by a handful of cashiers never needs real parallelism, so transactions
// are simply queued (a tiny async mutex) rather than genuinely interleaved. Plain
// (non-transactional) reads/writes outside this queue still work via SQLite's own
// WAL-mode concurrency and the busy_timeout set above.
let txQueue = Promise.resolve();
function withTransaction(fn) {
  const run = async () => {
    db.exec('BEGIN');
    try {
      const result = await fn({ query });
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ }
      throw err;
    }
  };
  const result = txQueue.then(run, run);
  txQueue = result.then(() => {}, () => {});
  return result;
}

module.exports = { pool: { query }, withTransaction, db };
