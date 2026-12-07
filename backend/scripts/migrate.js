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
  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const runMigration = db.transaction(() => {
      db.exec(sql);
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
