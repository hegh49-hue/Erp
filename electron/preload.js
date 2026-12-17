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

contextBridge.exposeInMainWorld('electronApp', {
  getPrefs: () => ipcRenderer.invoke('app:getPrefs'),
  setLowSpecMode: (enabled) => ipcRenderer.invoke('app:setLowSpecMode', enabled),
  restartNow: () => ipcRenderer.invoke('app:restartNow'),
  openLogsFolder: () => ipcRenderer.invoke('app:openLogsFolder'),
  exportLogsZip: () => ipcRenderer.invoke('app:exportLogsZip'),
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
});
