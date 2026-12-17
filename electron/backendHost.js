// Runs as a forked Electron utilityProcess (see electron/main.js), hosting the Express
// backend + its synchronous better-sqlite3 database entirely OFF the main process. This is
// the actual fix for the freezes this app shipped with: every backend require() used to
// happen directly inside the Electron main process, so a slow synchronous SQLite query
// blocked that process's event loop — which is also what pumps the main window's native
// message loop. Windows then marks the window "غير مستجيب" and double-clicking the icon
// again does nothing, because the already-running process's own event loop (including its
// requestSingleInstanceLock 'second-instance' handler) is the very thing that's stuck.
//
// Communicates with main.js purely over process.parentPort (a utilityProcess has no
// access to the Electron app/dialog/BrowserWindow API) — see electronBridge.js for the
// reverse direction (this process asking main.js to show a dialog or render a PDF).
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const logFile = process.env.MAIN_LOG_FILE;
function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] [backend] ${message}\n`;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, line);
  } catch {
    /* if we can't even write the log, there's nothing more we can do about it */
  }
}

function send(message) {
  try { process.parentPort.postMessage(message); } catch { /* parent already gone */ }
}

process.on('uncaughtException', (err) => {
  log('ERROR', `خطأ غير متوقع: ${err && err.stack ? err.stack : err}`);
  send({ type: 'boot-error', message: err && err.message ? err.message : String(err) });
  setTimeout(() => process.exit(1), 50);
});
process.on('unhandledRejection', (err) => {
  const e = err instanceof Error ? err : new Error(String(err));
  log('ERROR', `وعد مرفوض بلا معالجة: ${e.stack}`);
  send({ type: 'boot-error', message: e.message });
  setTimeout(() => process.exit(1), 50);
});

const backendDir = process.env.ERP_BACKEND_DIR;
const backendRequire = require('module').createRequire(path.join(backendDir, 'package.json'));

// Same ABI-mismatch safety net main.js always had: load better-sqlite3 and open an
// in-memory database in a throwaway plain-Node child first, so an incompatible native
// addon is reported with its exact reason instead of taking this whole process down with
// an uncatchable segfault.
function probeSqliteInChildProcess() {
  const script = `
    const req = require('module').createRequire(${JSON.stringify(path.join(backendDir, 'package.json'))});
    const resolved = req.resolve('better-sqlite3');
    process.stdout.write('resolved=' + resolved + '\\n');
    const Database = req('better-sqlite3');
    process.stdout.write('loaded\\n');
    const db = new Database(':memory:');
    const v = db.prepare('select sqlite_version() as v').get().v;
    db.close();
    process.stdout.write('PROBE_OK sqlite=' + v + '\\n');
  `;
  log('INFO', 'فحص better-sqlite3 في عملية فرعية منفصلة (ELECTRON_RUN_AS_NODE)...');
  const r = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  const out = (r.stdout || '').trim();
  const errOut = (r.stderr || '').trim();
  if (out) log('INFO', `  probe stdout: ${out.replace(/\n/g, ' | ')}`);
  if (errOut) log('INFO', `  probe stderr: ${errOut.replace(/\n/g, ' | ')}`);
  if (r.error || r.status !== 0 || !out.includes('PROBE_OK')) {
    const code = r.status == null ? 'null' : `${r.status} (0x${(r.status >>> 0).toString(16)})`;
    throw new Error(
      `فشل تحميل better-sqlite3 في هذه النسخة من Electron ` +
      `(electron=${process.versions.electron}, node=${process.versions.node}, napi=${process.versions.napi}). ` +
      `exit=${code} signal=${r.signal || 'none'}${r.error ? ` error=${r.error.message}` : ''}. ` +
      `غالباً الوحدة الأصلية غير متوافقة مع إصدار Node/N-API المضمَّن في Electron.`
    );
  }
  log('INFO', 'فحص better-sqlite3 في العملية الفرعية نجح');
}

function checkDbDirWritable(dbPath) {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, `.write-test-${process.pid}`);
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
  log('INFO', `مجلد قاعدة البيانات قابل للكتابة: ${dir} (الملف موجود مسبقاً: ${fs.existsSync(dbPath)})`);
}

async function bootBackend() {
  // A single, impossible-to-miss diagnostic line on every boot, independent of (and in
  // addition to) the step-by-step log below — this is the first thing to check in main.log
  // when "1/1 doesn't work" is reported: if DEFAULT_ADMIN_ONE here reads "معطّل", the build
  // running on this machine simply doesn't have the flag baked in (see config/buildFlags.js
  // and release-windows.yml) and nothing else in this file can make 1/1 work regardless.
  const { DEFAULT_ADMIN_ONE } = require(path.join(backendDir, 'src', 'config', 'buildFlags.js'));
  log('INFO', `DEFAULT_ADMIN_ONE في هذا البناء: ${DEFAULT_ADMIN_ONE ? 'مفعّل' : 'معطّل'} (انظر main.js أعلاه لرقم الإصدار)`);

  log('INFO', `1/10 التحقق من مسار قاعدة البيانات: ${process.env.SQLITE_PATH}`);
  checkDbDirWritable(process.env.SQLITE_PATH);

  const sqlitePath = backendRequire.resolve('better-sqlite3');
  const sqlitePkgDir = path.dirname(backendRequire.resolve('better-sqlite3/package.json'));
  const sqliteVersion = JSON.parse(fs.readFileSync(path.join(sqlitePkgDir, 'package.json'), 'utf8')).version;
  const prebuild = path.join(sqlitePkgDir, 'prebuilds', `${process.platform}-${process.arch}.node`);
  const compiled = path.join(sqlitePkgDir, 'build', 'Release', 'better_sqlite3.node');
  log('INFO', `2/10 better-sqlite3 ${sqliteVersion} في ${sqlitePath} — ` +
    `prebuild=${fs.existsSync(prebuild) ? prebuild : 'غير موجود'}, build/Release=${fs.existsSync(compiled) ? compiled : 'غير موجود'}, ` +
    `داخل asar: ${sqlitePath.includes('.asar' + path.sep)}`);
  probeSqliteInChildProcess();

  log('INFO', '3/10 تحميل better-sqlite3 داخل عملية الخادم الخلفي...');
  backendRequire('better-sqlite3');
  log('INFO', '    تم تحميل better-sqlite3');

  log('INFO', '4/10 فتح قاعدة البيانات (db/pool.js)...');
  require(path.join(backendDir, 'src', 'db', 'pool.js'));
  log('INFO', '    تم فتح قاعدة البيانات');

  log('INFO', '5/10 تحميل الخادم الخلفي (server.js) وبدء الاستماع...');
  const { ready, server } = require(path.join(backendDir, 'src', 'server.js'));
  log('INFO', '    تم تحميل server.js');
  const listening = new Promise((resolve, reject) => {
    ready.then(resolve);
    server.once('error', (err) => reject(new Error(`تعذّر الاستماع على ${process.env.HOST}:${process.env.PORT}: ${err.message}`)));
  });

  log('INFO', '6/10 تطبيق ترحيلات قاعدة البيانات (migrations)...');
  require(path.join(backendDir, 'scripts', 'migrate.js')).runMigrations();
  log('INFO', '    الترحيلات مكتملة');

  log('INFO', '7/10 التأكد من وجود حساب المدير (seed)...');
  const seedResult = await require(path.join(backendDir, 'scripts', 'seed.js')).runSeed();
  log('INFO', `    عدد المستخدمين: ${seedResult.userCount}, تم إنشاء حساب مدير افتراضي الآن: ${seedResult.adminCreated}`);

  log('INFO', '8/10 التحقق من علم DEFAULT_ADMIN_ONE (إعادة ضبط المدير الافتراضي إن لم يُخصَّص بعد)...');
  const defaultAdminResult = await require(path.join(backendDir, 'src', 'services', 'defaultAdminReset.js')).ensureDefaultAdminIfNotCustomized();
  if (defaultAdminResult.applied) log('WARN', '    ⚠ DEFAULT_ADMIN_ONE: أُعيد ضبط حساب المدير إلى 1/1 (لم يُخصَّص بعد)');
  else log('INFO', `    لا تغيير (${defaultAdminResult.reason})`);

  log('INFO', '9/10 التأكد من وجود سنة مالية حالية (bootstrap)...');
  const { withTransaction } = require(path.join(backendDir, 'src', 'db', 'pool.js'));
  const bootstrappedYear = await withTransaction((client) => require(path.join(backendDir, 'src', 'services', 'fiscalPeriods.js')).ensureCurrentFiscalYear(client));
  log('INFO', bootstrappedYear ? `    أُنشئت سنة مالية جديدة: ${bootstrappedYear.name} (${bootstrappedYear.start_date} → ${bootstrappedYear.end_date})` : '    توجد سنة مالية بالفعل — لم يتغيّر شيء');

  log('INFO', '10/10 التحقق من ملف علامة إعادة تعيين المدير الطارئة...');
  const resetResult = await require(path.join(backendDir, 'src', 'services', 'resetFlag.js')).runResetFlagCheck();
  if (resetResult.triggered) log('WARN', '    ⚠ تم تنفيذ إعادة تعيين المدير الطارئة (1/1) — سيُطلب إعداد حساب جديد عند أول دخول');
  else log('INFO', '    لا يوجد ملف علامة — لم يحدث شيء');

  const result = await listening;
  log('INFO', `الخادم جاهز على ${result.host}:${result.port}`);
  return result;
}

let shuttingDown = false;
process.parentPort.on('message', (event) => {
  const msg = event.data;
  if (!msg || msg.__bridgeRequest || msg.__bridgeResponse) return; // electronBridge.js owns those
  if (msg.type === 'shutdown' && !shuttingDown) {
    shuttingDown = true;
    (async () => {
      if (msg.runFallbackBackup) {
        try {
          const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(resolve, ms))]);
          await withTimeout(
            require(path.join(backendDir, 'src', 'services', 'backupScheduler.js')).runFallbackBackupOnQuit(),
            4000
          );
        } catch (err) {
          log('ERROR', `fallback backup on quit: ${err.message}`);
        }
      }
      try {
        require(path.join(backendDir, 'src', 'db', 'pool.js')).db.close();
        log('INFO', 'تم إغلاق قاعدة البيانات بنجاح عند الإغلاق');
      } catch (err) {
        log('ERROR', `تعذّر إغلاق قاعدة البيانات عند الإغلاق: ${err.message}`);
      }
      send({ type: 'shutdown-ack' });
      process.exit(0);
    })();
  }
});

bootBackend().then((result) => {
  send({ type: 'ready', port: result.port, host: result.host });
}).catch((err) => {
  log('ERROR', `فشل بدء الخادم الخلفي: ${err && err.stack ? err.stack : err}`);
  send({ type: 'boot-error', message: err && err.message ? err.message : String(err) });
  setTimeout(() => process.exit(1), 50);
});
