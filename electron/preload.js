const { contextBridge, ipcRenderer } = require('electron');

// The only Node/Electron surface exposed to the renderer — just enough for silent thermal
// receipt printing (frontend/js/pos.js, settings.js) and a couple of small desktop-only
// settings/support tools (frontend/js/settings.js), nothing else. contextIsolation stays
// on, so the renderer (plain browser JS, same as the Docker/dev build) never gets direct
// access to ipcRenderer, Node globals, or the filesystem.
contextBridge.exposeInMainWorld('electronPrint', {
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  printHtml: (options) => ipcRenderer.invoke('print:html', options),
});

// الميزان الإلكتروني (طلب D، خضار وفواكه) — اختياري تماماً: لا يُستدعى من الواجهة إلا عند
// إعداد منفذ ميزان فعلي من الإعدادات؛ main.js يتعامل مع أي فشل (لا منفذ، حزمة serialport غير
// متاحة، الميزان لا يستجيب) بإرجاع {ok:false, error} بدل رمي استثناء، فلا يتأثر الكاشير إطلاقاً.
contextBridge.exposeInMainWorld('electronScale', {
  readWeight: (options) => ipcRenderer.invoke('scale:readWeight', options),
  listPorts: () => ipcRenderer.invoke('scale:listPorts'),
});

contextBridge.exposeInMainWorld('electronApp', {
  getPrefs: () => ipcRenderer.invoke('app:getPrefs'),
  setLowSpecMode: (enabled) => ipcRenderer.invoke('app:setLowSpecMode', enabled),
  restartNow: () => ipcRenderer.invoke('app:restartNow'),
  openLogsFolder: () => ipcRenderer.invoke('app:openLogsFolder'),
  exportLogsZip: () => ipcRenderer.invoke('app:exportLogsZip'),
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
});
