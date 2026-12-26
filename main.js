'use strict';

const { app, BrowserWindow, ipcMain, protocol, net, shell, session, nativeTheme, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { Readable } = require('stream');
const { createBoardStore } = require('./main/board-store');

// The app's pages and media are served from app://canvasnotes/... so that
// ES modules, media seeking and a stable origin all work.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  // Imported pages, each on an address of its own (main/features/site.js).
  { scheme: 'site', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (process.env.CANVASNOTES_USERDATA) app.setPath('userData', process.env.CANVASNOTES_USERDATA);

const SRC = path.join(__dirname, 'src');
const VENDOR = {
  'lucide.js': path.join(__dirname, 'node_modules', 'lucide', 'dist', 'umd', 'lucide.min.js'),
  // PDF cards (src/js/features/pdf.js) render pages with pdf.js.
  'pdf.mjs': path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.min.mjs'),
  'pdf.worker.mjs': path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs'),
  // Math blocks (src/js/math-render.js).
  'katex.mjs': path.join(__dirname, 'node_modules', 'katex', 'dist', 'katex.mjs'),
  'katex.css': path.join(__dirname, 'node_modules', 'katex', 'dist', 'katex.min.css'),
  // Code blocks (src/js/code-worker.js).
  'hljs-core.js': path.join(__dirname, 'node_modules', 'highlight.js', 'lib', 'core.js'),
};
// Vendor folders served as /vendor/<folder>/<file> (pdf.js fonts, character maps and decoders).
const VENDOR_DIRS = {
  'pdfjs-fonts': path.join(__dirname, 'node_modules', 'pdfjs-dist', 'standard_fonts'),
  'pdfjs-cmaps': path.join(__dirname, 'node_modules', 'pdfjs-dist', 'cmaps'),
  'pdfjs-wasm': path.join(__dirname, 'node_modules', 'pdfjs-dist', 'wasm'),
  'pdfjs-iccs': path.join(__dirname, 'node_modules', 'pdfjs-dist', 'iccs'),
  fonts: path.join(__dirname, 'node_modules', 'katex', 'dist', 'fonts'), // katex.css asks for fonts/<file>
  'shiki-langs': path.join(__dirname, 'node_modules', '@shikijs', 'langs', 'dist'), // code-worker.js
  'hljs-languages': path.join(__dirname, 'node_modules', 'highlight.js', 'lib', 'languages'),
};
const HLJS = path.join(__dirname, 'node_modules', 'highlight.js');

let LIB, BOARDS, MEDIA;
let boards = null; // board files, their history and their passwords (main/board-store.js)
let win = null;
let quitting = false;

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', wasm: 'application/wasm', pdf: 'application/pdf', css: 'text/css; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon',
  webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
};

function setupLibrary() {
  // CANVASNOTES_LIBRARY lets tests use a throwaway folder.
  LIB = process.env.CANVASNOTES_LIBRARY || path.join(app.getPath('documents'), 'CanvasNotes Library');
  // Syncing can move the library out of OneDrive (main/features/sync.js).
  try {
    const moved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'library-folder.json'), 'utf8')).path;
    if (typeof moved === 'string' && path.isAbsolute(moved) && fs.existsSync(path.join(moved, 'boards'))) LIB = moved;
  } catch { /* it's in the usual place */ }
  BOARDS = path.join(LIB, 'boards');
  MEDIA = path.join(LIB, 'media');
  fs.mkdirSync(BOARDS, { recursive: true });
  fs.mkdirSync(MEDIA, { recursive: true });
  const test = process.env.CANVASNOTES_USERDATA && Number(process.env.CANVASNOTES_HISTORY_MS); // test runs can't wait 10 minutes
  boards = createBoardStore({ paths: { LIB, BOARDS, MEDIA }, writeAtomic, validId, ...(test ? { everyMs: test } : {}) });
}

function isInside(base, p) {
  const rel = path.relative(base, p);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- file serving ----------

/**
 * Files in the media folder can come from someone else, through a shared board.
 * None of them is ever a script or a style of the app, and the ones that can
 * hold markup can't do anything when they're opened as a page of their own.
 */
function mediaHeaders(ext) {
  const type = MIME[ext] || 'application/octet-stream';
  const out = { 'Content-Type': /javascript|wasm|css/.test(type) ? 'application/octet-stream' : type, 'X-Content-Type-Options': 'nosniff' };
  if (/html|svg|xml/.test(`${ext} ${type}`)) out['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
  return out;
}

async function serveFile(file, request, media = false) {
  const stat = await fsp.stat(file);
  const ext = path.extname(file).slice(1).toLowerCase();
  const range = request.headers.get('range');
  const base = { 'Content-Type': MIME[ext] || 'application/octet-stream', ...(media ? mediaHeaders(ext) : {}), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (range && stat.size > 0) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : stat.size - 1;
      if (!m[1] && m[2]) { start = Math.max(0, stat.size - parseInt(m[2], 10)); end = stat.size - 1; }
      end = Math.min(end, stat.size - 1);
      if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
      const stream = Readable.toWeb(fs.createReadStream(file, { start, end }));
      return new Response(stream, {
        status: 206,
        headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) },
      });
    }
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { headers: { ...base, 'Content-Length': String(stat.size) } });
}

/** highlight.js only ships CommonJS files with no imports of their own, so serve each one wrapped as an ES module. */
async function serveCommonJs(file) {
  const src = await fsp.readFile(file, 'utf8');
  return new Response(`const module = { exports: {} };\n(function (module, exports) {\n${src}\n})(module, module.exports);\nexport default module.exports;\n`,
    { headers: { 'Content-Type': MIME.js, 'Cache-Control': 'no-cache' } });
}

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      let p = decodeURIComponent(url.pathname);
      let file = null;
      if (p.startsWith('/media/')) {
        const candidate = path.join(MEDIA, path.basename(p));
        if (isInside(MEDIA, candidate)) file = candidate;
      } else if (p.startsWith('/vendor/')) {
        const parts = p.split('/');
        if (parts.length === 4 && VENDOR_DIRS[parts[2]]) {
          const candidate = path.join(VENDOR_DIRS[parts[2]], path.basename(p));
          if (isInside(VENDOR_DIRS[parts[2]], candidate)) file = candidate;
        } else {
          file = VENDOR[path.basename(p)] || null;
        }
      } else {
        if (p === '/' || p === '') p = '/index.html';
        const candidate = path.join(SRC, p);
        if (isInside(SRC, candidate)) file = candidate;
      }
      if (!file || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
      if (isInside(HLJS, file)) return await serveCommonJs(file);
      return await serveFile(file, request, isInside(MEDIA, file));
    } catch (err) {
      console.error(err);
      return new Response('Error', { status: 500 });
    }
  });
}

// ---------- storage ----------

const writeQueues = new Map();

function writeAtomic(file, data) {
  const prev = writeQueues.get(file) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, data, { flush: true });
    // OneDrive or antivirus can hold a file for a moment, so retry the swap.
    for (let i = 0; i < 6; i++) {
      try { await fsp.rename(tmp, file); return; } catch (err) { if (i === 5) break; await sleep(60 * (i + 1)); }
    }
    await fsp.writeFile(file, data);
    await fsp.rm(tmp, { force: true });
  });
  writeQueues.set(file, next);
  return next;
}

async function readJson(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}

async function loadLibrary() {
  let lib = await readJson(path.join(LIB, 'library.json'));
  if (!lib || !Array.isArray(lib.boards)) lib = { version: 1, boards: [], lastBoard: null, theme: 'system', sidebarCollapsed: false };
  const files = (await fsp.readdir(BOARDS)).filter((n) => n.endsWith('.json'));
  const ids = new Set(files.map((n) => n.slice(0, -5)));
  lib.boards = lib.boards.filter((b) => b && ids.has(b.id));
  for (const id of ids) {
    if (lib.boards.some((b) => b.id === id)) continue;
    const b = await readJson(path.join(BOARDS, `${id}.json`));
    if (b) lib.boards.push({ id, title: b.title || 'Untitled', updatedAt: b.updatedAt || 0, mode: b.mode });
  }
  // The files say which boards have a password, not library.json.
  await Promise.all(lib.boards.map(async (b) => {
    const locked = await boards.checkLocked(b.id).catch(() => null);
    if (locked) b.locked = true; else if (locked === false) delete b.locked;
  }));
  // Boards from before 2.7 have no view here yet, and the sidebar shows its icon.
  await Promise.all(lib.boards.filter((b) => !b.mode && !b.locked).map(async (b) => {
    const board = await readJson(path.join(BOARDS, `${b.id}.json`));
    if (board) b.mode = board.mode || 'tidy';
  }));
  return lib;
}

function registerIpc() {
  ipcMain.handle('lib:load', () => loadLibrary());

  ipcMain.handle('lib:save', async (_e, lib) => {
    if (!lib || !Array.isArray(lib.boards)) throw new Error('Invalid library');
    await writeAtomic(path.join(LIB, 'library.json'), JSON.stringify(lib, null, 2));
    for (const fn of featureCtx.onLibrarySaved) { try { fn(); } catch (err) { console.error(err); } }
    return true;
  });

  ipcMain.handle('board:load', async (_e, id) => {
    if (!validId(id)) return null;
    return boards.load(id);
  });

  ipcMain.handle('board:save', (_e, board) => boards.save(board));

  ipcMain.handle('board:delete', (_e, id) => (validId(id) ? boards.removeForever(id) : false));

  ipcMain.handle('media:save', async (_e, bytes, ext) => {
    const safeExt = typeof ext === 'string' && /^[a-z0-9]{1,8}$/i.test(ext) ? ext.toLowerCase() : 'bin';
    const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.${safeExt}`;
    await fsp.writeFile(path.join(MEDIA, name), Buffer.from(bytes));
    return name;
  });

  ipcMain.handle('open:external', (_e, url) => {
    if (typeof url === 'string' && /^(https?:\/\/|mailto:)/i.test(url)) shell.openExternal(url);
  });

  ipcMain.handle('lib:reveal', () => shell.openPath(LIB));

  ipcMain.handle('theme:set', (_e, t) => {
    if (['system', 'light', 'dark'].includes(t)) nativeTheme.themeSource = t;
  });

  ipcMain.handle('video:info', async (_e, url) => {
    try {
      const u = new URL(url);
      let api = null;
      if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(u.hostname)) api = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
      else if (/(^|\.)vimeo\.com$/i.test(u.hostname)) api = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`;
      if (!api) return null;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const res = await net.fetch(api, { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return null;
      const j = await res.json();
      return {
        title: String(j.title || '').slice(0, 300),
        thumbnail_url: typeof j.thumbnail_url === 'string' && j.thumbnail_url.startsWith('https://') ? j.thumbnail_url : null,
      };
    } catch {
      return null;
    }
  });

  ipcMain.on('app:flushed', () => {
    quitting = true;
    if (win && !win.isDestroyed()) win.close();
  });
}

// ---------- feature modules ----------
//
// Each file in main/features/ exports register(ctx). ctx gives the paths and
// helpers below. Features talk to the page with channels named "x:<feature>:...":
// ipcMain.handle('x:search:index', ...) in main, window.cn.invoke('x:search:index')
// in the page, and ctx.send('x:capture:done', data) / window.cn.on(...) for events.

const featureCtx = {
  get paths() { return { LIB, BOARDS, MEDIA, SRC, ROOT: __dirname }; },
  getWindow: () => win,
  send: (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); },
  showWindow: () => { if (!win) { createWindow(); return; } if (win.isMinimized()) win.restore(); win.show(); win.focus(); },
  isQuitting: () => quitting,
  setQuitting: (v) => { quitting = v; },
  readJson,
  // Boards go through the store, so nothing can write a locked one as plain text.
  writeAtomic: (file, data) => (path.dirname(path.resolve(file)) === path.resolve(BOARDS) ? boards.save(JSON.parse(data)) : writeAtomic(file, data)),
  /** Board files: load(id), save(board), isLocked(id), removeForever(id)... (main/board-store.js) */
  get boards() { return boards; },
  isInside,
  validId,
  // Hooks other features can set:
  onWindowCreated: [], // fns(win)
  onBeforeQuit: [], // fns()
  onLibrarySaved: [], // fns(), after library.json was written
  closeToTray: null, // fn(win) => true to hide the window instead of closing it
  themeColor: () => (nativeTheme.shouldUseDarkColors ? '#191919' : '#ffffff'), // themes.js gives the theme's own color
};

function loadMainFeatures() {
  const dir = path.join(__dirname, 'main', 'features');
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.js')).sort()) {
    try {
      const mod = require(path.join(dir, name));
      if (typeof mod.register === 'function') mod.register(featureCtx);
    } catch (err) {
      console.error(`Feature ${name} failed to load`, err);
    }
  }
}

// ---------- window ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 820,
    minHeight: 560,
    title: 'CanvasNotes',
    icon: path.join(__dirname, 'src', 'icon.ico'),
    backgroundColor: featureCtx.themeColor('--bg'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.loadURL('app://canvasnotes/index.html');
  for (const fn of featureCtx.onWindowCreated) { try { fn(win); } catch (err) { console.error(err); } }

  if (process.env.CANVASNOTES_USERDATA) {
    win.webContents.on('console-message', (e, level, message) => {
      console.log(`[page:${e.level ?? level}] ${e.message ?? message}`);
    });
  }

  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Links in framed pages that want a new window belong in the browser. Electron can't say whether
  // someone clicked in the frame, so embeds ask first (features/embed.js). Video players open directly.
  win.webContents.setWindowOpenHandler(({ url, referrer }) => {
    if (/^https?:\/\//i.test(url)) {
      if (/^https:\/\/(www\.youtube(-nocookie)?\.com|player\.vimeo\.com)\//.test((referrer && referrer.url) || '')) shell.openExternal(url);
      else win.webContents.send('x:embed:popup', url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) win.webContents.toggleDevTools();
  });

  // Let the page save anything pending before the window closes.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    // A feature (the tray) may hide the window instead; it saves on its own.
    if (featureCtx.closeToTray && featureCtx.closeToTray(win)) return;
    win.webContents.send('app:flush');
    setTimeout(() => { quitting = true; if (win && !win.isDestroyed()) win.close(); }, 2500);
  });
  win.on('closed', () => { win = null; });
}

function setupSession() {
  const ses = session.defaultSession;
  // Permissions are for the app's own pages. Web pages in frames (embeds, video
  // players) get none, except full screen, which needs a click on them anyway.
  const isApp = (url, isMainFrame) => isMainFrame && /^app:\/\/canvasnotes(\/|$)/.test(String(url || ''));
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission === 'fullscreen') { callback(true); return; }
    if (!isApp(details.requestingUrl, details.isMainFrame)) { callback(false); return; }
    if (permission === 'media') {
      // Microphone for voice notes; no camera.
      const types = details.mediaTypes || [];
      callback(types.every((t) => t === 'audio'));
      return;
    }
    callback(permission === 'clipboard-sanitized-write');
  });
  ses.setPermissionCheckHandler((_wc, permission, origin, details) => permission === 'fullscreen'
    || (isApp(origin || details.requestingUrl, details.isMainFrame) && (permission === 'media' || permission === 'clipboard-sanitized-write')));

  // YouTube's embedded player refuses to play without an http(s) referrer,
  // which a desktop app page does not send on its own.
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube-nocookie.com/*', 'https://www.youtube.com/*'] },
    (details, callback) => {
      const headers = details.requestHeaders;
      if (!headers.Referer && !headers.referer) headers.Referer = 'https://canvasnotes.app/';
      callback({ requestHeaders: headers });
    }
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => featureCtx.showWindow());

  app.whenReady().then(() => {
    // Running from source needs its own id: Electron adds a Start menu shortcut for notifications,
    // and with the same id Windows gives the installed app that shortcut's icon.
    app.setAppUserModelId(app.isPackaged ? 'com.canvasnotes.app' : 'com.canvasnotes.dev');
    Menu.setApplicationMenu(null);
    setupLibrary();
    setupSession();
    registerAppProtocol();
    registerIpc();
    loadMainFeatures();
    boards.recover().catch((err) => console.error('Library check failed', err));
    createWindow();
  });

  app.on('before-quit', () => {
    for (const fn of featureCtx.onBeforeQuit) { try { fn(); } catch (err) { console.error(err); } }
  });

  // A feature (such as a tray icon) may keep the app running with no window.
  app.on('window-all-closed', () => { if (!featureCtx.keepAlive) app.quit(); });
}
