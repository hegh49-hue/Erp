const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { app, BrowserWindow, Menu, dialog, shell, ipcMain } = require('electron');

// The CI self-test passes --user-data-dir=<throwaway folder>. Chromium uses that
// switch for its own profile, but app.getPath('userData') (our DB + logs) is not
// guaranteed to follow it, so honour it explicitly — that way CI's database and
// main.log land in the throwaway folder the workflow knows to print on failure.
const userDataArg = process.argv.find((a) => a.startsWith('--user-data-dir='));
if (userDataArg) app.setPath('userData', userDataArg.slice('--user-data-dir='.length));

// A customer's accounting/POS data must never live inside the app's own install
// folder (every update replaces that folder entirely) — userData survives updates,
// uninstalls-that-keep-data, and reinstalls to the same machine.
const userDataDir = app.getPath('userData');
const logsDir = path.join(userDataDir, 'logs');
const logFile = path.join(logsDir, 'main.log');

// Everything below this point can run before a window exists and before any
// console is attached (a packaged Windows app launched by double-clicking the
// icon has nowhere for console.log/console.error to go), so any unhandled error
// used to fail completely silently: the process would just exit with no window
// and no visible explanation. These handlers make that impossible — every error
// is appended to a persistent log file and shown to the user in a dialog before
// the app exits, instead of vanishing.
function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(logFile, line);
  } catch {
    /* if we can't even write the log, there's nothing more we can do about it */
  }
  if (level === 'ERROR') console.error(line); else console.log(line);
}

function fatal(context, err) {
  const detail = err && err.stack ? err.stack : String(err);
  log('ERROR', `${context}: ${detail}`);
  try {
    dialog.showErrorBox(
      'تعذّر تشغيل البرنامج',
      `حدث خطأ أثناء ${context}:\n\n${err && err.message ? err.message : String(err)}\n\n` +
      `سجل الأخطاء الكامل محفوظ في:\n${logFile}`
    );
  } catch {
    /* if even the dialog can't be shown, the log file is the only record left */
  }
  app.exit(1);
}

process.on('uncaughtException', (err) => fatal('تشغيل البرنامج', err));
process.on('unhandledRejection', (err) => fatal('تشغيل البرنامج', err instanceof Error ? err : new Error(String(err))));

// Required only now, with the handlers above already in place, so a problem
// loading this (or any later) module is caught and logged instead of crashing
// before anything could report why.
const { autoUpdater } = require('electron-updater');

log('INFO', `بدء التشغيل — الإصدار ${app.getVersion()}, مُغلَّف: ${app.isPackaged}`);
log('INFO', `البيئة: electron=${process.versions.electron} node=${process.versions.node} napi=${process.versions.napi} ` +
  `modules(ABI)=${process.versions.modules} arch=${process.arch} platform=${process.platform}`);
log('INFO', `مجلد بيانات المستخدم: ${userDataDir}`);
log('INFO', `ملف السجل: ${logFile}`);

// When packaged, the Express backend + its own node_modules (including the native
// better-sqlite3 addon, which cannot live inside the asar archive) ship as a plain,
// unpacked "resource" next to the app rather than inside it — see electron-builder's
// extraResources config in package.json. In dev (`npm start` from this folder without
// packaging) the backend is just the sibling ../backend folder on disk.
const backendDir = app.isPackaged
  ? path.join(process.resourcesPath, 'backend')
  : path.join(__dirname, '..', 'backend');
log('INFO', `مجلد الخادم الخلفي: ${backendDir}`);

/** Resolves to the SAME cached module instance server.js's own require() of it produced
 * (Node's require cache is keyed by resolved absolute path) — used to reach into the
 * running backend from main-process event handlers (e.g. before-quit) without an HTTP
 * round-trip or re-executing the module. */
function backendModule(relPath) {
  return require('module').createRequire(path.join(backendDir, 'package.json'))(path.join(backendDir, relPath));
}

process.env.SQLITE_PATH = path.join(userDataDir, 'erp.db');
process.env.MAIN_LOG_FILE = logFile;
process.env.HOST = '127.0.0.1';
process.env.PORT = process.env.PORT || '4000';

// A JWT secret only needs to be stable across this one installation's own restarts —
// nothing else ever talks to this server — so it's generated once on first run and
// reused afterwards, rather than shipping one shared secret inside the installer.
try {
  const secretFile = path.join(userDataDir, 'jwt-secret.txt');
  if (!fs.existsSync(secretFile)) {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(secretFile, crypto.randomBytes(48).toString('hex'));
  }
  process.env.JWT_SECRET = fs.readFileSync(secretFile, 'utf8').trim();
} catch (err) {
  fatal('تجهيز مفتاح التشفير', err);
}
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '12h';

// PDF report export: the backend's export service renders those through Electron's
// own BrowserWindow.webContents.printToPDF() when it detects it's running inside
// Electron (see backend/src/services/export.js) — no CHROMIUM_PATH needed here.

let mainWindow;

// Printable width inside each roll size — 80mm roll printers almost universally print a
// 72mm-wide (576 dots @203dpi) area, and 58mm rolls a 48mm-wide (384 dots) area; this is a
// near-universal convention across thermal printer drivers, not something this app invents.
const PRINTABLE_WIDTH_MM = { 58: 48, 80: 72 };

ipcMain.handle('printers:list', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  return mainWindow.webContents.getPrintersAsync();
});

/** Silent print of a fully self-contained HTML document (fonts/QR embedded as data URIs —
 * see frontend/js/pos.js's buildPrintDocument()) to a specific installed printer. Renders
 * it in a hidden window sized to the configured paper's printable width, measures the
 * actual rendered content height, and prints at that exact custom page size — so the page
 * is never taller than the receipt (no trailing blank feed) nor shorter (no clipped text),
 * and margins are zeroed at the print-job level (not just in the page's own CSS). */
ipcMain.handle('print:html', async (event, { html, deviceName, copies, paperWidthSetting } = {}) => {
  if (!html) throw new Error('لا يوجد محتوى للطباعة');
  if (!deviceName) throw new Error('لم يتم اختيار طابعة في الإعدادات');
  const widthMM = PRINTABLE_WIDTH_MM[Number(paperWidthSetting)] || PRINTABLE_WIDTH_MM[80];
  const widthPx = Math.round((widthMM / 25.4) * 96);

  const printWin = new BrowserWindow({ show: false, width: widthPx, height: 600, webPreferences: { sandbox: true } });
  try {
    await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const contentHeightPx = await printWin.webContents.executeJavaScript('document.documentElement.scrollHeight');
    const heightMM = Math.max(10, (Number(contentHeightPx) || 0) / 96 * 25.4);

    await new Promise((resolve, reject) => {
      printWin.webContents.print({
        silent: true,
        deviceName,
        copies: Math.max(1, Number(copies) || 1),
        pageSize: { width: Math.round(widthMM * 1000), height: Math.round(heightMM * 1000) },
        margins: { marginType: 'none' },
      }, (success, failureReason) => {
        if (success) resolve();
        else reject(new Error(failureReason || 'تعذّرت الطباعة'));
      });
    });
    log('INFO', `طباعة صامتة ناجحة -> ${deviceName} (${copies || 1} نسخة, ${widthMM}مم × ${heightMM.toFixed(1)}مم)`);
    return { ok: true };
  } catch (err) {
    log('ERROR', `فشلت الطباعة الصامتة -> ${deviceName}: ${err.message}`);
    throw err;
  } finally {
    if (!printWin.isDestroyed()) printWin.destroy();
  }
});

function buildMenu() {
  const template = [
    {
      label: 'عرض',
      submenu: [
        { role: 'reload', label: 'إعادة التحميل' },
        { role: 'toggleDevTools', label: 'أدوات المطورين' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'الحجم الافتراضي' },
        { role: 'zoomIn', label: 'تكبير' },
        { role: 'zoomOut', label: 'تصغير' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'ملء الشاشة' },
      ],
    },
    {
      label: 'مساعدة',
      submenu: [
        {
          label: 'التحقق من وجود تحديث',
          click: () => checkForUpdates(true),
        },
        {
          label: 'عن البرنامج',
          click: () => dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'عن البرنامج',
            message: `نظام المحاسبة ونقاط البيع\nالإصدار ${app.getVersion()}`,
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// A native addon that is incompatible with this Electron build (wrong ABI, or a
// Node-API version newer than Electron's embedded Node supports) does not throw a
// catchable JS error — it takes the whole process down (segfault / access
// violation), leaving nothing in the log but the last line written before it.
// So before touching better-sqlite3 in this process, load it and open an
// in-memory database in a throwaway child process running this same executable
// as plain Node (ELECTRON_RUN_AS_NODE). If the child dies, we report exactly why
// and exit cleanly instead of crashing silently.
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
  const backendRequire = require('module').createRequire(path.join(backendDir, 'package.json'));

  log('INFO', `1/7 التحقق من مسار قاعدة البيانات: ${process.env.SQLITE_PATH}`);
  checkDbDirWritable(process.env.SQLITE_PATH);

  const sqlitePath = backendRequire.resolve('better-sqlite3');
  const sqlitePkgDir = path.dirname(backendRequire.resolve('better-sqlite3/package.json'));
  const sqliteVersion = JSON.parse(fs.readFileSync(path.join(sqlitePkgDir, 'package.json'), 'utf8')).version;
  const prebuild = path.join(sqlitePkgDir, 'prebuilds', `${process.platform}-${process.arch}.node`);
  const compiled = path.join(sqlitePkgDir, 'build', 'Release', 'better_sqlite3.node');
  log('INFO', `2/7 better-sqlite3 ${sqliteVersion} في ${sqlitePath} — ` +
    `prebuild=${fs.existsSync(prebuild) ? prebuild : 'غير موجود'}, build/Release=${fs.existsSync(compiled) ? compiled : 'غير موجود'}, ` +
    `داخل asar: ${sqlitePath.includes('.asar' + path.sep)}`);
  probeSqliteInChildProcess();

  log('INFO', '3/7 تحميل better-sqlite3 داخل العملية الرئيسية...');
  backendRequire('better-sqlite3');
  log('INFO', '    تم تحميل better-sqlite3');

  log('INFO', `4/7 فتح قاعدة البيانات (db/pool.js)...`);
  require(path.join(backendDir, 'src', 'db', 'pool.js'));
  log('INFO', '    تم فتح قاعدة البيانات');

  log('INFO', '5/7 تحميل الخادم الخلفي (server.js) وبدء الاستماع...');
  const { ready, server } = require(path.join(backendDir, 'src', 'server.js'));
  log('INFO', '    تم تحميل server.js');
  // server.js never listens for 'error' itself — without this, a port already in
  // use would leave `ready` pending forever instead of failing loudly.
  const listening = new Promise((resolve, reject) => {
    ready.then(resolve);
    server.once('error', (err) => reject(new Error(`تعذّر الاستماع على ${process.env.HOST}:${process.env.PORT}: ${err.message}`)));
  });

  log('INFO', '6/7 تطبيق ترحيلات قاعدة البيانات (migrations)...');
  // Migrations run on every launch — new ones (added by a future update) apply
  // automatically to the customer's existing database; already-applied ones are
  // skipped, so nothing already there is ever touched or lost.
  require(path.join(backendDir, 'scripts', 'migrate.js')).runMigrations();
  log('INFO', '    الترحيلات مكتملة');

  log('INFO', '7/7 التأكد من وجود حساب المدير (seed) وانتظار جهوزية الخادم...');
  const seedResult = await require(path.join(backendDir, 'scripts', 'seed.js')).runSeed();
  log('INFO', `    عدد المستخدمين: ${seedResult.userCount}, تم إنشاء حساب مدير افتراضي الآن: ${seedResult.adminCreated}`);
  const result = await listening;
  log('INFO', `الخادم جاهز على ${result.host}:${result.port}`);
  return result;
}

async function createWindow() {
  const { port, host } = await bootBackend();

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: 'نظام المحاسبة ونقاط البيع',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: false,
    webPreferences: { contextIsolation: true, preload: path.join(__dirname, 'preload.js') },
  });
  buildMenu();
  log('INFO', 'إنشاء النافذة الرئيسية...');
  mainWindow.loadURL(`http://${host}:${port}/`);
  mainWindow.webContents.on('did-finish-load', () => log('INFO', 'تم تحميل الواجهة بنجاح'));
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => log('ERROR', `فشل تحميل الواجهة: ${code} ${desc}`));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // The POS print flow opens plain same-origin popup windows for the receipt and
    // kitchen-ticket print jobs — let those open as real (child) BrowserWindows so
    // window.print() inside them works exactly as it does in a normal browser.
    if (url.startsWith('http://127.0.0.1') || url === 'about:blank' || url === '') return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function checkForUpdates(manual) {
  autoUpdater.checkForUpdates().catch((err) => {
    if (manual) dialog.showMessageBox(mainWindow, { type: 'error', title: 'التحديثات', message: `تعذّر التحقق من وجود تحديث: ${err.message}` });
  });
}

function setupAutoUpdater() {
  // electron-updater downloads installers under the OS's *local* app-cache directory
  // (os.homedir()/AppData/Local/<app name> on Windows), never under userData (which is
  // *roaming* AppData and holds erp.db + logs) — a completely separate directory tree, so
  // an update download/install can never touch the database file. Logged here, rather than
  // just asserted in a comment, so it's verifiable in main.log on every real launch.
  const updaterCacheBase = process.platform === 'win32'
    ? (process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'))
    : process.platform === 'darwin' ? path.join(require('os').homedir(), 'Library', 'Caches') : (process.env.XDG_CACHE_HOME || path.join(require('os').homedir(), '.cache'));
  log('INFO', `تأكيد: مجلد تنزيل التحديثات (${path.join(updaterCacheBase, app.getName())}) منفصل تماماً عن مجلد بيانات المستخدم (${userDataDir}) — التحديث التلقائي لا يمس قاعدة البيانات`);

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-downloaded', (info) => {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'تحديث جاهز',
      message: `تم تنزيل تحديث جديد (الإصدار ${info.version}). إعادة تشغيل البرنامج الآن لتثبيته؟`,
      buttons: ['تحديث الآن', 'لاحقاً'],
      defaultId: 0,
      cancelId: 1,
    }).then((result) => {
      if (result.response === 0) autoUpdater.quitAndInstall();
    });
  });
  autoUpdater.on('error', (err) => log('ERROR', `auto-update: ${err && err.stack ? err.stack : err}`));

  // Check once shortly after launch, then periodically in the background — a
  // restaurant's till PC is typically left running for a whole shift or longer, so
  // relying on "check on startup" alone could miss updates for days at a time.
  checkForUpdates(false);
  setInterval(() => checkForUpdates(false), 2 * 60 * 60 * 1000);
}

if (process.argv.includes('--selftest')) {
  // Run headless in CI, against the actual packaged build, before it is ever
  // published: boots the real backend (including loading the native
  // better-sqlite3 addon from the packaged resources) with no window, and
  // exits 0/1 so the release workflow can fail the build instead of shipping
  // an installer that would silently crash on a customer's machine. See
  // .github/workflows/release-windows.yml's "Self-test the packaged app" step.
  app.whenReady().then(async () => {
    await bootBackend();
    log('INFO', 'SELFTEST_OK');
    app.exit(0);
  }).catch((err) => {
    log('ERROR', `SELFTEST_FAILED: ${err && err.stack ? err.stack : err}`);
    app.exit(1);
  });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });

    app.whenReady().then(async () => {
      await createWindow();
      if (app.isPackaged) setupAutoUpdater();
      app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
    }).catch((err) => fatal('بدء التشغيل', err));

    app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

    // Fallback for the "backup on close" default (no fixed daily backup time configured):
    // best-effort, time-boxed so a stuck or slow backup never prevents the app from
    // actually closing. A no-op if a daily_time IS configured, or if today's auto-backup
    // already ran (see backupScheduler.runFallbackBackupOnQuit).
    let quitBackupDone = false;
    app.on('before-quit', (event) => {
      if (quitBackupDone || !app.isPackaged) return;
      event.preventDefault();
      quitBackupDone = true;
      const timeout = new Promise((resolve) => setTimeout(resolve, 5000));
      Promise.race([
        backendModule(path.join('src', 'services', 'backupScheduler.js')).runFallbackBackupOnQuit()
          .catch((err) => log('ERROR', `fallback backup on quit: ${err.message}`)),
        timeout,
      ]).finally(() => app.quit());
    });
  }
}
