'use strict';

// Version history for the page. The versions are taken and stored by
// main/board-store.js whenever a board is saved.
//
// Channels:
//   x:versions:opened  (id)     the page opened a board: once a day, keep how it was
//   x:versions:list    (id)     -> { ok, list: [{ t, why }] }, newest first
//   x:versions:get     (id, t)  -> { ok, version: { t, why, board, changes, fromNow, missing } }
//   x:versions:restore (id, t)  keeps the current state, then -> { ok, content: { title, items, extra } }
//   x:versions:copy    (id, t)  -> { ok, meta } of the new board
// A locked board answers { ok: false, locked: true }.

const { ipcMain } = require('electron');

function register(ctx) {
  const { boards } = ctx;
  function handle(channel, key, fn) {
    ipcMain.handle(channel, async (_e, id, t) => {
      if (!ctx.validId(id)) return { ok: false, error: 'That board couldn\'t be read.' };
      try {
        const r = await fn(id, Number(t));
        return r === null ? { ok: false, locked: true, error: 'Unlock the board first.' } : { ok: true, [key]: r };
      } catch (err) {
        console.error(`${channel}:`, err.code || err.message);
        return { ok: false, error: 'That version couldn\'t be read.' };
      }
    });
  }
  handle('x:versions:list', 'list', (id) => boards.listVersions(id));
  handle('x:versions:get', 'version', (id, t) => boards.getVersion(id, t));
  handle('x:versions:restore', 'content', (id, t) => boards.restoreVersion(id, t));
  handle('x:versions:copy', 'meta', (id, t) => boards.copyVersion(id, t));
  ipcMain.handle('x:versions:opened', async (_e, id) => {
    if (ctx.validId(id)) await boards.opened(id).catch((err) => console.error('Version history:', err.message));
  });
}

module.exports = { register };
