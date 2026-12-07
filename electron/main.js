const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');

// When packaged, the Express backend + its own node_modules (including the native
// better-sqlite3 addon, which cannot live inside the asar archive) ship as a plain,
// unpacked "resource" next to the app rather than inside it — see electron-builder's
// extraResources config in package.json. In dev (`npm start` from this folder without
// packaging) the backend is just the sibling ../backend folder on disk.
const backendDir = app.isPackaged
  ? path.join(process.resourcesPath, 'backend')
  : path.join(__dirname, '..', 'backend');

// A customer's accounting/POS data must never live inside the app's own install
// folder (every update replaces that folder entirely) — userData survives updates,
// uninstalls-that-keep-data, and reinstalls to the same machine.
const userDataDir = app.getPath('userData');
process.env.SQLITE_PATH = path.join(userDataDir, 'erp.db');
process.env.HOST = '127.0.0.1';
process.env.PORT = process.env.PORT || '4000';

// A JWT secret only needs to be stable across this one installation's own restarts —
// nothing else ever talks to this server — so it's generated once on first run and
// reused afterwards, rather than shipping one shared secret inside the installer.
const secretFile = path.join(userDataDir, 'jwt-secret.txt');
if (!fs.existsSync(secretFile)) {
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(secretFile, crypto.randomBytes(48).toString('hex'));
}
process.env.JWT_SECRET = fs.readFileSync(secretFile, 'utf8').trim();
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

async function createWindow() {
  const { ready } = require(path.join(backendDir, 'src', 'server.js'));
  // Migrations run on every launch — new ones (added by a future update) apply
  // automatically to the customer's existing database; already-applied ones are
  // skipped, so nothing already there is ever touched or lost.
  require(path.join(backendDir, 'scripts', 'migrate.js')).runMigrations();
  await require(path.join(backendDir, 'scripts', 'seed.js')).runSeed();
  const { port, host } = await ready;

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
  mainWindow.loadURL(`http://${host}:${port}/`);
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
  autoUpdater.on('error', (err) => console.error('auto-update error:', err));

  // Check once shortly after launch, then periodically in the background — a
  // restaurant's till PC is typically left running for a whole shift or longer, so
  // relying on "check on startup" alone could miss updates for days at a time.
  checkForUpdates(false);
  setInterval(() => checkForUpdates(false), 2 * 60 * 60 * 1000);
}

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
  });

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
