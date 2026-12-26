'use strict';

// Finds daily notes by the date stored on the board. The page keeps that date
// in the library too; this is for a library file that was lost or rebuilt.
//
// Boards of someone else never count, whatever date they say they have.
//
// Channel: x:daily:list () -> [{ id, daily }]

const { ipcMain } = require('electron');
const { shared: search } = require('./search');
const { readForeign } = require('../lib/shared-boards');

exports.register = (ctx) => {
  ipcMain.handle('x:daily:list', async () => {
    await search.refresh();
    const foreign = (await readForeign(ctx)) || new Map();
    return [...search.index.values()].filter((r) => r.daily && !r.locked && !foreign.get(r.id)).map((r) => ({ id: r.id, daily: r.daily }));
  });
};
