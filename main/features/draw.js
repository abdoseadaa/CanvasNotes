'use strict';

// Drawings on all boards, for the @ menu and for showing a drawing on another
// board (src/js/draw-source.js).
//
// A board file is read again only when its size or time changed, and kept here
// only if it has a drawing on it. Boards with a password are never read.
//
// Channels:
//   x:draw:list ({ except? }) -> [{ boardId, board, id, title, texts, n }]
//   x:draw:get (boardId, id)  -> { board, item } | null
//   x:draw:changed ([ids])    sent when board files that have (or had) drawings change

const path = require('path');
const fs = require('fs');
const { ipcMain } = require('electron');
const { shared: search } = require('./search');

const fsp = fs.promises;
const HAS = /"type":\s*"drawing"/;

const words = (v) => (typeof v === 'string' ? v : ''); // others may write on a shared board, so a title can be anything
/** Ink drawn straight on the Space canvas isn't a drawing of its own. Like isInk() in src/js/draw-core.js. */
const isInk = (it) => (Array.isArray(it.els) ? !!it.bare : !(it.vw === 640 && it.vh === 280));

exports.register = (ctx) => {
  const { BOARDS } = ctx.paths;
  const index = new Map(); // board id -> { mtime, size, title, items }
  let running = null;

  async function read(id) {
    const file = path.join(BOARDS, `${id}.json`);
    const st = await fsp.stat(file).catch(() => null);
    if (!st || ctx.boards.isLocked(id)) { index.delete(id); return; }
    const had = index.get(id);
    if (had && had.mtime === st.mtimeMs && had.size === st.size) return;
    const rec = { mtime: st.mtimeMs, size: st.size, title: 'Untitled', items: [] };
    try {
      const raw = await fsp.readFile(file, 'utf8');
      if (HAS.test(raw)) {
        const b = JSON.parse(raw);
        if (b && !b.locked && Array.isArray(b.items)) {
          rec.title = (words(b.title) || 'Untitled').slice(0, 200);
          rec.items = b.items.filter((it) => it && it.type === 'drawing' && typeof it.id === 'string' && !isInk(it));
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

  ipcMain.handle('x:draw:list', async (_e, opts = {}) => {
    if (!running) running = refresh().finally(() => { running = null; });
    await running;
    const out = [];
    // Boards changed last come first.
    for (const [id, rec] of [...index].sort((a, b) => b[1].mtime - a[1].mtime)) {
      if (opts && id === opts.except) continue;
      if (ctx.boards.isLocked(id)) continue; // got a password since
      rec.items.forEach((it, i) => {
        const text = (Array.isArray(it.els) ? it.els : []).map((el) => words(el && el.text)).find((t) => t.trim()) || '';
        out.push({ boardId: id, board: rec.title, id: it.id, title: words(it.title).slice(0, 200), text: text.slice(0, 80), n: i + 1 });
      });
    }
    return out;
  });

  ipcMain.handle('x:draw:get', async (_e, boardId, id) => {
    if (!ctx.validId(boardId) || typeof id !== 'string') return null;
    await read(boardId);
    const rec = index.get(boardId);
    if (!rec || ctx.boards.isLocked(boardId)) return null;
    const item = rec.items.find((it) => it.id === id);
    return item ? { board: rec.title, item, n: rec.items.indexOf(item) + 1 } : null;
  });

  ctx.boards.onLockChange((id) => { index.delete(id); ctx.send('x:draw:changed', [id]); });

  const changed = new Set();
  let timer = null;
  search.onChange((id) => {
    changed.add(id);
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const ids = [...changed];
      changed.clear();
      const had = new Set(ids.filter((x) => index.has(x) && index.get(x).items.length > 0));
      await Promise.all(ids.map(read));
      const hit = ids.filter((x) => had.has(x) || (index.has(x) && index.get(x).items.length > 0));
      if (hit.length) ctx.send('x:draw:changed', hit);
    }, 400);
  });
};
