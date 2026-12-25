const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { app, BrowserWindow, Menu, dialog, shell, ipcMain, utilityProcess } = require('electron');

const appStartTs = Date.now();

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
const prefsFile = path.join(userDataDir, 'prefs.json');
const backendPidFile = path.join(userDataDir, 'backend.pid');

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
function phase(name) { log('INFO', `⏱ ${name}: +${Date.now() - appStartTs}ms`); }

// ---------- Local, DB-independent prefs (وضع الأجهزة الضعيفة + crash-loop counter) ----------
// Deliberately NOT stored in the SQLite database: disableHardwareAcceleration() must be
// called before the app is "ready", long before the backend (and its database) exists.
function readPrefs() {
  try { return { lowSpecMode: false, consecutiveFailures: 0, ...JSON.parse(fs.readFileSync(prefsFile, 'utf8')) }; }
  catch { return { lowSpecMode: false, consecutiveFailures: 0 }; }
}
function writePrefs(p) {
  try { fs.mkdirSync(userDataDir, { recursive: true }); fs.writeFileSync(prefsFile, JSON.stringify(p)); } catch { /* best effort */ }
}
let prefs = readPrefs();
if (prefs.lowSpecMode) {
  app.disableHardwareAcceleration();
  log('INFO', 'وضع الأجهزة الضعيفة مفعّل — تم تعطيل تسريع العتاد (GPU)');
}
function recordFailure() {
  prefs = { ...readPrefs(), consecutiveFailures: (readPrefs().consecutiveFailures || 0) + 1 };
  writePrefs(prefs);
}
function recordSuccess() {
  prefs = { ...readPrefs(), consecutiveFailures: 0 };
  writePrefs(prefs);
}

function fatal(context, err) {
  const detail = err && err.stack ? err.stack : String(err);
  log('ERROR', `${context}: ${detail}`);
  recordFailure();
  try { if (backendProcess && !backendProcess.killed) backendProcess.kill(); } catch { /* best effort */ }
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

// Same file frontend/js/vendorInfo.js loads as a plain <script> in the renderer — required
// here too (this is a separate, plain-Node process) so "عن البرنامج" shows the exact same
// owner/vendor notice from the one place it's defined.
const frontendDir = app.isPackaged
  ? path.join(process.resourcesPath, 'frontend')
  : path.join(__dirname, '..', 'frontend');
const VendorInfo = require(path.join(frontendDir, 'js', 'vendorInfo.js'));

process.env.SQLITE_PATH = path.join(userDataDir, 'erp.db');
process.env.MAIN_LOG_FILE = logFile;
process.env.HOST = '127.0.0.1';
// 0 = ask the OS for a free ephemeral port instead of a fixed one — nothing outside this
// app needs to know the port in advance (see backend/src/server.js + backendHost.js's
// 'ready' message), so a previous crashed instance still holding port 4000 can never
// block this one from starting.
process.env.PORT = '0';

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

let mainWindow;
let splashWindow;
let backendProcess = null;
let memoryLogTimer = null;

// ---------- Orphan backend detection (point 2) ----------
// requestSingleInstanceLock (below) stops two Electron MAIN processes from ever running
// together, but it can't stop a previous run's *backend* child from surviving a hard kill
// of the main process (Task Manager "End task", a power cut, a driver crash) — Windows
// does not automatically clean up child processes when their parent dies. So before
// forking a fresh backend, check whether the last run's pid is still alive and, if so,
// kill it — otherwise it could still be holding the SQLite file (or the old port) open.
function killOrphanBackend() {
  let info;
  try { info = JSON.parse(fs.readFileSync(backendPidFile, 'utf8')); } catch { return; }
  if (!info || !info.pid) return;
  let alive = true;
  try { process.kill(info.pid, 0); } catch { alive = false; }
  if (!alive) { try { fs.unlinkSync(backendPidFile); } catch { /* already gone */ } return; }
  log('WARN', `عملية خادم خلفي سابقة عالقة (pid=${info.pid}) من تشغيل سابق — جارٍ إنهاؤها...`);
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(info.pid), '/F', '/T']);
    else process.kill(info.pid, 'SIGKILL');
    log('INFO', `تم إنهاء العملية العالقة (pid=${info.pid})`);
  } catch (err) {
    log('ERROR', `تعذّر إنهاء العملية العالقة (pid=${info.pid}): ${err.message}`);
  }
  try { fs.unlinkSync(backendPidFile); } catch { /* already gone */ }
}

// ---------- Bridge: lets the backend process (which has no Electron API of its own)
// ask this main process for native dialogs / PDF rendering / relaunch — see
// backend/src/electronBridge.js for the other end of this channel. ----------
async function handleBridgeMethod(method, args) {
  switch (method) {
    case 'getPath': return app.getPath(args.name);
    case 'showSaveDialog': return dialog.showSaveDialog(args.options);
    case 'showOpenDialog': return dialog.showOpenDialog(args.options);
    case 'relaunchAndExit': app.relaunch(); app.exit(0); return true;
    case 'printToPdf': {
      const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
      try {
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(args.html));
        const buf = await win.webContents.printToPDF(args.options || {});
        return new Uint8Array(buf); // structured-clone-safe across the utilityProcess boundary
      } finally {
        if (!win.isDestroyed()) win.destroy();
      }
    }
    default: throw new Error(`طلب غير معروف من الخادم الخلفي: ${method}`);
  }
}
function wireBridge(child) {
  child.on('message', async (msg) => {
    if (!msg || !msg.__bridgeRequest) return;
    try {
      const result = await handleBridgeMethod(msg.method, msg.args);
      child.postMessage({ __bridgeResponse: true, id: msg.id, ok: true, result });
    } catch (err) {
      child.postMessage({ __bridgeResponse: true, id: msg.id, ok: false, error: err.message });
    }
  });
}

// ---------- Fork the backend into its own process (point 3) ----------
// This is the actual fix for the freezes: better-sqlite3 is synchronous, and running the
// Express backend in-process (as this app used to) meant a slow query blocked the very
// event loop that pumps the main window's native message loop — Windows then shows the
// window as "لا يستجيب" and the single-instance-lock 'second-instance' handler (which
// needs that same event loop to run) never gets a chance to focus it either, so clicking
// the icon again looks like it does nothing.
const BOOT_TIMEOUT_MS = Number(process.env.ERP_BOOT_TIMEOUT_MS) || (process.argv.includes('--selftest') ? 70000 : 45000);
function startBackend() {
  killOrphanBackend();
  phase('بدء تشغيل عملية الخادم الخلفي');
  const child = utilityProcess.fork(path.join(__dirname, 'backendHost.js'), [], {
    serviceName: 'erp-backend',
    stdio: 'pipe',
    env: {
      ...process.env,
      ERP_BACKEND_DIR: backendDir,
      ERP_DESKTOP_BRIDGE: '1',
      ERP_START_TIME: String(appStartTs),
    },
  });
  backendProcess = child;
  if (child.stdout) child.stdout.on('data', (buf) => log('INFO', `[backend stdout] ${buf.toString().trim()}`));
  if (child.stderr) child.stderr.on('data', (buf) => log('ERROR', `[backend stderr] ${buf.toString().trim()}`));
  child.once('spawn', () => {
    try { fs.writeFileSync(backendPidFile, JSON.stringify({ pid: child.pid })); } catch { /* best effort */ }
  });
  child.on('exit', (code) => {
    if (!shuttingDown) log('ERROR', `توقفت عملية الخادم الخلفي بشكل غير متوقع (exit code ${code})`);
    try { fs.unlinkSync(backendPidFile); } catch { /* already gone */ }
  });
  wireBridge(child);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`تعذّر بدء الخادم الخلفي خلال ${Math.round(BOOT_TIMEOUT_MS / 1000)} ثانية — قد يكون الجهاز بطيئاً جداً أو هناك خلل عالق`));
    }, BOOT_TIMEOUT_MS);
    child.on('message', (msg) => {
      if (!msg || (!('type' in msg))) return;
      if (msg.type === 'ready') { clearTimeout(timer); phase('الخادم الخلفي جاهز'); resolve({ port: msg.port, host: msg.host }); }
      else if (msg.type === 'boot-error') { clearTimeout(timer); reject(new Error(msg.message)); }
    });
  });
}

let shuttingDown = false;
function shutdownBackend({ runFallbackBackup } = {}) {
  if (!backendProcess || backendProcess.killed) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { try { backendProcess.kill(); } catch { /* already dead */ } resolve(); };
    const timer = setTimeout(done, 6000);
    backendProcess.once('message', (msg) => {
      if (msg && msg.type === 'shutdown-ack') { clearTimeout(timer); resolve(); }
    });
    backendProcess.once('exit', () => { clearTimeout(timer); resolve(); });
    try { backendProcess.postMessage({ type: 'shutdown', runFallbackBackup: !!runFallbackBackup }); } catch { clearTimeout(timer); done(); }
  });
}

// ---------- Printing (point 5): must never hang the whole app if a thermal printer is
// off/disconnected — every call gets a hard timeout and a graceful Arabic error instead.
const PRINTABLE_WIDTH_MM = { 58: 48, 80: 72 };
const PRINT_TIMEOUT_MS = 15000;

ipcMain.handle('printers:list', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  return mainWindow.webContents.getPrintersAsync();
});

ipcMain.handle('print:html', async (event, { html, deviceName, copies, paperWidthSetting } = {}) => {
  if (!html) throw new Error('لا يوجد محتوى للطباعة');
  if (!deviceName) throw new Error('لم يتم اختيار طابعة في الإعدادات');
  const widthMM = PRINTABLE_WIDTH_MM[Number(paperWidthSetting)] || PRINTABLE_WIDTH_MM[80];
  const widthPx = Math.round((widthMM / 25.4) * 96);

  let printWin = null;
  const work = (async () => {
    printWin = new BrowserWindow({ show: false, width: widthPx, height: 600, webPreferences: { sandbox: true } });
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
  })();

  const timeout = new Promise((_, reject) => setTimeout(
    () => reject(new Error('الطابعة غير متاحة — انتهت المهلة (تحقّق من اتصال الطابعة وتشغيلها)')),
    PRINT_TIMEOUT_MS
  ));

  try {
    return await Promise.race([work, timeout]);
  } catch (err) {
    log('ERROR', `فشلت الطباعة الصامتة -> ${deviceName}: ${err.message}`);
    throw err;
  } finally {
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
  }
});

// ---------- الميزان الإلكتروني (اختياري بالكامل، طلب D — خضار وفواكه): يتطلب حزمة
// serialport الأصلية (native addon) التي لا يمكن اختبار بنائها الفعلي لنسخة Electron هذه
// إلا على بيئة ويندوز حقيقية — انظر ملاحظة التقرير النهائي. كل مسار هنا معزول تماماً خلف
// require داخلي محاط بـ try/catch: غياب الحزمة، أو فشل تحميلها، أو عدم استجابة الميزان، كلها
// ترجع {ok:false, error} بدل رمي استثناء يوقف الطلب — الكاشير يعمل بشكل طبيعي تماماً دون أي
// ميزان مُعَدّ إطلاقاً، ولا شيء آخر في التطبيق يعتمد على هذه الحزمة.
const SCALE_READ_TIMEOUT_MS = 2500;
function loadSerialPort() {
  try { return require('serialport').SerialPort; } catch { return null; }
}
ipcMain.handle('scale:listPorts', async () => {
  const SerialPort = loadSerialPort();
  if (!SerialPort) return [];
  try { return (await SerialPort.list()).map((p) => p.path); } catch { return []; }
});
ipcMain.handle('scale:readWeight', async (event, { port, baudRate, format } = {}) => {
  const SerialPort = loadSerialPort();
  if (!SerialPort) return { ok: false, error: 'حزمة تشغيل الميزان غير متاحة في هذا التثبيت' };
  if (!port) return { ok: false, error: 'لم يُحدَّد منفذ الميزان في الإعدادات' };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => { if (!settled) { settled = true; try { sp.close(); } catch {} resolve(result); } };
    const timer = setTimeout(() => finish({ ok: false, error: 'انتهت مهلة القراءة من الميزان' }), SCALE_READ_TIMEOUT_MS);
    let sp;
    try {
      sp = new SerialPort({ path: port, baudRate: Number(baudRate) || 9600 });
    } catch (err) { clearTimeout(timer); finish({ ok: false, error: err.message }); return; }
    sp.on('error', (err) => { clearTimeout(timer); finish({ ok: false, error: err.message }); });
    sp.on('data', (chunk) => {
      // نمط "simple" (الافتراضي والوحيد المدعوم حالياً): أول رقم عشري في النص الوارد —
      // يغطي غالبية الموازين التي تبث القراءة كنص متكرر؛ ميزان بتنسيق مختلف (format آخر)
      // يحتاج دعماً مخصصاً لاحقاً حين يتوفر جهاز حقيقي لاختباره.
      const text = chunk.toString('utf8');
      const match = text.match(/-?\d+(\.\d+)?/);
      if (match) { clearTimeout(timer); finish({ ok: true, weight: parseFloat(match[0]) }); }
    });
  });
});

// ---------- Low-spec mode / logs tools (points 7 & 8), exposed to the renderer via preload
ipcMain.handle('app:getPrefs', () => ({ lowSpecMode: !!readPrefs().lowSpecMode }));
ipcMain.handle('app:setLowSpecMode', (event, enabled) => {
  writePrefs({ ...readPrefs(), lowSpecMode: !!enabled });
  return { ok: true };
});
ipcMain.handle('app:restartNow', () => { app.relaunch(); app.exit(0); });
ipcMain.handle('app:openLogsFolder', () => shell.openPath(logsDir));
ipcMain.handle('app:getVersion', () => app.getVersion());
ipcMain.handle('app:exportLogsZip', async () => {
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'تصدير سجل الأخطاء',
    defaultPath: `erp-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.log.gz`,
    filters: [{ name: 'سجل مضغوط', extensions: ['gz'] }],
  });
  if (canceled || !filePath) return { cancelled: true };
  const content = fs.existsSync(logFile) ? fs.readFileSync(logFile) : Buffer.from('(no log file yet)');
  fs.writeFileSync(filePath, zlib.gzipSync(content));
  return { path: filePath };
});

// ---------- Memory logging (point 7): one line/minute per process, so a slow leak on a
// weak machine shows up in main.log instead of only as an eventual freeze. ----------
function logMemoryUsage() {
  try {
    const metrics = app.getAppMetrics();
    const summary = metrics.map((m) => `${m.type}${m.serviceName ? `(${m.serviceName})` : ''}:${Math.round((m.memory.workingSetSize || 0) / 1024)}MB`).join(' | ');
    log('INFO', `MEM ${summary}`);
    const total = metrics.reduce((s, m) => s + (m.memory.workingSetSize || 0), 0) / 1024;
    if (total > 1536) log('WARN', `استهلاك الذاكرة الإجمالي مرتفع: ${Math.round(total)}MB — راجع السجل لاحتمال وجود تسرّب ذاكرة`);
  } catch (err) {
    log('ERROR', `logMemoryUsage: ${err.message}`);
  }
}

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
        // Label itself carries the version — no click needed, always visible at a glance.
        { label: `رقم الإصدار: ${app.getVersion()}`, enabled: false },
        { type: 'separator' },
        { label: 'التحقق من وجود تحديث', click: () => checkForUpdates(true) },
        // userDataDir already contains BOTH the database and the logs/ subfolder, so
        // opening it once shows everything in the same Explorer window — one unambiguous
        // item instead of the two separate ones this used to be.
        { label: 'فتح مجلد السجلات والبيانات', click: () => shell.openPath(userDataDir) },
        {
          label: 'عن البرنامج',
          click: () => dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'عن البرنامج',
            message: `نظام المحاسبة ونقاط البيع\n${VendorInfo.versionLine(app.getVersion())}`,
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Splash window (point 4): shown immediately on launch, before the backend is
// anywhere near ready, so double-clicking the icon always gives instant visible feedback
// instead of several silent seconds (or, on a weak machine, much longer) of nothing. ----------
function showSplash() {
  splashWindow = new BrowserWindow({
    width: 360, height: 220, frame: false, resizable: false, movable: false,
    center: true, show: true, backgroundColor: '#2C5A7A', skipTaskbar: true,
    webPreferences: { sandbox: true },
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'), { query: { v: app.getVersion() } });
  splashWindow.on('closed', () => { splashWindow = null; });
}
function setSplashStatus(text) {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  splashWindow.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(text)})`).catch(() => {});
}

async function createWindow() {
  setSplashStatus('جارٍ تشغيل الخادم الخلفي...');
  const { port, host } = await startBackend();

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: 'نظام المحاسبة ونقاط البيع',
    icon: path.join(__dirname, 'build', 'icon.png'),
    show: false,
    autoHideMenuBar: false,
    webPreferences: { contextIsolation: true, preload: path.join(__dirname, 'preload.js') },
  });
  buildMenu();
  log('INFO', 'إنشاء النافذة الرئيسية...');
  mainWindow.loadURL(`http://${host}:${port}/`);
  mainWindow.once('ready-to-show', () => {
    phase('ظهور النافذة الرئيسية');
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
    mainWindow.show();
    recordSuccess();
  });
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

  if (!memoryLogTimer) { logMemoryUsage(); memoryLogTimer = setInterval(logMemoryUsage, 60 * 1000); }
}

function checkForUpdates(manual) {
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('انتهت مهلة التحقق من التحديث')), 20000));
  Promise.race([autoUpdater.checkForUpdates(), timeout]).catch((err) => {
    log('ERROR', `auto-update check: ${err.message}`);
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

  // Deferred a full minute past startup (point 6) — checking for updates the instant the
  // app opens competes with the backend/window for CPU and network right when a weak
  // machine needs both least interrupted; a restaurant's till PC is typically left running
  // for a whole shift or longer anyway, so there is no real urgency to check immediately.
  setTimeout(() => checkForUpdates(false), 60 * 1000);
  setInterval(() => checkForUpdates(false), 2 * 60 * 60 * 1000);
}

// ---------- Safe mode (point 8): two startup failures in a row means something is
// structurally wrong (incompatible printer driver hook, a corrupt database, antivirus
// quarantining the native module...) — silently retrying a third time helps no one, so
// offer a clear way to grab the logs instead of just trying (and failing) again. ----------
function showSafeModeDialog() {
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const result = dialog.showMessageBoxSync({
      type: 'warning',
      title: 'وضع آمن — تعذّر التشغيل مرتين متتاليتين',
      message: 'فشل تشغيل البرنامج آخر مرتين على التوالي.',
      detail: `يمكنك فتح مجلد السجلات أو تصدير نسخة مضغوطة من السجل لإرسالها للدعم الفني، أو محاولة التشغيل العادي مرة أخرى.\n\nمجلد السجلات:\n${logsDir}`,
      buttons: ['محاولة تشغيل عادي', 'فتح مجلد السجلات', 'تصدير سجل مضغوط', 'إغلاق'],
      defaultId: 0,
      cancelId: 3,
      noLink: true,
    });
    if (result === 0) return true; // proceed with a normal boot attempt
    if (result === 1) { shell.openPath(logsDir); continue; }
    if (result === 2) {
      try {
        const { filePath, canceled } = dialog.showSaveDialogSync({
          title: 'تصدير سجل الأخطاء',
          defaultPath: `erp-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.log.gz`,
          filters: [{ name: 'سجل مضغوط', extensions: ['gz'] }],
        }) || {};
        if (!canceled && filePath) {
          const content = fs.existsSync(logFile) ? fs.readFileSync(logFile) : Buffer.from('(no log file yet)');
          fs.writeFileSync(filePath, zlib.gzipSync(content));
        }
      } catch (err) { log('ERROR', `export logs from safe-mode dialog: ${err.message}`); }
      continue;
    }
    return false; // إغلاق / closed the dialog
  }
}

if (process.argv.includes('--selftest')) {
  // Run headless in CI, against the actual packaged build, before it is ever
  // published: boots the real backend (including loading the native
  // better-sqlite3 addon from the packaged resources) with no window, and
  // exits 0/1 so the release workflow can fail the build instead of shipping
  // an installer that would silently crash on a customer's machine. See
  // .github/workflows/release-windows.yml's "Self-test the packaged app" step.
  app.whenReady().then(async () => {
    const { port, host } = await startBackend();
    log('INFO', `SELFTEST_OK (${host}:${port})`);
    console.log('SELFTEST_OK');
    shuttingDown = true;
    await shutdownBackend({ runFallbackBackup: false });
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
      if (splashWindow && !splashWindow.isDestroyed()) { splashWindow.focus(); return; }
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });

    app.whenReady().then(async () => {
      phase('بدء التطبيق (app ready)');
      if (prefs.consecutiveFailures >= 2) {
        const proceed = showSafeModeDialog();
        if (!proceed) { app.exit(0); return; }
      }
      showSplash();
      phase('ظهور نافذة التحميل');
      try {
        await createWindow();
      } catch (err) {
        if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
        throw err;
      }
      if (app.isPackaged) setupAutoUpdater();
      app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
    }).catch((err) => fatal('بدء التشغيل', err));

    app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

    // Ensure the backend child process is fully torn down (and, best-effort, gets a last
    // chance to take its "on close" fallback backup) before the app actually exits —
    // point 2's "عند إغلاق التطبيق" requirement. Time-boxed so a stuck backend can never
    // prevent the app from closing.
    let quitHandled = false;
    app.on('before-quit', (event) => {
      if (quitHandled) return;
      event.preventDefault();
      quitHandled = true;
      shuttingDown = true;
      if (memoryLogTimer) clearInterval(memoryLogTimer);
      shutdownBackend({ runFallbackBackup: app.isPackaged }).finally(() => {
        try { fs.unlinkSync(backendPidFile); } catch { /* already gone */ }
        app.quit();
      });
    });

    // Last-resort guarantee: even if before-quit's graceful path above never completes
    // for some reason, never leave the backend process (and its open SQLite handle)
    // running after the app itself is gone.
    app.on('will-quit', () => {
      try { if (backendProcess && !backendProcess.killed) backendProcess.kill(); } catch { /* already dead */ }
      try { fs.unlinkSync(backendPidFile); } catch { /* already gone */ }
    });
  }
}
