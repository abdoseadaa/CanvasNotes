'use strict';

// Auto-update from GitHub Releases (see "publish" in package.json).
// Only active in the installed app. Updates download in the background; the
// page shows an "Update ready" button, and installing restarts the app after
// the page has saved everything.

const { app, ipcMain } = require('electron');

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

exports.register = (ctx) => {
  const state = { status: 'idle', version: null, error: null, progress: 0 };
  const publish = () => ctx.send('x:update:state', { ...state, current: app.getVersion() });

  ipcMain.handle('x:update:state', () => ({ ...state, current: app.getVersion(), enabled: app.isPackaged }));

  if (!app.isPackaged) {
    ipcMain.handle('x:update:check', () => ({ ...state, status: 'dev', current: app.getVersion() }));
    ipcMain.handle('x:update:install', () => false);
    return;
  }

  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    console.error('electron-updater missing', err);
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => { state.status = 'checking'; state.error = null; publish(); });
  autoUpdater.on('update-not-available', () => { state.status = 'latest'; publish(); });
  autoUpdater.on('update-available', (info) => { state.status = 'downloading'; state.version = info.version; publish(); });
  autoUpdater.on('download-progress', (p) => { state.progress = Math.round(p.percent || 0); publish(); });
  autoUpdater.on('update-downloaded', (info) => { state.status = 'ready'; state.version = info.version; publish(); });
  autoUpdater.on('error', (err) => {
    state.status = 'error';
    state.error = String((err && err.message) || err).split('\n')[0].slice(0, 200);
    publish();
  });

  const check = () => autoUpdater.checkForUpdates().catch(() => {});

  ipcMain.handle('x:update:check', async () => {
    await check();
    return { ...state, current: app.getVersion() };
  });

  // The page saves first, then asks to install.
  ipcMain.handle('x:update:install', () => {
    if (state.status !== 'ready') return false;
    ctx.setQuitting(true);
    ctx.keepAlive = false;
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return true;
  });

  app.whenReady().then(() => {
    setTimeout(check, 8000);
    setInterval(check, CHECK_EVERY_MS);
  });
};
