'use strict';

// The request block: sends its requests and keeps its tokens.
//
//   x:request:send   (run, { method, url, headers: [{ k, v | secret }], auth, body, follow }) -> see ../request/send.js
//   x:request:stop   (run)
//   x:request:keep   (value) -> id       a token or password, encrypted
//   x:request:reveal (ids) -> { id: value }
//   x:request:save   ({ name, bytes }) -> { file } | null
//
// Requests go out from here so servers see them as they were written, without a
// browser's limits on headers and origins. Tokens are encrypted with safeStorage
// and stay in userData: a board only holds their ids, because boards may be
// synced, shared and exported. An id is never reused, so undo works.

const { app, ipcMain, dialog, safeStorage } = require('electron');
const crypto = require('crypto');
const path = require('path');
const fsp = require('fs').promises;
const { send } = require('../request/send');

const MAX_SECRET = 20000;

function register(ctx) {
  const dir = path.join(app.getPath('userData'), 'requests');
  const FILE = path.join(dir, 'secrets.json');
  let saved = null;
  const load = async () => { if (!saved) saved = Object.assign(Object.create(null), await ctx.readJson(FILE)); return saved; };

  async function keep(value) {
    const v = String(value ?? '').slice(0, MAX_SECRET);
    if (!v) return null;
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('This PC can\'t encrypt it, so it wasn\'t saved.');
    const all = await load();
    const id = crypto.randomUUID();
    all[id] = (await safeStorage.encryptStringAsync(v)).toString('base64');
    await fsp.mkdir(dir, { recursive: true });
    await ctx.writeAtomic(FILE, JSON.stringify(all));
    return id;
  }

  async function reveal(id) {
    const all = await load();
    if (typeof id !== 'string' || typeof all[id] !== 'string') return null;
    try { return (await safeStorage.decryptStringAsync(Buffer.from(all[id], 'base64'))).result; } catch { return null; }
  }

  const running = new Map();
  const gone = (what) => ({ ok: false, code: 'secret', error: `${what} isn't saved on this PC. Type it again.` });

  ipcMain.handle('x:request:send', async (_e, run, s) => {
    if (!s || typeof s !== 'object') return { ok: false, code: 'url', error: 'Nothing to send.' };
    const headers = [];
    for (const r of Array.isArray(s.headers) ? s.headers : []) {
      if (!r) continue;
      const v = r.secret ? await reveal(r.secret) : r.v;
      if (v == null) return gone(`The value of ${String(r.k).slice(0, 60)}`);
      headers.push([r.k, v]);
    }
    if (s.auth) {
      const v = s.auth.secret ? await reveal(s.auth.secret) : '';
      if (v == null) return gone(s.auth.kind === 'basic' ? 'The password' : 'The token');
      if (s.auth.kind === 'bearer' && !v) return { ok: false, code: 'secret', error: 'Add a token, or set Auth to None.' };
      const i = headers.findIndex(([k]) => /^authorization$/i.test(k));
      if (i >= 0) headers.splice(i, 1);
      headers.push(['Authorization', s.auth.kind === 'basic' ? `Basic ${Buffer.from(`${s.auth.user || ''}:${v}`, 'utf8').toString('base64')}` : `Bearer ${v}`]);
    }
    const ctl = new AbortController();
    running.get(run)?.abort();
    running.set(run, ctl);
    try { return await send({ method: s.method, url: s.url, headers, body: s.body, follow: s.follow }, { signal: ctl.signal }); } finally { if (running.get(run) === ctl) running.delete(run); }
  });
  ipcMain.handle('x:request:stop', (_e, run) => { running.get(run)?.abort(); });
  ipcMain.handle('x:request:keep', (_e, value) => keep(value));
  ipcMain.handle('x:request:reveal', async (_e, ids) => {
    const out = {};
    for (const id of Array.isArray(ids) ? ids.slice(0, 200) : []) { const v = await reveal(id); if (v != null) out[id] = v; }
    return out;
  });
  ipcMain.handle('x:request:save', async (_e, { name, bytes } = {}) => {
    if (!(bytes instanceof Uint8Array)) return null;
    const safe = path.basename(String(name || 'response')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) || 'response';
    const r = await dialog.showSaveDialog(ctx.getWindow(), { defaultPath: path.join(app.getPath('downloads'), safe) });
    if (r.canceled || !r.filePath) return null;
    await fsp.writeFile(r.filePath, bytes);
    return { file: r.filePath };
  });
}

module.exports = { register };
