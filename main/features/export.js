'use strict';

// Export the open board as Markdown, PDF or PNG.
//
// Markdown is written from text the page builds. PDF and PNG are rendered in
// a hidden window that loads src/export.html: it asks for its job over
// x:export:job, lays the board out (print layout or the real Space view),
// and says when it's ready.
//
// Channels:
//   x:export:markdown ({ title, md, assets })  -> { file } | null (cancelled)
//   x:export:pdf      ({ title, board })        -> { file, pages? } | null
//   x:export:png      ({ title, board, theme }) -> { file, width, height } | null
//   x:export:job / x:export:size / x:export:ready / x:export:fail  (from the export page)

const { ipcMain, dialog, app, BrowserWindow, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const fsp = fs.promises;

let ctx = null;
let lastDir = null;
const jobs = new Map(); // webContents id -> job

const safeName = (s, fallback = 'Board') => {
  const n = String(s || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80);
  return n || fallback;
};
const validAsset = (n) => typeof n === 'string' && /^[\w][\w .-]{0,79}$/.test(n) && !n.includes('..');
const mediaPath = (file) => {
  if (typeof file !== 'string' || !file) return null;
  const p = path.join(ctx.paths.MEDIA, path.basename(file));
  return ctx.isInside(ctx.paths.MEDIA, p) ? p : null;
};

const exported = new Set();

async function askPath(title, ext, label, testPath) {
  // Test runs (tools/run-test.ps1) can't click a native dialog, so they pass a path.
  if (testPath && process.env.CANVASNOTES_USERDATA && typeof testPath === 'string' && path.isAbsolute(testPath)) {
    await fsp.mkdir(path.dirname(testPath), { recursive: true });
    exported.add(testPath);
    return testPath;
  }
  const win = ctx.getWindow();
  const dir = lastDir || app.getPath('documents');
  const res = await dialog.showSaveDialog(win, {
    title: `Export as ${label}`,
    defaultPath: path.join(dir, `${safeName(title)}.${ext}`),
    filters: [{ name: label, extensions: [ext] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (res.canceled || !res.filePath) return null;
  let file = res.filePath;
  if (path.extname(file).toLowerCase() !== `.${ext}`) file += `.${ext}`;
  lastDir = path.dirname(file);
  exported.add(file);
  return file;
}

// ---------- markdown ----------

async function exportMarkdown(_e, opts = {}) {
  if (!opts || typeof opts.md !== 'string') throw new Error('Nothing to export');
  const file = await askPath(opts.title, 'md', 'Markdown', opts.testPath);
  if (!file) return null;
  const base = path.basename(file, path.extname(file));
  const assets = Array.isArray(opts.assets) ? opts.assets.filter((a) => a && validAsset(a.name)) : [];
  const dirName = `${base} files`;
  const dir = path.join(path.dirname(file), dirName);
  let written = 0;
  if (assets.length) {
    await fsp.mkdir(dir, { recursive: true });
    for (const a of assets) {
      const out = path.join(dir, a.name);
      try {
        if (typeof a.svg === 'string') { await fsp.writeFile(out, a.svg, 'utf8'); written++; }
        else if (a.media) {
          const src = mediaPath(a.media);
          if (src && fs.existsSync(src)) { await fsp.copyFile(src, out); written++; }
        }
      } catch (err) { console.error('export asset', err); }
    }
  }
  // Links in the text use \0FILES\0 for the folder; spaces must be escaped in Markdown links.
  const linkDir = encodeURI(dirName).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
  const md = opts.md.replace(/\u0000FILES\u0000/g, linkDir).replace(/\u0000/g, '');
  await fsp.writeFile(file, md, 'utf8');
  return { file, assets: written, folder: written ? dir : null };
}

// ---------- rendering window ----------

function renderWindow(job, { offscreen, width, height }) {
  return new Promise((resolve, reject) => {
    const w = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      frame: false,
      enableLargerThanScreen: true,
      paintWhenInitiallyHidden: true,
      backgroundColor: job.background || '#ffffff',
      webPreferences: {
        preload: path.join(ctx.paths.ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        offscreen: !!offscreen,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    const id = w.webContents.id;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      jobs.delete(id);
      if (err) { if (!w.isDestroyed()) w.destroy(); reject(err); } else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error('Export timed out')), 60000);
    jobs.set(id, {
      ...job,
      onReady: (info) => finish(null, { w, info }),
      onFail: (msg) => finish(new Error(msg || 'Export failed')),
      win: w,
    });
    if (offscreen) w.webContents.setFrameRate(30);
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('render-process-gone', () => finish(new Error('The export page stopped')));
    if (process.env.CANVASNOTES_USERDATA) {
      w.webContents.on('console-message', (e, level, message) => console.log(`[export:${e.level ?? level}] ${e.message ?? message}`));
    }
    w.loadURL(`app://canvasnotes/export.html?kind=${encodeURIComponent(job.kind)}`).catch((err) => finish(err));
  });
}

function countPdfPages(buf) {
  const s = buf.toString('latin1');
  const m = s.match(/\/Type\s*\/Page(?!s)/g);
  return m ? m.length : null;
}

async function exportPdf(_e, opts = {}) {
  if (!opts || !opts.board) throw new Error('Nothing to export');
  const file = await askPath(opts.title || opts.board.title, 'pdf', 'PDF', opts.testPath);
  if (!file) return null;
  const { w } = await renderWindow({ kind: 'pdf', board: opts.board, theme: 'light' }, { offscreen: true, width: 900, height: 1200 });
  try {
    const footer = '<div style="width:100%;font-size:8px;color:#9b9a96;text-align:center;font-family:Segoe UI,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';
    const pdf = await w.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: footer,
      margins: { top: 0.6, bottom: 0.7, left: 0.7, right: 0.7 },
      generateDocumentOutline: true,
    });
    await fsp.writeFile(file, pdf);
    return { file, bytes: pdf.length, pages: countPdfPages(pdf) };
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}

async function exportPng(_e, opts = {}) {
  if (!opts || !opts.board) throw new Error('Nothing to export');
  const file = await askPath(opts.title || opts.board.title, 'png', 'PNG image', opts.testPath);
  if (!file) return null;
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const { w, info } = await renderWindow(
    { kind: 'png', board: opts.board, theme, background: theme === 'dark' ? '#151515' : '#fafaf9' },
    { offscreen: true, width: 1600, height: 1000 });
  try {
    const want = { width: Math.round(info.width), height: Math.round(info.height) };
    let img = null;
    // Capture through the DevTools protocol: it renders the page itself, so it
    // works for a hidden window and for sizes larger than the screen.
    const dbg = w.webContents.debugger;
    try {
      dbg.attach('1.3');
      const r = await Promise.race([
        dbg.sendCommand('Page.captureScreenshot', {
          format: 'png', fromSurface: true, captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: want.width, height: want.height, scale: 1 },
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Capture timed out')), 30000)),
      ]);
      img = nativeImage.createFromBuffer(Buffer.from(r.data, 'base64'));
    } catch (err) {
      console.error('export capture', err);
    } finally {
      try { dbg.detach(); } catch { /* already detached */ }
    }
    if (!img || img.isEmpty()) img = await w.webContents.capturePage({ x: 0, y: 0, ...want });
    const got = img.getSize();
    if (process.env.CANVASNOTES_USERDATA) console.log('[export] png', want, got);
    if (got.width !== want.width || got.height !== want.height) img = img.resize({ width: want.width, height: want.height, quality: 'best' });
    const png = img.toPNG();
    await fsp.writeFile(file, png);
    return { file, width: want.width, height: want.height, bytes: png.length };
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}

// ---------- the page of a web link ----------

/** Draws a board as a page that needs no scripts. Resolves with the HTML; its files are at f/<name>. */
async function boardPage(board) {
  const { w, info } = await renderWindow({ kind: 'web', board, theme: 'light' }, { offscreen: true, width: 900, height: 1200 });
  if (!w.isDestroyed()) w.destroy();
  if (typeof info.html !== 'string' || !info.html) throw new Error('The page is empty');
  return info.html;
}

// ---------- wiring ----------

function register(c) {
  ctx = c;
  ctx.boardPage = boardPage;
  ipcMain.handle('x:export:markdown', exportMarkdown);
  ipcMain.handle('x:export:pdf', exportPdf);
  ipcMain.handle('x:export:png', exportPng);
  ipcMain.handle('x:export:reveal', (_e, file) => {
    if (exported.has(file) && fs.existsSync(file)) shell.showItemInFolder(file);
  });

  // From the export page
  ipcMain.handle('x:export:job', (e) => {
    const j = jobs.get(e.sender.id);
    return j ? { kind: j.kind, board: j.board, theme: j.theme } : null;
  });
  ipcMain.handle('x:export:size', async (e, size) => {
    const j = jobs.get(e.sender.id);
    if (!j || !size) return false;
    const width = Math.max(50, Math.min(16000, Math.round(+size.width || 0)));
    const height = Math.max(50, Math.min(16000, Math.round(+size.height || 0)));
    j.win.setContentSize(width, height);
    return { width, height };
  });
  ipcMain.handle('x:export:ready', (e, info) => {
    const j = jobs.get(e.sender.id);
    if (j) j.onReady(info || {});
  });
  ipcMain.handle('x:export:fail', (e, msg) => {
    const j = jobs.get(e.sender.id);
    if (j) j.onFail(typeof msg === 'string' ? msg.slice(0, 300) : '');
  });
}

module.exports = { register };
