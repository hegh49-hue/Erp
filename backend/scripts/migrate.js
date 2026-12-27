require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { db } = require('../src/db/pool');

const migrationsDir = path.join(__dirname, '..', 'migrations');

function runMigrations() {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`);
  const applied = db.prepare('SELECT filename FROM schema_migrations').all();
  const appliedSet = new Set(applied.map((r) => r.filename));

  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const pending = files.filter((f) => !appliedSet.has(f));
  // Safety net for every future migration, not just this one: an existing install (one that
  // already has at least one migration recorded) gets a full, consistent snapshot taken right
  // before any pending migration touches its data — a fresh install has nothing worth
  // snapshotting yet, so this never runs on first boot. Uses the same db.backup() the admin's
  // own "النسخ الاحتياطي" feature uses (services/backup.js), kept as a standalone copy here
  // rather than requiring that whole service, since migrate.js must stay runnable this early
  // (before company/settings rows necessarily exist) with zero other dependencies.
  if (pending.length > 0 && applied.length > 0) {
    const backupDir = path.join(path.dirname(db.name), 'backups', 'pre-migration');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    // A plain synchronous file copy (not better-sqlite3's own async .backup()) so this stays
    // a drop-in step inside the existing synchronous runMigrations() — safe here because it
    // runs before any pending migration's transaction opens, not mid-write. Copies the WAL/SHM
    // sidecars too, if present, so the snapshot is restorable as-is.
    for (const ext of ['', '-wal', '-shm']) {
      const src = db.name + ext;
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(backupDir, `pre-migration-${stamp}${ext ? '.db' + ext : '.db'}`));
    }
    console.log(`pre-migration backup saved: ${path.join(backupDir, 'pre-migration-' + stamp + '.db')}`);
  }
  // Foreign keys are switched off for the duration of the run — SQLite's own documented
  // procedure for a "create new, copy, DROP old, RENAME" table rebuild. With enforcement on,
  // DROP TABLE performs an implicit DELETE of every row first, so on a database that already
  // holds data a rebuild either fails outright (055's `accounts`, referenced by every journal
  // line: the app could then no longer start) or, worse, silently cascades into the children
  // (054's `recurring_contracts` -> recurring_contract_runs, `deposits` -> deposit_payments).
  // A fresh database has no child rows, which is why neither ever showed up in a test. The pragma
  // is a no-op inside a transaction, hence out here; integrity is still verified, by
  // foreign_key_check inside each migration's own transaction, so a migration that really
  // breaks a reference rolls back. Only NEW violations count: a pre-existing one must not lock
  // the customer out of upgrading.
  const countViolations = () => db.pragma('foreign_key_check').length;
  if (pending.length > 0) db.pragma('foreign_keys = OFF');
  try {
    let violations = pending.length > 0 ? countViolations() : 0;
    for (const file of pending) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const runMigration = db.transaction(() => {
        db.exec(sql);
        const after = countViolations();
        if (after > violations) throw new Error(`${file}: ${after - violations} foreign key violation(s) introduced`);
        violations = after;
        db.prepare('INSERT INTO schema_migrations (filename) VALUES (?)').run(file);
      });
      try {
        runMigration();
        console.log(`applied: ${file}`);
      } catch (err) {
        console.error(`failed: ${file}`);
        throw err;
      }
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
  console.log('migrations up to date');
}

// Runnable directly (`node scripts/migrate.js`, used by Docker/dev) and importable
// (the Electron main process calls runMigrations() in-process on every launch, so a
// customer's existing database always picks up new migrations without losing data).
if (require.main === module) {
  try {
    runMigrations();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

module.exports = { runMigrations };
