const { contextBridge, ipcRenderer } = require('electron');

// The only Node/Electron surface exposed to the renderer — just enough for silent thermal
// receipt printing (frontend/js/pos.js, settings.js), nothing else. contextIsolation stays
// on, so the renderer (plain browser JS, same as the Docker/dev build) never gets direct
// access to ipcRenderer, Node globals, or the filesystem.
contextBridge.exposeInMainWorld('electronPrint', {
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  printHtml: (options) => ipcRenderer.invoke('print:html', options),
});
