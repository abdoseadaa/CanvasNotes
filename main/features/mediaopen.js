'use strict';

// Opens a PDF from the media folder in its default app (PDF cards use this).
//   window.cn.invoke('x:media:open', fileName) -> '' on success, or an error message
//
// Others can write on a shared board and add files to it, and Windows runs what
// it's told to open. So only a file that is a PDF by name and by content opens.

const { ipcMain, shell } = require('electron');
const path = require('path');
const fsp = require('fs').promises;

const NAME = /^[\w-][\w.-]{0,200}\.pdf$/i;

async function isPdf(file) {
  const f = await fsp.open(file, 'r');
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(5), 0, 5, 0);
    return bytesRead === 5 && buffer.toString('latin1') === '%PDF-';
  } finally { await f.close(); }
}

exports.register = (ctx) => {
  ipcMain.handle('x:media:open', async (_e, name) => {
    if (typeof name !== 'string' || !name) return 'No file';
    if (!NAME.test(name)) return 'It isn\'t a PDF.';
    const file = path.join(ctx.paths.MEDIA, name);
    if (!ctx.isInside(ctx.paths.MEDIA, file)) return 'File not found';
    try { if (!(await isPdf(file))) return 'It isn\'t a PDF.'; } catch { return 'File not found'; }
    return shell.openPath(file);
  });
};
