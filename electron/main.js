const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');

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

// When packaged, the Express backend + its own node_modules (including the native
// better-sqlite3 addon, which cannot live inside the asar archive) ship as a plain,
// unpacked "resource" next to the app rather than inside it — see electron-builder's
// extraResources config in package.json. In dev (`npm start` from this folder without
// packaging) the backend is just the sibling ../backend folder on disk.
const backendDir = app.isPackaged
  ? path.join(process.resourcesPath, 'backend')
  : path.join(__dirname, '..', 'backend');
log('INFO', `مجلد الخادم الخلفي: ${backendDir}`);

process.env.SQLITE_PATH = path.join(userDataDir, 'erp.db');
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

async function bootBackend() {
  log('INFO', 'تحميل الخادم الخلفي (server.js)...');
  const { ready } = require(path.join(backendDir, 'src', 'server.js'));

  log('INFO', 'تطبيق ترحيلات قاعدة البيانات (migrations)...');
  // Migrations run on every launch — new ones (added by a future update) apply
  // automatically to the customer's existing database; already-applied ones are
  // skipped, so nothing already there is ever touched or lost.
  require(path.join(backendDir, 'scripts', 'migrate.js')).runMigrations();

  log('INFO', 'التأكد من وجود حساب المدير (seed)...');
  await require(path.join(backendDir, 'scripts', 'seed.js')).runSeed();

  log('INFO', 'انتظار جهوزية الخادم...');
  const result = await ready;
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
    webPreferences: { contextIsolation: true },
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
    console.log('SELFTEST_OK');
    app.exit(0);
  }).catch((err) => {
    console.error('SELFTEST_FAILED:', err && err.stack ? err.stack : err);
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
  }
}
