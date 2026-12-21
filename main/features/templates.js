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

/** Media files any board still uses (so a template never deletes those). */
async function usedMedia() {
  const used = new Set();
  let names = [];
  try { names = await fsp.readdir(ctx.paths.BOARDS); } catch { return used; }
  for (const nm of names.filter((n) => n.endsWith('.json'))) {
    const b = await ctx.readJson(path.join(ctx.paths.BOARDS, nm));
    if (b && Array.isArray(b.items)) for (const it of b.items) if (it && typeof it.file === 'string') used.add(path.basename(it.file));
  }
  return used;
}

async function deleteMedia(_e, files) {
  if (!Array.isArray(files) || !files.length) return 0;
  const used = await usedMedia();
  let n = 0;
  for (const f of files.slice(0, 500)) {
    if (typeof f !== 'string' || used.has(path.basename(f))) continue;
    const p = mediaPath(f);
    if (p && fs.existsSync(p)) { await fsp.rm(p, { force: true }).catch(() => {}); n++; }
  }
  return n;
}

function register(c) {
  ctx = c;
  ipcMain.handle('x:templates:copy-media', copyMedia);
  ipcMain.handle('x:templates:delete-media', deleteMedia);
}

module.exports = { register };
