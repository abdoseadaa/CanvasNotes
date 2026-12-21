'use strict';

// Media for user templates. A board's images and voice notes are deleted with
// the board, so a template keeps its own copies, and every board made from it
// gets fresh copies too.
//
// Channels:
//   x:templates:copy-media   ([file])  -> { [oldFile]: newFile }
//   x:templates:delete-media ([file])  -> number removed

const { ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const fsp = fs.promises;
let ctx = null;

function mediaPath(file) {
  if (typeof file !== 'string' || !file) return null;
  const p = path.join(ctx.paths.MEDIA, path.basename(file));
  return ctx.isInside(ctx.paths.MEDIA, p) ? p : null;
}

async function copyMedia(_e, files) {
  const out = {};
  if (!Array.isArray(files)) return out;
  for (const f of [...new Set(files)].slice(0, 500)) {
    const src = mediaPath(f);
    if (!src || !fs.existsSync(src)) continue;
    const ext = (path.extname(src).slice(1).toLowerCase().match(/^[a-z0-9]{1,8}$/) || ['bin'])[0];
    const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
    try {
      await fsp.copyFile(src, path.join(ctx.paths.MEDIA, name));
      out[f] = name;
    } catch (err) {
      console.error(err);
    }
  }
  return out;
}

/** Deletes a template's media, except what a board, the trash or a version still uses. */
async function deleteMedia(_e, files) {
  return Array.isArray(files) ? ctx.boards.removeMedia(files.slice(0, 500)) : 0;
}

function register(c) {
  ctx = c;
  ipcMain.handle('x:templates:copy-media', copyMedia);
  ipcMain.handle('x:templates:delete-media', deleteMedia);
}

module.exports = { register };
