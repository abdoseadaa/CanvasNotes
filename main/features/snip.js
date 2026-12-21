'use strict';

// Screen snip: Ctrl+Alt+S (anywhere) or the in-app command. Takes a screenshot
// of every display, shows it in a fullscreen overlay window per display where
// you drag a rectangle, then saves that region to the media folder.
//
//   window.cn.invoke('x:snip:start') -> { file, iw, ih, w, h } or null (cancelled)
//   window.cn.on('x:snip:done', (result) => ...)   after a snip started by the hotkey

const { ipcMain, globalShortcut, desktopCapturer, screen, BrowserWindow } = require('electron');
const path = require('path');
const fsp = require('fs').promises;
const crypto = require('crypto');

const HOTKEY = 'Control+Alt+S';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let active = null; // { overlays: Map<webContentsId, {win, display, image}>, finish }

async function captureDisplays(displays) {
  // One capture per distinct size, so no display's thumbnail is scaled up or down.
  const bySize = new Map();
  for (const d of displays) {
    const w = Math.round(d.bounds.width * d.scaleFactor);
    const hgt = Math.round(d.bounds.height * d.scaleFactor);
    const key = `${w}x${hgt}`;
    if (!bySize.has(key)) bySize.set(key, { width: w, height: hgt, displays: [] });
    bySize.get(key).displays.push(d);
  }
  const out = new Map();
  for (const { width, height, displays: ds } of bySize.values()) {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
    for (const d of ds) {
      let src = sources.find((s) => String(s.display_id) === String(d.id));
      if (!src && displays.length === 1) src = sources[0];
      if (src && !src.thumbnail.isEmpty()) out.set(d.id, src.thumbnail);
    }
  }
  return out;
}

function closeOverlays() {
  if (!active) return;
  for (const o of active.overlays.values()) { if (!o.win.isDestroyed()) o.win.destroy(); }
  active.overlays.clear();
}

async function startSnip(ctx, { hideApp }) {
  if (active) return null;
  const main = ctx.getWindow();
  const wasVisible = !!main && !main.isDestroyed() && main.isVisible() && !main.isMinimized();
  let result = null;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  active = { overlays: new Map(), finish: (v) => resolveDone(v) };

  try {
    // Get the app out of the way when the snip starts from inside it.
    if (hideApp && wasVisible) { main.hide(); await sleep(260); }
    const displays = screen.getAllDisplays();
    const shots = await captureDisplays(displays);
    if (!shots.size) throw new Error('Screen capture returned nothing');

    for (const d of displays) {
      const image = shots.get(d.id);
      if (!image) continue;
      const { x, y, width, height } = d.bounds;
      const win = new BrowserWindow({
        x, y, width, height,
        frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
        enableLargerThanScreen: true, backgroundColor: '#000000', title: 'Snip',
        webPreferences: {
          preload: path.join(ctx.paths.ROOT, 'main', 'snip', 'preload.js'),
          contextIsolation: true, nodeIntegration: false, sandbox: true,
        },
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setMenu(null);
      const wcId = win.webContents.id;
      active.overlays.set(wcId, { win, display: d, image });
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.on('closed', () => {
        // Closing any overlay (Alt+F4 and the like) cancels the snip.
        if (active && active.overlays.has(wcId)) active.finish(null);
      });
      win.webContents.once('did-finish-load', () => {
        if (win.isDestroyed()) return;
        const jpeg = image.toJPEG(90);
        win.webContents.send('x:snip:init', { bytes: jpeg, scale: d.scaleFactor });
      });
      win.loadURL('app://canvasnotes/snip.html');
      win.once('ready-to-show', () => {
        if (win.isDestroyed()) return;
        // Set the bounds again once shown: Windows can apply the wrong DPI to a
        // window created on a display with a different scale factor.
        win.setBounds(d.bounds);
        win.show();
        const cursor = screen.getCursorScreenPoint();
        const r = d.bounds;
        if (cursor.x >= r.x && cursor.x < r.x + r.width && cursor.y >= r.y && cursor.y < r.y + r.height) win.focus();
      });
    }
    // Escape cancels even if an overlay doesn't have focus yet.
    try { globalShortcut.register('Escape', () => active && active.finish(null)); } catch { /* taken */ }

    const pick = await done;
    if (pick) {
      const o = [...active.overlays.values()].find((v) => v.display.id === pick.displayId);
      if (o) {
        const { width: pw, height: ph } = o.image.getSize();
        const sx = pw / o.display.bounds.width;
        const sy = ph / o.display.bounds.height;
        const rx = Math.max(0, Math.round(pick.x * sx));
        const ry = Math.max(0, Math.round(pick.y * sy));
        const rect = {
          x: rx, y: ry,
          width: Math.max(1, Math.min(pw - rx, Math.round(pick.w * sx))),
          height: Math.max(1, Math.min(ph - ry, Math.round(pick.h * sy))),
        };
        const png = o.image.crop(rect).toPNG();
        const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.png`;
        await fsp.writeFile(path.join(ctx.paths.MEDIA, name), png);
        result = { file: name, iw: rect.width, ih: rect.height, w: Math.round(pick.w), h: Math.round(pick.h) };
      }
    }
  } catch (err) {
    console.error('Snip failed', err);
    result = { error: 'The screen couldn\'t be captured.' };
  } finally {
    try { globalShortcut.unregister('Escape'); } catch { /* not registered */ }
    closeOverlays();
    active = null;
    // Bring the app back (and to the front when something was snipped).
    if (main && !main.isDestroyed() && (result || wasVisible)) {
      if (result && !result.error) ctx.showWindow();
      else if (hideApp && wasVisible) main.show();
    }
  }
  return result;
}

exports.register = (ctx) => {
  ipcMain.handle('x:snip:start', () => startSnip(ctx, { hideApp: true }));

  ipcMain.on('x:snip:select', (e, rect) => {
    if (!active) return;
    const o = active.overlays.get(e.sender.id);
    if (!o || !rect) return;
    const n = (v) => (Number.isFinite(+v) ? +v : 0);
    const r = { x: n(rect.x), y: n(rect.y), w: n(rect.w), h: n(rect.h) };
    if (r.w < 2 || r.h < 2) return;
    active.finish({ displayId: o.display.id, ...r });
  });
  ipcMain.on('x:snip:cancel', () => { if (active) active.finish(null); });

  const fromHotkey = () => {
    const main = ctx.getWindow();
    const focused = !!main && !main.isDestroyed() && main.isFocused();
    startSnip(ctx, { hideApp: focused }).then((r) => { if (r) ctx.send('x:snip:done', r); });
  };
  try {
    if (!globalShortcut.register(HOTKEY, fromHotkey)) console.warn(`Couldn't register ${HOTKEY} for screen snips`);
  } catch (err) {
    console.warn('Snip hotkey failed', err);
  }
  ctx.onBeforeQuit.push(() => { try { globalShortcut.unregister(HOTKEY); } catch { /* ignore */ } });
};
