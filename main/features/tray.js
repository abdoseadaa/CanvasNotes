'use strict';

// Tray icon, the Ctrl+Alt+N quick-note window, and "keep running in the tray".
//
// Quick notes go through the page whenever it is loaded, so the page's own
// save queue writes the board (no two writers race on one file). Only when
// there is no page (it crashed or hasn't loaded) does this module write the
// board file itself.

const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow, Tray, Menu, nativeImage, globalShortcut, ipcMain, screen, nativeTheme } = require('electron');

const HOTKEY = 'Control+Alt+N';

function register(ctx) {
  const { LIB, SRC, ROOT } = ctx.paths;
  let tray = null;
  let quick = null;
  let keep = false;
  let reallyQuit = false;
  let pageReady = false;
  let hotkeyOk = false;
  let toldAboutTray = false;
  let rid = 0;
  const waiting = new Map();

  // ---------- setting ----------

  ctx.readJson(path.join(LIB, 'library.json')).then((lib) => {
    if (lib && lib.settings && typeof lib.settings.keepInTray === 'boolean') setKeep(lib.settings.keepInTray);
  });

  function setKeep(v) {
    keep = !!v;
    ctx.keepAlive = keep;
  }

  // main.js asks this before closing the window. True means "hidden instead".
  ctx.closeToTray = (win) => {
    if (!keep || reallyQuit || !tray) return false;
    ctx.send('x:tray:flush');
    win.hide();
    if (!toldAboutTray) {
      toldAboutTray = true;
      try {
        tray.displayBalloon({ title: 'CanvasNotes is still running', content: 'Find it in the tray. Press Ctrl+Alt+N for a quick note.', iconType: 'none', noSound: true });
      } catch { /* balloons are optional */ }
    }
    return true;
  };

  function quitFully() {
    reallyQuit = true;
    ctx.keepAlive = false;
    if (quick && !quick.isDestroyed()) quick.destroy();
    const w = ctx.getWindow();
    // Closing goes through main.js's flush-then-close path, then the app quits.
    if (w && !w.isDestroyed()) w.close(); else app.quit();
  }

  // ---------- tray ----------

  function menuTemplate() {
    return [
      { label: 'Open CanvasNotes', click: () => ctx.showWindow() },
      { label: 'Quick note', accelerator: 'Ctrl+Alt+N', click: () => openQuick() },
      { type: 'separator' },
      { label: 'Quit', click: () => quitFully() },
    ];
  }

  function createTray() {
    let img = nativeImage.createFromPath(path.join(SRC, 'icon.png'));
    if (!img.isEmpty()) img = img.resize({ width: 32, height: 32, quality: 'best' });
    tray = new Tray(img);
    tray.setToolTip('CanvasNotes');
    tray.setContextMenu(Menu.buildFromTemplate(menuTemplate()));
    tray.on('click', () => ctx.showWindow());
  }

  // ---------- quick note window ----------

  function placeQuick() {
    const pt = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(pt).workArea;
    const [w, h] = quick.getSize();
    quick.setPosition(Math.round(wa.x + (wa.width - w) / 2), Math.round(wa.y + wa.height * 0.22));
  }

  function openQuick() {
    if (!quick || quick.isDestroyed()) {
      quick = new BrowserWindow({
        width: 520,
        height: 214,
        show: false,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        title: 'Quick note',
        icon: path.join(SRC, 'icon.png'),
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#232323' : '#ffffff',
        webPreferences: {
          preload: path.join(ROOT, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: true,
        },
      });
      quick.setAlwaysOnTop(true, 'floating');
      quick.webContents.on('will-navigate', (e) => e.preventDefault());
      quick.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      if (process.env.CANVASNOTES_USERDATA) {
        quick.webContents.on('console-message', (e, level, message) => console.log(`[quick:${e.level ?? level}] ${e.message ?? message}`));
      }
      quick.on('closed', () => { quick = null; });
      quick.loadURL('app://canvasnotes/quick.html');
      quick.once('ready-to-show', () => { placeQuick(); quick.show(); quick.focus(); quick.webContents.send('x:quick:shown'); });
      return;
    }
    placeQuick();
    quick.show();
    quick.focus();
    quick.webContents.send('x:quick:shown');
  }

  function hideQuick() {
    if (quick && !quick.isDestroyed()) quick.hide();
  }

  // ---------- saving a quick note ----------

  function viaPage(text, boardId) {
    return new Promise((resolve) => {
      const id = ++rid;
      const t = setTimeout(() => { waiting.delete(id); resolve({ ok: false, error: 'The app didn\'t answer. Your note is still here.' }); }, 8000);
      waiting.set(id, (res) => { clearTimeout(t); resolve(res); });
      ctx.send('x:quick:add', { rid: id, text, boardId });
    });
  }

  /** No page to talk to: write the board file here. */
  async function direct(text, boardId) {
    const libFile = path.join(LIB, 'library.json');
    const lib = (await ctx.readJson(libFile)) || { version: 1, boards: [], lastBoard: null, theme: 'system', sidebarCollapsed: false };
    if (!Array.isArray(lib.boards)) lib.boards = [];
    if (!lib.settings || typeof lib.settings !== 'object') lib.settings = {};
    let id = boardId && lib.boards.some((b) => b.id === boardId) ? boardId : lib.settings.inboxBoard;
    let board = ctx.validId(id) ? await ctx.boards.load(id) : null;
    if (board && board.locked === 'closed') return { ok: false, error: `"${board.title}" is locked. Open CanvasNotes to unlock it.` };
    let libChanged = false;
    if (!board) {
      const now = Date.now();
      board = { id: crypto.randomUUID(), title: 'Inbox', mode: 'tidy', createdAt: now, updatedAt: now, items: [], extra: { icon: 'lucide:inbox' } };
      id = board.id;
      lib.settings.inboxBoard = id;
      lib.boards.unshift({ id, title: 'Inbox', updatedAt: now, icon: 'lucide:inbox' });
      libChanged = true;
    }
    if (!Array.isArray(board.items)) board.items = [];
    let maxY = 0;
    let minX = Infinity;
    for (const it of board.items) {
      maxY = Math.max(maxY, (Number(it.y) || 0) + (Number(it.h) || 60));
      minX = Math.min(minX, Number(it.x) || 0);
    }
    board.items.push({
      id: crypto.randomUUID(), type: 'text', text, style: 'p', w: 300,
      x: board.items.length && Number.isFinite(minX) ? Math.round(minX) : 80,
      y: board.items.length ? Math.round(maxY + 24) : 60,
      auto: true,
    });
    board.updatedAt = Date.now();
    await ctx.boards.save(board);
    const meta = lib.boards.find((b) => b.id === id);
    if (meta) { meta.updatedAt = board.updatedAt; libChanged = true; }
    if (libChanged) await ctx.writeAtomic(libFile, JSON.stringify(lib, null, 2));
    return { ok: true, id, title: board.title || 'Untitled' };
  }

  ipcMain.handle('x:quick:save', async (_e, rawText, rawBoard) => {
    const text = String(rawText || '').replace(/\r\n?/g, '\n').slice(0, 50000);
    if (!text.trim()) return { ok: false, error: 'Write something first.' };
    const boardId = ctx.validId(rawBoard) ? rawBoard : null;
    const w = ctx.getWindow();
    try {
      const res = w && !w.isDestroyed() && pageReady ? await viaPage(text, boardId) : await direct(text, boardId);
      if (res && res.ok) hideQuick();
      return res;
    } catch (err) {
      console.error(err);
      return { ok: false, error: 'Couldn\'t save the note.' };
    }
  });

  ipcMain.handle('x:quick:reply', (_e, id, res) => {
    const fn = waiting.get(id);
    if (fn) { waiting.delete(id); fn(res && typeof res === 'object' ? res : { ok: false }); }
  });

  ipcMain.handle('x:quick:boards', async () => {
    const lib = await ctx.readJson(path.join(LIB, 'library.json'));
    const boards = lib && Array.isArray(lib.boards) ? lib.boards : [];
    const inbox = lib && lib.settings && lib.settings.inboxBoard;
    return {
      inbox: boards.some((b) => b.id === inbox) ? inbox : null,
      boards: boards
        .filter((b) => b && ctx.validId(b.id))
        .map((b) => ({ id: b.id, title: String(b.title || 'Untitled').slice(0, 120), updatedAt: b.updatedAt || 0 }))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    };
  });

  ipcMain.handle('x:quick:open', () => openQuick());
  ipcMain.handle('x:quick:close', () => hideQuick());
  ipcMain.handle('x:quick:ready', (e) => {
    const w = ctx.getWindow();
    if (w && e.sender === w.webContents) pageReady = true;
  });

  ipcMain.handle('x:tray:quit', () => quitFully());
  ipcMain.handle('x:tray:setKeep', (_e, v) => { setKeep(v); return keep; });
  ipcMain.handle('x:tray:info', () => ({
    tray: !!tray && !tray.isDestroyed(),
    menu: menuTemplate().map((m) => m.label || m.type),
    hotkey: HOTKEY,
    hotkeyRegistered: hotkeyOk && globalShortcut.isRegistered(HOTKEY),
    keep,
    pageReady,
  }));

  // ---------- wiring ----------

  ctx.onWindowCreated.push((win) => {
    pageReady = false;
    win.webContents.on('did-start-navigation', (details) => {
      // A reload: the new page says it's ready again once its listeners are set.
      if (details && details.isMainFrame && !details.isSameDocument) pageReady = false;
    });
    win.webContents.on('render-process-gone', () => { pageReady = false; });
    win.on('closed', () => {
      pageReady = false;
      // A hidden quick-note window would otherwise keep the app alive.
      if (!keep || reallyQuit) { if (quick && !quick.isDestroyed()) quick.destroy(); }
    });
  });

  ctx.onBeforeQuit.push(() => { reallyQuit = true; ctx.keepAlive = false; });

  try {
    createTray();
  } catch (err) {
    console.error('Tray failed', err);
  }
  try {
    hotkeyOk = globalShortcut.register(HOTKEY, () => openQuick());
    if (!hotkeyOk) console.warn(`Couldn't register ${HOTKEY}; another app may be using it.`);
  } catch (err) {
    console.error(err);
  }
  app.on('will-quit', () => { try { globalShortcut.unregister(HOTKEY); } catch { /* ignore */ } });
}

module.exports = { register };
