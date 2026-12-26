'use strict';

// Pages people import: an HTML file, a folder or a zip, shown live on a board.
//
//   x:site:import(path)            for a file or folder dropped here -> { ok, file, entry, title, text, poster, wide, files, bytes, missing, blank }
//                                     | { ok: false, error } | { ok: false, other: true } (not a page)
//   x:site:html({ html, title })   the same, from HTML text
//   x:site:pick('file' | 'folder') asks for one and imports it; null when closed
//   x:site:source(file)            the path it was imported from on this PC, or null
//   x:site:update(file, entry)     imports that path again; { ok: false, unknown: true } without one
//   x:site:pages(file)             the HTML files in an import
//   x:site:look({ file, entry })   title, text and picture again, for another start page
//
// Each import is one plain zip in the media folder, so trash, versions and
// clean-up treat it like any other media file. It is served, with no web
// server, from site://<name>/, where every import is a site of its own: it
// can't reach the app, the notes or another import.

const { app, ipcMain, dialog, protocol, session, BrowserWindow } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { writeZip, readZip, readEntry, startOf } = require('../site/zip');
const { createSources } = require('../site/sources');
const { pickSite, SiteError, isHtml, byName, MAX_BYTES } = require('../site/pick');

const fsp = fs.promises;
const FILE = /^[a-z0-9]+-[a-f0-9]+\.zip$/;
const MAX_TEXT = 20000;

const TYPES = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', webmanifest: 'application/manifest+json', wasm: 'application/wasm', xml: 'text/xml', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', pdf: 'application/pdf', glb: 'model/gltf-binary', gltf: 'model/gltf+json',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
};
// The page may use its own files and secure addresses (fonts and libraries often come from those).
// Not http:, which is how it could talk to other things on this computer and network.
const CSP = "default-src 'self' https: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self' https: wss: data: blob:; form-action 'self' https:; object-src 'none'";

exports.register = (ctx) => {
  const fileOf = (name) => (typeof name === 'string' && FILE.test(name) ? path.join(ctx.paths.MEDIA, name) : null);

  // ---------- serving ----------

  const open = new Map(); // file name -> promise of its entries

  function entriesOf(name) {
    if (!open.has(name)) {
      const p = readZip(fileOf(name));
      p.catch(() => open.delete(name));
      open.set(name, p);
      if (open.size > 20) open.delete(open.keys().next().value);
    }
    return open.get(name);
  }

  function find(entries, p, page) {
    const tries = [p, `${p.replace(/\/$/, '')}/index.html`, `${p}.html`].map((s) => s.replace(/^\/+/, ''));
    for (const t of tries) if (entries.has(t)) return entries.get(t);
    // Built for a sub-folder of a site (/my-app/assets/...): look without it.
    const parts = p.split('/').filter(Boolean);
    for (let i = 1; i < Math.min(parts.length, 4); i++) { const t = parts.slice(i).join('/'); if (entries.has(t)) return entries.get(t); }
    // Apps with their own routes answer every address with the first page.
    return page ? entries.get('index.html') || null : null;
  }

  async function serve(request) {
    try {
      const url = new URL(request.url);
      const file = fileOf(`${url.hostname}.zip`);
      if (!file) return new Response('Not found', { status: 404 });
      const entries = await entriesOf(`${url.hostname}.zip`);
      const p = decodeURIComponent(url.pathname);
      const e = find(entries, p, !/\.[a-z0-9]{1,8}$/i.test(p) || isHtml(p));
      if (!e || e.method !== 0) return new Response('Not found', { status: 404 });
      const at = await startOf(file, e);
      const ext = path.extname(e.name).slice(1).toLowerCase();
      let type = TYPES[ext] || 'application/octet-stream';
      if (type === 'text/html') {
        // Most pages are UTF-8 even when they forget to say so. One that names its own set decides.
        const head = (await readEntry(file, e, MAX_BYTES)).subarray(0, 2048).toString('latin1');
        if (!/charset\s*=/i.test(head)) type += '; charset=utf-8';
      }
      const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' };
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
      let from = 0;
      let to = e.size - 1;
      if (range && e.size && (range[1] || range[2])) {
        if (range[1]) { from = +range[1]; if (range[2]) to = Math.min(to, +range[2]); } else from = Math.max(0, e.size - +range[2]);
        if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${e.size}` } });
        headers['Content-Range'] = `bytes ${from}-${to}/${e.size}`;
      }
      headers['Content-Length'] = String(e.size ? to - from + 1 : 0);
      const body = e.size && request.method !== 'HEAD' ? Readable.toWeb(fs.createReadStream(file, { start: at + from, end: at + to })) : null;
      return new Response(body, { status: headers['Content-Range'] ? 206 : 200, headers });
    } catch (err) {
      console.error('site', err.message);
      return new Response('Not found', { status: 404 });
    }
  }
  protocol.handle('site', serve);

  // ---------- a first look ----------

  // Pages are opened once out of sight, for their picture, their name and their text (so search finds
  // them, also when a script writes the page). In a session of its own: nothing of the app is there.
  let looking = null;
  function lookSession() {
    if (looking) return looking;
    looking = session.fromPartition('site-look');
    looking.protocol.handle('site', serve);
    looking.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    looking.setPermissionCheckHandler(() => false);
    looking.on('will-download', (e) => e.preventDefault());
    return looking;
  }

  const READ = `(() => {
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
    const out = []; let n = 0;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (n < ${MAX_TEXT} && walk.nextNode()) {
      const t = walk.currentNode;
      if (skip.has(t.parentElement.tagName)) continue;
      const s = t.data.replace(/\\s+/g, ' ').trim();
      if (s) { out.push(s); n += s.length + 1; }
    }
    return { title: String(document.title || ''), text: out.join('\\n'), things: document.querySelectorAll('img, svg, canvas, video, iframe').length };
  })()`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const within = (p, ms) => Promise.race([p, wait(ms).then(() => { throw new Error('Too slow'); })]);

  async function look(name, entry) {
    const url = `site://${name.slice(0, -4)}/${entry.replace(/(^|\/)index\.html$/, '$1').split('/').map(encodeURIComponent).join('/')}`;
    const w = new BrowserWindow({
      show: false, width: 1280, height: 800, useContentSize: true, frame: false, enableLargerThanScreen: true, paintWhenInitiallyHidden: true, backgroundColor: '#ffffff',
      webPreferences: { session: lookSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true, backgroundThrottling: false, offscreen: true },
    });
    const wc = w.webContents;
    const out = { title: '', text: '', poster: null, wide: false, blank: false };
    try {
      wc.setAudioMuted(true);
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (e) => e.preventDefault());
      await within(wc.loadURL(url), 12000).catch((err) => { if (err.message !== 'Too slow') console.error('site look', err.message); });
      await wait(1200); // scripts draw, and opening animations end
      const r = await within(wc.executeJavaScript(READ), 4000).catch(() => null);
      if (r && typeof r === 'object') {
        out.title = String(r.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        out.text = String(r.text || '').slice(0, MAX_TEXT);
        out.blank = !out.text && !r.things;
      }
      const img = await within(wc.capturePage(), 4000);
      if (!img.isEmpty()) {
        const s = img.getSize();
        const small = s.width > 1280 ? img.resize({ width: 1280 }) : img;
        const pic = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.jpg`;
        await fsp.writeFile(path.join(ctx.paths.MEDIA, pic), small.toJPEG(84));
        const t = small.getSize();
        out.poster = { file: pic, w: t.width, h: t.height };
      }
      // Does it fold up for a narrow card, or was it made for a wide screen only?
      w.setContentSize(620, 800);
      await wait(350);
      out.wide = (await within(wc.executeJavaScript('Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > innerWidth + 24'), 3000)) === true;
    } catch (err) {
      console.error('site look', err.message);
    } finally {
      if (!w.isDestroyed()) w.destroy();
    }
    return out;
  }

  // ---------- importing ----------

  const SOURCES = path.join(app.getPath('userData'), 'site-sources.json');
  const sources = createSources({ load: () => ctx.readJson(SOURCES), save: (all) => ctx.writeAtomic(SOURCES, JSON.stringify(all)) });

  async function store(site) {
    const name = `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.zip`;
    const file = path.join(ctx.paths.MEDIA, name);
    try {
      await writeZip(`${file}.tmp`, site.files);
      await fsp.rename(`${file}.tmp`, file);
    } catch (err) {
      await fsp.rm(`${file}.tmp`, { force: true }).catch(() => {});
      throw err;
    }
    return { ok: true, file: name, entry: site.entry, files: site.files.length, bytes: site.bytes, missing: site.missing, ...(await look(name, site.entry)) };
  }

  async function safely(fn) {
    try { return await fn(); } catch (err) {
      if (err instanceof SiteError) return { ok: false, error: err.message };
      console.error('site import', err);
      return { ok: false, error: 'That page couldn\'t be added.' };
    }
  }

  const importPath = (p, entry) => safely(async () => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return { ok: false, other: true };
    const site = await pickSite(p);
    if (site && entry && site.files.some((f) => f.name === entry)) site.entry = entry; // the start page chosen before
    if (!site) return { ok: false, other: true };
    const r = await store(site);
    await sources.remember(r.file, p).catch((err) => console.error('site sources', err));
    return r;
  });

  ipcMain.handle('x:site:import', (_e, p) => importPath(p));
  ipcMain.handle('x:site:source', (_e, name) => (fileOf(name) ? sources.get(name) : null));
  ipcMain.handle('x:site:update', async (_e, name, entry) => {
    const p = fileOf(name) && await sources.get(name);
    return p ? importPath(p, entry) : { ok: false, unknown: true };
  });
  ipcMain.handle('x:site:html', (_e, { html } = {}) => safely(async () => {
    const data = Buffer.from(String(html || ''), 'utf8');
    if (!data.length || data.length > 20 * 1024 * 1024) throw new SiteError('That\'s not a page the app can show.');
    return store({ entry: 'index.html', missing: 0, bytes: data.length, files: [{ name: 'index.html', read: async () => data }] });
  }));
  ipcMain.handle('x:site:pick', async (_e, kind) => {
    const r = await dialog.showOpenDialog(ctx.getWindow(), kind === 'folder'
      ? { title: 'Choose a project folder', properties: ['openDirectory'] }
      : { title: 'Choose a page', properties: ['openFile'], filters: [{ name: 'Web pages', extensions: ['html', 'htm', 'zip'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return { path: r.filePaths[0], ...(await importPath(r.filePaths[0])) };
  });
  ipcMain.handle('x:site:pages', (_e, name) => safely(async () => {
    if (!fileOf(name)) return [];
    return [...(await entriesOf(name)).keys()].filter(isHtml).sort(byName).slice(0, 60);
  }));
  ipcMain.handle('x:site:look', (_e, { file, entry } = {}) => safely(async () => {
    if (!fileOf(file) || !(await entriesOf(file)).has(entry)) throw new SiteError('That page isn\'t there anymore.');
    return { ok: true, ...(await look(file, entry)) };
  }));
};
