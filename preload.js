'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Feature channels all start with "x:" (see main/features/).
const isFeatureChannel = (c) => typeof c === 'string' && c.startsWith('x:');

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

  /** Call a feature handler in the main process. */
  invoke: (channel, ...args) => {
    if (!isFeatureChannel(channel)) return Promise.reject(new Error(`Not a feature channel: ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  /** Listen for a feature event from the main process. Returns an unsubscribe function. */
  on: (channel, cb) => {
    if (!isFeatureChannel(channel)) return () => {};
    const fn = (_e, ...args) => cb(...args);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  /** Real path of a dropped/picked File (empty string if none). */
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
});
