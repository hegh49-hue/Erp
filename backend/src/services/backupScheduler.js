const { pool } = require('../db/pool');
const { runAutoBackup, getElectron } = require('./backup');

const CHECK_INTERVAL_MS = 60 * 1000;
let timer = null;

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const STARTUP_GRACE_MS = 2 * 60 * 1000;
/** True for the app's first two minutes — a big weighted-average inventory write, a busy
 * POS screen, and an auto-backup's SQLite online-backup copy all competing for the same
 * machine right at launch is exactly the kind of thing that made old, weak hardware freeze.
 * ERP_START_TIME is set by electron/backendHost.js to Date.now() at process start; outside
 * Electron (Docker/dev) it's unset, so this guard simply never applies there. */
function withinStartupGrace() {
  const startedAt = Number(process.env.ERP_START_TIME);
  return Number.isFinite(startedAt) && (Date.now() - startedAt) < STARTUP_GRACE_MS;
}

/** Parses "HH:MM-HH:MM,HH:MM-HH:MM" and returns whether `now` falls inside any range.
 * Malformed/empty input is treated as "no restriction" rather than erroring — a typo in
 * this field should never be able to silently disable backups entirely. */
function isWithinPeakHours(peakHoursText, now = new Date()) {
  if (!peakHoursText) return false;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  for (const range of String(peakHoursText).split(',')) {
    const m = range.trim().match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const start = Number(m[1]) * 60 + Number(m[2]);
    const end = Number(m[3]) * 60 + Number(m[4]);
    if (start <= end ? (nowMinutes >= start && nowMinutes < end) : (nowMinutes >= start || nowMinutes < end)) return true;
  }
  return false;
}

/**
 * Runs once a minute. With an admin-configured daily_time, fires once at/after that time
 * each day (identical guard pattern to the branch-order auto-convert scheduler). With no
 * time configured (the default), it instead fires once as soon as possible each day — in
 * practice, the first check after the day's first launch — which is the "أول فتح في اليوم"
 * fallback the backup feature was specced with. The "عند إغلاق البرنامج" half of that same
 * fallback is handled separately, in electron/main.js's before-quit handler, for the case
 * where the app is opened and closed again before this scheduler's next tick runs it.
 */
async function checkAndRun() {
  if (!getElectron()) return; // dev/Docker/CI runs: no live db file worth auto-backing-up this way
  if (withinStartupGrace()) return; // too close to launch — let the till settle first
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = rows[0];
  if (!company) return;
  const today = todayStr();
  if (company.backup_last_auto_date === today) return;

  if (company.backup_daily_time) {
    const [h, m] = String(company.backup_daily_time).split(':').map(Number);
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const targetMinutes = (h || 0) * 60 + (m || 0);
    if (nowMinutes < targetMinutes) return;
  }
  if (isWithinPeakHours(company.backup_peak_hours)) return; // try again next minute, after the rush

  const result = await runAutoBackup();
  await pool.query('UPDATE companies SET backup_last_auto_date = $1 WHERE id = $2', [today, company.id]);
  console.log(result.ok ? `backupScheduler: auto backup saved to ${result.path}` : `backupScheduler: auto backup failed: ${result.error}`);
}

/** Best-effort, synchronous-ish fallback for when no daily_time is configured and the app
 * is closed before the day's auto-backup has run yet — called from electron/main.js's
 * before-quit handler, which waits for this (with a timeout) before actually quitting. */
async function runFallbackBackupOnQuit() {
  if (!getElectron()) return;
  if (withinStartupGrace()) return; // opened and closed again within 2 minutes — skip, not worth the risk
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = rows[0];
  if (!company || company.backup_daily_time) return; // a fixed time is configured — not this fallback's job
  if (company.backup_last_auto_date === todayStr()) return; // already backed up today
  if (isWithinPeakHours(company.backup_peak_hours)) return; // closing mid-rush — skip rather than slow the close down
  const result = await runAutoBackup();
  if (result.ok) await pool.query('UPDATE companies SET backup_last_auto_date = $1 WHERE id = $2', [todayStr(), company.id]);
}

function start() {
  if (timer) return;
  timer = setInterval(() => { checkAndRun().catch((err) => console.error('backupScheduler error:', err)); }, CHECK_INTERVAL_MS);
  checkAndRun().catch((err) => console.error('backupScheduler error:', err));
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { start, stop, runFallbackBackupOnQuit };
