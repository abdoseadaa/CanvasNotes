'use strict';

// The request block: sends its requests and keeps its tokens.
//
//   x:request:send   (run, { method, url, headers: [{ k, v | secret }], auth, body, follow }, { shared }) -> see ../request/send.js
//   x:request:stop   (run)
//   x:request:keep   (value, url) -> id       a token or password for this address, encrypted
//   x:request:reveal (ids, url, { shared }) -> { values: { id: value } }
//   x:request:bind   (ids, url)               the person agreed to use them for this address
//
//   send and reveal answer { code: 'secret-origin', ids, from, to } when a token was
//   saved for another origin (../request/secrets.js). The page asks, and calls
//   bind when the answer is yes. `shared`: others can write on the board.
//   x:request:save   ({ name, bytes }) -> { file } | null
//
// Requests go out from here so servers see them as they were written, without a
// browser's limits on headers and origins. Tokens are encrypted with safeStorage
// and stay in userData: a board only holds their ids, because boards may be
// synced, shared and exported. An id is never reused, so undo works.

const { app, ipcMain, dialog, safeStorage } = require('electron');
const path = require('path');
const fsp = require('fs').promises;
const { send } = require('../request/send');
const { createSecrets } = require('../request/secrets');

function register(ctx) {
  const dir = path.join(app.getPath('userData'), 'requests');
  const FILE = path.join(dir, 'secrets.json');
  const secrets = createSecrets({
    load: () => ctx.readJson(FILE),
    save: async (all) => { await fsp.mkdir(dir, { recursive: true }); await ctx.writeAtomic(FILE, JSON.stringify(all)); },
    encrypt: async (v) => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('This PC can\'t encrypt it, so it wasn\'t saved.');
      return (await safeStorage.encryptStringAsync(v)).toString('base64');
    },
    decrypt: async (v) => (await safeStorage.decryptStringAsync(Buffer.from(v, 'base64'))).result,
  });
  const idsOf = (ids) => (Array.isArray(ids) ? ids.slice(0, 200) : []);

  const running = new Map();
  const gone = (what) => ({ ok: false, code: 'secret', error: `${what} isn't saved on this PC. Type it again.` });

  ipcMain.handle('x:request:send', async (_e, run, s, { shared = true } = {}) => {
    if (!s || typeof s !== 'object') return { ok: false, code: 'url', error: 'Nothing to send.' };
    const rows = (Array.isArray(s.headers) ? s.headers : []).filter(Boolean);
    const got = await secrets.open([...rows.map((r) => r.secret), s.auth && s.auth.secret].filter(Boolean), s.url, { shared, use: true });
    if (got.code) return { ok: false, error: 'The token was saved for another address.', ...got };
    const headers = []; // [name, value, secret]
    for (const r of rows) {
      const v = r.secret ? got.values[r.secret] : r.v;
      if (v == null) return gone(`The value of ${String(r.k).slice(0, 60)}`);
      headers.push([r.k, v, !!r.secret]);
    }
    if (s.auth) {
      const v = s.auth.secret ? got.values[s.auth.secret] : '';
      if (v == null) return gone(s.auth.kind === 'basic' ? 'The password' : 'The token');
      if (s.auth.kind === 'bearer' && !v) return { ok: false, code: 'secret', error: 'Add a token, or set Auth to None.' };
      const i = headers.findIndex(([k]) => /^authorization$/i.test(k));
      if (i >= 0) headers.splice(i, 1);
      headers.push(['Authorization', s.auth.kind === 'basic' ? `Basic ${Buffer.from(`${s.auth.user || ''}:${v}`, 'utf8').toString('base64')}` : `Bearer ${v}`, true]);
    }
    const ctl = new AbortController();
    running.get(run)?.abort();
    running.set(run, ctl);
    try { return await send({ method: s.method, url: s.url, headers, body: s.body, follow: s.follow, shared }, { signal: ctl.signal }); } finally { if (running.get(run) === ctl) running.delete(run); }
  });
  ipcMain.handle('x:request:stop', (_e, run) => { running.get(run)?.abort(); });
  ipcMain.handle('x:request:keep', (_e, value, url) => secrets.keep(value, url));
  ipcMain.handle('x:request:bind', (_e, ids, url) => secrets.bind(idsOf(ids), url));
  ipcMain.handle('x:request:reveal', (_e, ids, url, { shared = true } = {}) => secrets.open(idsOf(ids), url, { shared }));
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
