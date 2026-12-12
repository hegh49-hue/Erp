// A small request/response bridge the backend uses to reach Electron-only capabilities
// (native save/open dialogs, PDF rendering via a hidden BrowserWindow, app relaunch) when
// it is running inside the forked utilityProcess electron/backendHost.js spawns — see
// electron/main.js. A utilityProcess has no access to the full Electron API (no app/
// dialog/BrowserWindow), only `process.parentPort` for messaging its parent, which DOES
// have that access. This module turns that messaging channel into plain async calls so
// backup.js/export.js don't need to know anything changed.
//
// Only usable when ERP_DESKTOP_BRIDGE=1 (set by backendHost.js) and process.parentPort
// exists; everywhere else (Docker/dev/CI's plain `node src/server.js`) isAvailable()
// returns false and callers fall back to their non-Electron behaviour, exactly as before.

let nextId = 1;
const pending = new Map();

function isAvailable() {
  return process.env.ERP_DESKTOP_BRIDGE === '1' && !!process.parentPort;
}

if (isAvailable()) {
  process.parentPort.on('message', (event) => {
    const msg = event.data;
    if (!msg || msg.__bridgeResponse !== true) return; // not a bridge reply — ignore, other code owns it
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.ok) waiter.resolve(msg.result);
    else waiter.reject(new Error(msg.error || 'فشل الاتصال بعملية الواجهة الرئيسية'));
  });
}

/** Calls `method` in the main process with `args`, waiting up to `timeoutMs` for a reply —
 * a hung/closed main process (e.g. mid-shutdown) must never leave backend code waiting
 * forever on a dialog that will never be answered. */
function call(method, args, timeoutMs = 30000) {
  if (!isAvailable()) return Promise.reject(new Error('جسر الاتصال بالواجهة الرئيسية غير متاح'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`انتهت المهلة في انتظار رد الواجهة الرئيسية (${method})`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    process.parentPort.postMessage({ __bridgeRequest: true, id, method, args });
  });
}

module.exports = {
  isAvailable,
  getPath: (name) => call('getPath', { name }),
  showSaveDialog: (options) => call('showSaveDialog', { options }),
  showOpenDialog: (options) => call('showOpenDialog', { options }),
  relaunchAndExit: () => call('relaunchAndExit', {}),
  /** Renders `html` to a PDF Buffer via a hidden BrowserWindow in the main process —
   * printToPDF's result crosses the bridge as a Uint8Array (structured-clone safe) and is
   * converted back to a Buffer here, transparently to callers. */
  printToPdf: async (html, options) => Buffer.from(await call('printToPdf', { html, options }, 60000)),
};
