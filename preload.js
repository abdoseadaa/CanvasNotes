'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cn', {
  loadLibrary: () => ipcRenderer.invoke('lib:load'),
  saveLibrary: (lib) => ipcRenderer.invoke('lib:save', lib),
  loadBoard: (id) => ipcRenderer.invoke('board:load', id),
  saveBoard: (board) => ipcRenderer.invoke('board:save', board),
  deleteBoard: (id) => ipcRenderer.invoke('board:delete', id),
  saveMedia: (bytes, ext) => ipcRenderer.invoke('media:save', bytes, ext),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  revealLibrary: () => ipcRenderer.invoke('lib:reveal'),
  setTheme: (t) => ipcRenderer.invoke('theme:set', t),
  videoInfo: (url) => ipcRenderer.invoke('video:info', url),
  onFlushRequest: (cb) => {
    ipcRenderer.on('app:flush', async () => {
      try { await cb(); } catch (err) { console.error(err); }
      ipcRenderer.send('app:flushed');
    });
  },
});
