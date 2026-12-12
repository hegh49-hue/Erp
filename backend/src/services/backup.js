const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { pool, db } = require('../db/pool');
const { ApiError } = require('../middleware/asyncHandler');

const Database = require('better-sqlite3');
const bridge = require('../electronBridge');

// This app's shipped brand name — matches frontend/index.html's title and the filename
// example the backup feature was specced against (hashamco-backup-2026-12-09_2130.db).
const BRAND = 'hashamco';
const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'migrations');

/** True only when this backend is running inside the Electron desktop app's forked
 * backend process (see electron/backendHost.js) — false for plain `node src/server.js`
 * (Docker/dev/CI), where backup/restore's native file dialogs have nothing to show.
 * The actual dialog/app calls go through electronBridge, which proxies them to the
 * Electron main process (a utilityProcess has no direct access to the Electron API). */
function getElectron() {
  return bridge.isAvailable() ? bridge : null;
}
function requireElectron() {
  const electronLib = getElectron();
  if (!electronLib) throw new ApiError(400, 'هذه الميزة متاحة فقط داخل تطبيق سطح المكتب');
  return electronLib;
}

function dbPath() {
  return process.env.SQLITE_PATH || path.join(__dirname, '..', '..', 'data', 'erp.db');
}

/** Local fallback when the admin hasn't chosen an auto-backup folder yet — next to the
 * live database, but in its own subfolder so it's obviously not the live file. Auto-backup
 * settings should steer the admin toward an external drive instead (see the settings UI). */
function defaultBackupDir() {
  return path.join(path.dirname(dbPath()), 'backups', 'auto');
}

function pad(n) { return String(n).padStart(2, '0'); }
// Seconds-resolution (not just HH:mm) so two backups of the same kind within the same
// minute — two quick manual exports, a retry, two restore attempts in testing — get
// distinct filenames instead of one silently overwriting the other.
function timestampToken(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
const FILE_KIND_TOKEN = { export: 'backup', auto: 'auto', pre_restore: 'prerestore' };

/** The target path for a new backup of `kind` in `dir`. Seconds-resolution filenames make
 * same-second collisions extremely unlikely, but a backup feature must never silently
 * overwrite a still-wanted previous backup, so a numbered suffix is added if the exact
 * name is somehow already taken. */
function uniquePathFor(dir, kind, date = new Date()) {
  const base = `${BRAND}-${FILE_KIND_TOKEN[kind] || kind}-${timestampToken(date)}`;
  let candidate = path.join(dir, `${base}.db`);
  let n = 2;
  while (fs.existsSync(candidate)) { candidate = path.join(dir, `${base}-${n}.db`); n += 1; }
  return candidate;
}

/** Appends to the Electron main process's own persistent log file (electron/main.js
 * passes its path via MAIN_LOG_FILE) so every backup/restore event is visible there too,
 * not only in backup_log — main.log survives even if the database itself is replaced. */
function appendMainLog(message) {
  const logFile = process.env.MAIN_LOG_FILE;
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] [BACKUP] ${message}\n`);
  } catch {
    /* best-effort only — backup_log is the record of truth inside the app */
  }
}

async function recordLog({ action, status, filePath, sizeBytes, errorMessage, createdBy }) {
  await pool.query(
    `INSERT INTO backup_log (action, status, file_path, size_bytes, error_message, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
    [action, status, filePath || null, sizeBytes ?? null, errorMessage || null, createdBy || null]
  );
}

/** The actual safe copy: better-sqlite3's backup() uses SQLite's online backup API, so it
 * produces a consistent snapshot while the live database keeps serving requests — no need
 * to pause the app or checkpoint first. */
async function performBackup(destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  await db.backup(destPath);
  return fs.statSync(destPath).size;
}

function listBackupFiles(dir, kind) {
  if (!fs.existsSync(dir)) return [];
  const prefix = `${BRAND}-${FILE_KIND_TOKEN[kind] || kind}-`;
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
    .map((f) => ({ name: f, full: path.join(dir, f), mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

/** Keeps only the most recent `keep` auto-backups in `dir`, deleting older ones (and their
 * -wal/-shm sidecar files, if somehow left behind — backup() always produces a plain
 * single file, but this is cheap insurance). Only ever prunes auto-backups: manual exports
 * and pre-restore safety copies are never touched automatically. */
function pruneOldBackups(dir, kind, keep) {
  const files = listBackupFiles(dir, kind);
  for (const f of files.slice(Math.max(0, keep))) {
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(f.full + suffix); } catch { /* already gone */ }
    }
  }
}

async function getCompany() {
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  return rows[0] || null;
}

async function getStatus() {
  const company = await getCompany();
  const { rows } = await pool.query(
    `SELECT happened_at FROM backup_log WHERE status = 'success' AND action IN ('export','auto','pre_restore')
     ORDER BY happened_at DESC LIMIT 1`
  );
  const lastBackupAt = rows[0]?.happened_at || null;
  const daysSinceLastBackup = lastBackupAt ? (Date.now() - new Date(lastBackupAt).getTime()) / 86400000 : null;
  return {
    lastBackupAt,
    daysSinceLastBackup,
    isStale: daysSinceLastBackup === null || daysSinceLastBackup > 3,
    settings: {
      backupDir: company?.backup_dir || defaultBackupDir(),
      usingDefaultDir: !company?.backup_dir,
      backupDailyTime: company?.backup_daily_time || null,
      backupRetentionCount: company?.backup_retention_count ?? 14,
      backupPeakHours: company?.backup_peak_hours ?? '',
    },
  };
}

async function getLog(limit = 50) {
  const { rows } = await pool.query(
    `SELECT bl.*, u.full_name AS created_by_name, u.email AS created_by_email
     FROM backup_log bl LEFT JOIN users u ON u.id = bl.created_by
     ORDER BY bl.happened_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

// ---------- Manual export (admin picks where to save, via the native Save dialog) ----------
async function runManualExport({ createdBy }) {
  const electronLib = requireElectron();
  const documentsDir = await electronLib.getPath('documents');
  const defaultPath = uniquePathFor(documentsDir, 'export');
  const { canceled, filePath } = await electronLib.showSaveDialog({
    title: 'تصدير نسخة احتياطية',
    defaultPath,
    filters: [{ name: 'قاعدة بيانات SQLite', extensions: ['db'] }],
  });
  if (canceled || !filePath) return { cancelled: true };

  try {
    const sizeBytes = await performBackup(filePath);
    await recordLog({ action: 'export', status: 'success', filePath, sizeBytes, createdBy });
    appendMainLog(`تصدير نسخة احتياطية يدوي نجح -> ${filePath} (${sizeBytes} bytes) بواسطة ${createdBy || 'غير معروف'}`);
    return { path: filePath, sizeBytes };
  } catch (err) {
    await recordLog({ action: 'export', status: 'failed', filePath, errorMessage: err.message, createdBy });
    appendMainLog(`تصدير نسخة احتياطية يدوي فشل -> ${filePath}: ${err.message}`);
    throw new ApiError(500, `فشل إنشاء النسخة الاحتياطية: ${err.message}`);
  }
}

async function chooseFolder() {
  const electronLib = requireElectron();
  const { canceled, filePaths } = await electronLib.showOpenDialog({
    title: 'اختيار مجلد النسخ الاحتياطي التلقائي',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return { cancelled: true };
  return { path: filePaths[0] };
}

// ---------- Automatic daily backup (no dialogs — runs from the scheduler) ----------
async function runAutoBackup() {
  const company = await getCompany();
  const dir = company?.backup_dir || defaultBackupDir();
  const destPath = uniquePathFor(dir, 'auto');
  try {
    const sizeBytes = await performBackup(destPath);
    await recordLog({ action: 'auto', status: 'success', filePath: destPath, sizeBytes, createdBy: null });
    appendMainLog(`نسخة احتياطية تلقائية نجحت -> ${destPath} (${sizeBytes} bytes)`);
    pruneOldBackups(dir, 'auto', company?.backup_retention_count ?? 14);
    return { ok: true, path: destPath, sizeBytes };
  } catch (err) {
    await recordLog({ action: 'auto', status: 'failed', filePath: destPath, errorMessage: err.message, createdBy: null });
    appendMainLog(`نسخة احتياطية تلقائية فشلت -> ${destPath}: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

// ---------- Restore ----------
async function pickRestoreFile() {
  const electronLib = requireElectron();
  const { canceled, filePaths } = await electronLib.showOpenDialog({
    title: 'اختيار نسخة احتياطية للاستعادة',
    properties: ['openFile'],
    filters: [{ name: 'قاعدة بيانات SQLite', extensions: ['db'] }],
  });
  if (canceled || !filePaths[0]) return { cancelled: true };
  return { path: filePaths[0] };
}

/** Opens the candidate read-only and checks: (1) it's a well-formed, non-corrupt SQLite
 * file, (2) it has this app's core tables (so it's "نفس بنية النظام" and not some unrelated
 * .db file), (3) every migration it has already applied is one this running app also ships
 * — if it has one this app doesn't know about, it came from a *newer* app version, and
 * restoring it here would leave the database ahead of what this version's code expects. A
 * candidate missing migrations this app *does* ship is fine: the normal boot sequence
 * applies them automatically right after the restore (see bootBackend's migrate step). */
function validateCandidateDb(candidatePath) {
  if (!fs.existsSync(candidatePath)) return { ok: false, reason: 'الملف غير موجود' };
  const header = Buffer.alloc(16);
  const fd = fs.openSync(candidatePath, 'r');
  try { fs.readSync(fd, header, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
    return { ok: false, reason: 'الملف ليس قاعدة بيانات SQLite صالحة' };
  }

  let candidate;
  try {
    candidate = new Database(candidatePath, { readonly: true, fileMustExist: true });
    const integrity = candidate.prepare('PRAGMA integrity_check').get();
    if (!integrity || integrity.integrity_check !== 'ok') {
      return { ok: false, reason: 'فحص سلامة قاعدة البيانات فشل — الملف تالف' };
    }
    const tableNames = new Set(
      candidate.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    if (!tableNames.has('companies') || !tableNames.has('schema_migrations')) {
      return { ok: false, reason: 'هذا الملف ليس نسخة احتياطية من هذا النظام (بنية غير متطابقة)' };
    }

    const appliedInCandidate = new Set(candidate.prepare('SELECT filename FROM schema_migrations').all().map((r) => r.filename));
    const shippedMigrations = new Set(fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')));
    const tooNew = [...appliedInCandidate].filter((f) => !shippedMigrations.has(f));
    if (tooNew.length > 0) {
      return { ok: false, reason: 'هذه النسخة الاحتياطية من إصدار أحدث من البرنامج الحالي — يرجى تحديث البرنامج قبل الاستعادة' };
    }
    const missingInCandidate = [...shippedMigrations].filter((f) => !appliedInCandidate.has(f));
    return { ok: true, appliedCount: appliedInCandidate.size, missingCount: missingInCandidate.length };
  } catch (err) {
    return { ok: false, reason: `تعذّرت قراءة الملف: ${err.message}` };
  } finally {
    try { candidate?.close(); } catch { /* already invalid */ }
  }
}

async function verifyAdminPassword(userId, password) {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
  const user = rows[0];
  if (!user) throw new ApiError(404, 'المستخدم غير موجود');
  const ok = await bcrypt.compare(String(password || ''), user.password_hash);
  if (!ok) throw new ApiError(403, 'كلمة المرور غير صحيحة');
}

/** Point of no return: takes a safety snapshot of the *current* data, records the restore
 * in a marker file (backup_log can't record it directly — the whole database is about to
 * be replaced by the candidate's older content), swaps the live file, and restarts the app.
 * Never returns on success — the process exits before this function's caller gets a response. */
async function runRestore({ candidatePath, userId, adminPassword }) {
  const electronLib = requireElectron();
  await verifyAdminPassword(userId, adminPassword);

  const validation = validateCandidateDb(candidatePath);
  if (!validation.ok) throw new ApiError(400, validation.reason);

  const company = await getCompany();
  const safetyDir = company?.backup_dir || defaultBackupDir();
  const safetyPath = uniquePathFor(safetyDir, 'pre_restore');
  try {
    const sizeBytes = await performBackup(safetyPath);
    await recordLog({ action: 'pre_restore', status: 'success', filePath: safetyPath, sizeBytes, createdBy: userId });
    appendMainLog(`نسخة أمان قبل الاستعادة نجحت -> ${safetyPath} (${sizeBytes} bytes)`);
  } catch (err) {
    await recordLog({ action: 'pre_restore', status: 'failed', filePath: safetyPath, errorMessage: err.message, createdBy: userId });
    appendMainLog(`فشلت نسخة الأمان قبل الاستعادة: ${err.message}`);
    throw new ApiError(500, `تعذّر إنشاء نسخة أمان قبل الاستعادة — تم إلغاء الاستعادة لحماية بياناتك: ${err.message}`);
  }

  const { rows } = await pool.query('SELECT email, full_name FROM users WHERE id = $1', [userId]);
  const admin = rows[0];
  appendMainLog(`بدء الاستعادة: ${admin?.full_name || userId} (${admin?.email || ''}) يستعيد من ${candidatePath}`);

  // Leave a marker for the NEXT boot to pick up: the candidate file may predate backup_log
  // entirely, so the restore event is recorded only once the restored database has been
  // migrated up to date by the normal boot sequence (see recordPendingRestoreAudit()).
  const markerPath = path.join(path.dirname(dbPath()), '.pending-restore-audit.json');
  fs.writeFileSync(markerPath, JSON.stringify({
    restoredFromPath: candidatePath,
    restoredBy: userId,
    restoredByName: admin?.full_name || null,
    restoredByEmail: admin?.email || null,
    restoredAt: new Date().toISOString(),
  }));

  const target = dbPath();
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  for (const suffix of ['-wal', '-shm']) {
    try { fs.unlinkSync(target + suffix); } catch { /* none left after a TRUNCATE checkpoint */ }
  }
  fs.copyFileSync(candidatePath, target);

  // Fire-and-forget: the main process performs app.relaunch()+app.exit(0), which tears
  // down this entire app — including this backend child process — before it could ever
  // reply. Deliberately never resolve, so the Express handler that called runRestore()
  // never gets a chance to send a response either (same "process dies first" behaviour
  // this had when backup.js ran in-process and called app.exit(0) directly).
  electronLib.relaunchAndExit().catch(() => { /* the process is gone by the time this would fire */ });
  return new Promise(() => {});
}

/** Called once at startup (after migrations have run, guaranteeing backup_log exists) —
 * finishes the audit trail for a restore that happened just before this launch. */
async function recordPendingRestoreAudit() {
  const markerPath = path.join(path.dirname(dbPath()), '.pending-restore-audit.json');
  if (!fs.existsSync(markerPath)) return;
  let info;
  try { info = JSON.parse(fs.readFileSync(markerPath, 'utf8')); } catch { fs.unlinkSync(markerPath); return; }
  await recordLog({
    action: 'restore', status: 'success', filePath: info.restoredFromPath, createdBy: info.restoredBy,
  });
  appendMainLog(`تمت الاستعادة بنجاح: ${info.restoredByName || info.restoredBy} (${info.restoredByEmail || ''}) من ${info.restoredFromPath}`);
  fs.unlinkSync(markerPath);
}

module.exports = {
  getElectron,
  getStatus,
  getLog,
  runManualExport,
  chooseFolder,
  runAutoBackup,
  pickRestoreFile,
  validateCandidateDb,
  runRestore,
  recordPendingRestoreAudit,
  defaultBackupDir,
};
