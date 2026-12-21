'use strict';

// Opens a file from the media folder in its default app (PDF cards use this).
//   window.cn.invoke('x:media:open', fileName) -> '' on success, or an error message

const { ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

exports.register = (ctx) => {
  ipcMain.handle('x:media:open', async (_e, name) => {
    if (typeof name !== 'string' || !name) return 'No file';
    const { MEDIA } = ctx.paths;
    const file = path.join(MEDIA, path.basename(name));
    if (!ctx.isInside(MEDIA, file) || !fs.existsSync(file)) return 'File not found';
    return shell.openPath(file);
  });
};
