'use strict';

// Finds daily notes by the date stored on the board. The page keeps that date
// in the library too; this is for a library file that was lost or rebuilt.
//
// Channel: x:daily:list () -> [{ id, daily }]

const { ipcMain } = require('electron');
const { shared: search } = require('./search');

exports.register = () => {
  ipcMain.handle('x:daily:list', async () => {
    await search.refresh();
    return [...search.index.values()].filter((r) => r.daily && !r.locked).map((r) => ({ id: r.id, daily: r.daily }));
  });
};
