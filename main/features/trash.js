'use strict';

// Trash: "Delete board" moves the board file into <library>/trash/ and keeps
// its media and version history, so it can be restored. "Delete forever" removes the file and any
// media no other board uses. Boards older than 30 days are purged at startup.
//
// trash/<id>.json       the board file, as it was
// trash/<id>.meta.json  { id, title, icon, deletedAt, meta } (meta = its library entry)

const crypto = require('crypto');
const path = require('path');
const fsp = require('fs').promises;
const { ipcMain } = require('electron');

const KEEP_DAYS = 30;

function register(ctx) {
  const dirs = () => {
    const { LIB, BOARDS } = ctx.paths;
    return { TRASH: path.join(LIB, 'trash'), BOARDS };
  };
  const exists = (f) => fsp.access(f).then(() => true, () => false);

  async function move(src, dst) {
    for (let i = 0; i < 6; i++) {
      try { await fsp.rename(src, dst); return; } catch (err) {
        if (i === 5) throw err;
        await new Promise((r) => setTimeout(r, 60 * (i + 1)));
      }
    }
  }

  async function list() {
    const { TRASH } = dirs();
    const files = await fsp.readdir(TRASH).catch(() => []);
    const out = [];
    for (const n of files) {
      if (!n.endsWith('.json') || n.endsWith('.meta.json')) continue;
      const id = n.slice(0, -5);
      if (!ctx.validId(id)) continue;
      let info = await ctx.readJson(path.join(TRASH, `${id}.meta.json`));
      if (!info) {
        // Meta missing (e.g. a crash mid-move): fall back to the board itself.
        const b = await ctx.readJson(path.join(TRASH, n));
        const st = await fsp.stat(path.join(TRASH, n)).catch(() => null);
        info = { id, title: (b && b.title) || 'Untitled', deletedAt: st ? st.mtimeMs : Date.now(), meta: null };
      }
      out.push({ id, title: String(info.title || 'Untitled'), icon: info.icon || null, deletedAt: Number(info.deletedAt) || 0, meta: info.meta || null });
    }
    return out.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  async function deleteForever(id) {
    if (!ctx.validId(id)) return false;
    const { TRASH } = dirs();
    // Also deletes its version history, and media nothing else uses.
    await ctx.boards.removeForever(id, { trash: true });
    await fsp.rm(path.join(TRASH, `${id}.meta.json`), { force: true });
    return true;
  }

  async function purgeOld() {
    const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
    for (const t of await list()) {
      if (t.deletedAt && t.deletedAt < cutoff) await deleteForever(t.id).catch((err) => console.error(err));
    }
  }

  ipcMain.handle('x:trash:move', async (_e, id, meta) => {
    if (!ctx.validId(id)) return false;
    const { TRASH, BOARDS } = dirs();
    await fsp.mkdir(TRASH, { recursive: true });
    const src = path.join(BOARDS, `${id}.json`);
    if (!(await exists(src))) return false;
    const board = await ctx.readJson(src);
    const m = meta && typeof meta === 'object' ? meta : {};
    const info = {
      id,
      title: String((board && board.title) || m.title || 'Untitled').slice(0, 200),
      icon: typeof m.icon === 'string' ? m.icon.slice(0, 80) : (board && board.extra && board.extra.icon) || null,
      deletedAt: Date.now(),
      meta: JSON.parse(JSON.stringify(m)),
    };
    await ctx.writeAtomic(path.join(TRASH, `${id}.meta.json`), JSON.stringify(info));
    // The page flushes its saves and drops the board from the library first,
    // so nothing writes this file while it moves.
    await ctx.boards.exclusive(id, () => move(src, path.join(TRASH, `${id}.json`)));
    await ctx.boards.lock(id); // a board with a password asks for it again after a restore
    return true;
  });

  ipcMain.handle('x:trash:list', () => list());

  /** Someone else's board, back as one's own: a new board with the same content. */
  async function restoreCopy(id, info) {
    const { TRASH } = dirs();
    let board = await ctx.readJson(path.join(TRASH, `${id}.json`));
    if (!board || !Array.isArray(board.items)) return null;
    const next = crypto.randomUUID();
    // Links to places on this board lead to the copy.
    if (/^[\w-]{20,}$/.test(id)) board = JSON.parse(JSON.stringify(board).replaceAll(id, next));
    delete board.sync;
    if (board.extra) delete board.extra.daily;
    Object.assign(board, { id: next, updatedAt: Date.now() });
    await ctx.boards.save(board);
    await deleteForever(id); // its files stay: the copy uses them
    const { shared, daily, locked, order, pinned, ...meta } = info.meta;
    return { ...meta, id: next, title: board.title || 'Untitled', updatedAt: board.updatedAt };
  }

  ipcMain.handle('x:trash:restore', async (_e, id, opts) => {
    if (!ctx.validId(id)) return null;
    const { TRASH, BOARDS } = dirs();
    const src = path.join(TRASH, `${id}.json`);
    const dst = path.join(BOARDS, `${id}.json`);
    if (!(await exists(src)) || (await exists(dst))) return null;
    const info = (await ctx.readJson(path.join(TRASH, `${id}.meta.json`))) || {};
    if (!(opts && opts.same) && info.meta && info.meta.shared && info.meta.shared.role !== 'owner') return restoreCopy(id, info);
    const board = await ctx.readJson(src);
    await ctx.boards.exclusive(id, () => move(src, dst));
    await fsp.rm(path.join(TRASH, `${id}.meta.json`), { force: true });
    const meta = info.meta && typeof info.meta === 'object' ? info.meta : {};
    delete meta.locked;
    return {
      ...meta,
      ...((await ctx.boards.checkLocked(id)) ? { locked: true } : {}),
      id,
      title: (board && board.title) || meta.title || 'Untitled',
      updatedAt: (board && board.updatedAt) || meta.updatedAt || Date.now(),
    };
  });

  ipcMain.handle('x:trash:delete', (_e, id) => deleteForever(id));

  ipcMain.handle('x:trash:empty', async () => {
    for (const t of await list()) await deleteForever(t.id);
    return true;
  });

  purgeOld().catch((err) => console.error('Trash purge failed', err));
}

module.exports = { register, KEEP_DAYS };
