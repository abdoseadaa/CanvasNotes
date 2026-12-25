'use strict';

// Opens Claude or Claude Code with text already in the input. Nothing is sent
// there until the person presses Enter.
//
//   x:claude:send ({ to: 'chat' | 'code', text, files: [{ media, name } | { bytes, name }] })
//     -> { ok, long, files, paste } or { ok: false, error }
//
// The links are the documented ones (support.claude.com, "Open Claude Desktop
// with a link"): claude://claude.ai/new?q= and claude://code/new?q=, and
// claude-cli://open?q= for the terminal. They carry text only, and the app cuts
// it at about 14,000 characters. So longer text goes as a file. Chat gets files
// through the clipboard, to paste; Claude Code gets their paths, which it can read.

const { app, clipboard, ipcMain, shell } = require('electron');
const { execFile, spawn } = require('child_process');
const fsp = require('fs').promises;
const path = require('path');

const MAX_TEXT = 13500;
const MAX_CLI = 4800; // claude-cli:// takes 5,000
const MAX_LINK = 2000; // Windows opens links up to 2,081 characters
const MAX_ARGS = 30000; // and starts programs with up to 32,767
const MAX_FILES = 20;
const KEEP_MS = 2 * 864e5;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The program Windows opens a kind of link with, as [exe, ...arguments with %1], or null. */
const handlerOf = (scheme) => new Promise((resolve) => {
  execFile('reg', ['query', `HKCR\\${scheme}\\shell\\open\\command`, '/ve'], { windowsHide: true }, (err, out) => {
    const line = err ? null : /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(out);
    const parts = line ? line[1].trim().match(/"[^"]*"|\S+/g).map((s) => s.replace(/^"|"$/g, '')) : null;
    resolve(parts && parts.some((p) => p.includes('%1')) && /^claude\.exe$/i.test(path.basename(parts[0])) ? parts : null);
  });
});

const start = (cmd, url) => new Promise((resolve) => {
  try {
    const p = spawn(cmd[0], cmd.slice(1).map((a) => a.replace('%1', url)), { detached: true, stdio: 'ignore' });
    p.once('error', () => resolve(false));
    p.once('spawn', () => { p.unref(); resolve(true); });
  } catch { resolve(false); }
});

/** Opens a claude: link, however long. False when it couldn't. */
async function open(url, scheme) {
  if (url.length <= MAX_LINK) { try { await shell.openExternal(url); return true; } catch { return false; } }
  const cmd = await handlerOf(scheme);
  return cmd ? start(cmd, url) : false;
}

/** Puts files on the clipboard, as copying them in Explorer does. */
const copyFiles = (files) => new Promise((resolve) => {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath ($env:CN_FILES -split "\\|")'],
    { windowsHide: true, timeout: 15000, env: { ...process.env, CN_FILES: files.join('|') } }, (err) => resolve(!err));
});

exports.register = (ctx) => {
  const DIR = path.join(app.getPath('temp'), 'CanvasNotes for Claude');
  const testing = !!process.env.CANVASNOTES_USERDATA;

  async function keep(name, data) {
    await fsp.mkdir(DIR, { recursive: true });
    for (const f of await fsp.readdir(DIR)) { // what was sent days ago has been read
      const p = path.join(DIR, f);
      try { if (Date.now() - (await fsp.stat(p)).mtimeMs > KEEP_MS) await fsp.unlink(p); } catch { /* in use */ }
    }
    const { name: base, ext } = path.parse(String(name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(-80) || 'file');
    const file = path.join(DIR, `${base || 'file'} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}${ext}`);
    await fsp.writeFile(file, data);
    return file;
  }

  async function filePaths(list) {
    const out = [];
    for (const f of (Array.isArray(list) ? list : []).slice(0, MAX_FILES)) {
      if (f && typeof f.media === 'string') {
        const p = path.join(ctx.paths.MEDIA, path.basename(f.media));
        if (!ctx.isInside(ctx.paths.MEDIA, p)) continue;
        try { await fsp.access(p); out.push(p); } catch { /* gone */ }
      } else if (f && f.bytes && f.bytes.byteLength) out.push(await keep(f.name, Buffer.from(f.bytes)));
    }
    return out;
  }

  ipcMain.handle('x:claude:send', async (_e, o = {}) => {
    let text = String(o.text || '').trim();
    const code = o.to === 'code';
    const dry = testing && !o.real; // tests see what would open, and nothing does
    const desk = !!app.getApplicationNameForProtocol('claude://');
    const cli = code && !desk && !!app.getApplicationNameForProtocol('claude-cli://');
    if (code && !desk && !cli) return { ok: false, error: 'Claude Code isn\'t on this PC. Get the Claude app from claude.com/download.' };

    let files = await filePaths(o.files);
    if (!text && !files.length) return { ok: false, error: 'There is nothing to send yet.' };

    if (!desk && !code) { // no app: the web page, with the text on the clipboard
      if (!dry) { clipboard.writeText(text); await shell.openExternal('https://claude.ai/new'); }
      return { ok: true, paste: 'text', files: 0, lost: files.length };
    }

    const link = (q) => (cli ? 'claude-cli://open?q=' : code ? 'claude://code/new?q=' : 'claude://claude.ai/new?q=') + encodeURIComponent(q);
    const withPaths = () => [text, ...(code && files.length ? [files.map((f) => `File: ${f}`).join('\n')] : [])].filter(Boolean).join('\n\n');
    let url = link(withPaths());
    const long = withPaths().length > (cli ? MAX_CLI : MAX_TEXT) || url.length > MAX_ARGS;
    const asFile = async () => {
      const notes = await keep('Notes.md', `\uFEFF${text}\n`);
      files = [notes, ...files];
      text = code ? 'Read my notes in the first file below.' : 'My notes are in the attached file.';
      url = link(withPaths());
    };
    if (long) await asFile();

    const paste = !code && files.length > 0;
    if (dry) return { ok: true, long, files: files.length, paste: paste ? 'files' : null, url, paths: files };
    const copied = !paste || await copyFiles(files);
    if (paste) { ctx.send('x:claude:pasting', { files: files.length, long, copied }); await wait(1400); } // read it before Claude covers the window
    let ok = await open(url, cli ? 'claude-cli' : 'claude');
    if (!ok && !long) { // the link was too long for Windows after all
      await asFile();
      if (!code) await copyFiles(files);
      ok = await open(url, cli ? 'claude-cli' : 'claude');
    }
    return ok ? { ok, long, files: files.length, paste: paste ? 'files' : null } : { ok: false, error: 'Claude couldn\'t be opened.' };
  });
};
