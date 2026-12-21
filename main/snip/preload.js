'use strict';

// Preload for the screen snip overlay (src/snip.html). It only gets the
// screenshot and reports the chosen rectangle back.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snip', {
  onInit: (cb) => ipcRenderer.on('x:snip:init', (_e, data) => cb(data)),
  select: (rect) => ipcRenderer.send('x:snip:select', rect),
  cancel: () => ipcRenderer.send('x:snip:cancel'),
});
