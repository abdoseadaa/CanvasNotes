'use strict';

// Databases on all boards, for live lists (src/js/db-source.js).
//
// A board file is read again only when its size or time changed, and kept here
// only if it has a database on it. Boards with a password are never read.
//
// Channels:
//   x:db:all ({ except? }) -> [{ boardId, board, db: { id, title, fields, rows } }]
//   x:db:changed ([ids])   sent when board files that have (or had) databases change

const path = require('path');
const fs = require('fs');
const { ipcMain } = require('electron');
const { shared: search } = require('./search');

const fsp = fs.promises;
const HAS_DB = /"type":\s*"db"/;

exports.register = (ctx) => {
  const { BOARDS } = ctx.paths;
  const index = new Map(); // board id -> { mtime, size, title, dbs }
  let running = null;

  async function read(id) {
    const file = path.join(BOARDS, `${id}.json`);
    const st = await fsp.stat(file).catch(() => null);
    if (!st || ctx.boards.isLocked(id)) { index.delete(id); return; }
    const had = index.get(id);
    if (had && had.mtime === st.mtimeMs && had.size === st.size) return;
    const rec = { mtime: st.mtimeMs, size: st.size, title: 'Untitled', dbs: [] };
    try {
      const raw = await fsp.readFile(file, 'utf8');
      if (HAS_DB.test(raw)) {
        const b = JSON.parse(raw);
        if (b && !b.locked && Array.isArray(b.items)) {
          rec.title = String(b.title || 'Untitled').slice(0, 200);
          rec.dbs = b.items.filter((it) => it && it.type === 'db' && typeof it.id === 'string' && Array.isArray(it.fields) && Array.isArray(it.rows))
            .map((it) => ({ id: it.id, title: String(it.title || ''), fields: it.fields, rows: it.rows }));
        }
      }
    } catch {
      // Half-written or damaged: keep what we had until the file changes again.
      if (had) had.mtime = 0;
      return;
    }
    index.set(id, rec);
  }

  /** One stat per board when nothing changed. */
  async function refresh() {
    const names = await fsp.readdir(BOARDS).catch(() => []);
    const ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(ctx.validId);
    const present = new Set(ids);
    for (const id of [...index.keys()]) if (!present.has(id)) index.delete(id);
    for (let i = 0; i < ids.length; i += 12) await Promise.all(ids.slice(i, i + 12).map(read));
  }

  ipcMain.handle('x:db:all', async (_e, opts = {}) => {
    if (!running) running = refresh().finally(() => { running = null; });
    await running;
    const out = [];
    for (const [id, rec] of index) {
      if (opts && id === opts.except) continue;
      if (ctx.boards.isLocked(id)) continue; // got a password since
      for (const db of rec.dbs) out.push({ boardId: id, board: rec.title, db });
    }
    return out;
  });

  ctx.boards.onLockChange((id) => { index.delete(id); ctx.send('x:db:changed', [id]); });

  const changed = new Set();
  let timer = null;
  search.onChange((id) => {
    changed.add(id);
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const ids = [...changed];
      changed.clear();
      const before = new Map(ids.map((id2) => [id2, index.has(id2) && index.get(id2).dbs.length > 0]));
      await Promise.all(ids.map(read));
      const hit = ids.filter((id2) => before.get(id2) || (index.has(id2) && index.get(id2).dbs.length > 0));
      if (hit.length) ctx.send('x:db:changed', hit);
    }, 400);
  });
};
