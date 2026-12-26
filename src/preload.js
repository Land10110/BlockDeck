'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('deck', {
  // Errors lose their code when they cross this bridge, so the page gets the plain result and unwraps it.
  call: (method, ...args) => ipcRenderer.invoke('api', method, args),
  on: (fn) => { ipcRenderer.on('event', (_, name, ...args) => fn(name, ...args)); },
  pathOf: (file) => webUtils.getPathForFile(file),
});
