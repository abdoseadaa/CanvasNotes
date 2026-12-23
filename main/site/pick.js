'use strict';

// Which files make up a page someone dropped: a folder, a zip or one HTML file.
// Projects are read as { name (with /), size, read() } lists, so folders and
// zips go through the same rules.

const fsp = require('fs').promises;
const path = require('path');
const { readZip, readEntry } = require('./zip');

const MAX_BYTES = 250 * 1024 * 1024;
const MAX_FILES = 8000;

/** A problem to tell the person about, in the message. */
class SiteError extends Error {}

const TOO_BIG = 'That\'s over 250 MB, which is too big to keep on a board.';
const TOO_MANY = 'That folder has too many files. Drop only the folder with the finished page in it.';
const SOURCE = 'This is a project\'s source code, which has to be built first. Run "npm run build" in it, then drop the folder again.';

const isHtml = (n) => /\.html?$/i.test(n);
// Never copied: packages, hidden files such as .env and .git, source maps.
const skipped = (name) => name.split('/').some((p) => p === 'node_modules' || p === '__MACOSX' || (p.startsWith('.') && p !== '.output')) || /\.map$|(^|\/)(thumbs\.db|desktop\.ini)$/i.test(name);

async function fromFolder(root) {
  const out = [];
  const walk = async (dir, pre, depth) => {
    if (depth > 24) return;
    for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
      const name = pre + d.name;
      if (skipped(name)) continue;
      const file = path.join(dir, d.name);
      // Links are left out: they can point anywhere on the computer.
      if (d.isDirectory()) await walk(file, `${name}/`, depth + 1);
      else if (d.isFile()) out.push({ name, file });
      if (out.length > MAX_FILES * 3) throw new SiteError(TOO_MANY);
    }
  };
  await walk(root, '', 0);
  return out.map((f) => ({ name: f.name, size: async () => (await fsp.stat(f.file)).size, read: () => fsp.readFile(f.file) }));
}

async function fromZip(file) {
  let all;
  try { all = await readZip(file); } catch { throw new SiteError('That zip couldn\'t be opened.'); }
  const out = [];
  for (const e of all.values()) {
    if (e.name.startsWith('/') || /^[a-z]:/i.test(e.name) || e.name.split('/').includes('..') || skipped(e.name)) continue;
    if (e.locked) throw new SiteError('That zip has a password. Unzip it and drop the folder.');
    out.push({ name: e.name, size: async () => e.size, read: () => readEntry(file, e, MAX_BYTES) });
  }
  return out;
}

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

/** Finds the finished page in a project: { prefix, entry }. */
async function findPage(files) {
  const names = files.map((f) => f.name);
  const has = new Set(names);
  let prefix = '';
  const here = () => names.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length));
  // A folder that only holds another folder, as unzipped downloads often are.
  for (let i = 0; i < 4; i++) {
    const tops = new Set(here().map((n) => (n.includes('/') ? `${n.split('/')[0]}/` : n)));
    if (tops.size !== 1 || ![...tops][0].endsWith('/')) break;
    prefix += [...tops][0];
  }
  const pkg = has.has(`${prefix}package.json`);
  const index = files.find((f) => f.name.toLowerCase() === `${prefix}index.html`.toLowerCase());
  const html = index ? (await index.read()).toString('utf8') : '';
  // A Vite project's own index.html points at source files a browser can't run.
  const source = /<script[^>]+src\s*=\s*["']?[^"'>\s]+\.(tsx?|jsx|vue|svelte)\b/i.test(html) || (pkg && /<script[^>]+src\s*=\s*["']?\.?\/?src\//i.test(html)) || /%PUBLIC_URL%/.test(html);
  if (index && !source) return { prefix, entry: index.name.slice(prefix.length) };
  const built = here().filter((n) => /^(dist|build|out|www|_site|\.output\/public)\/([^/]+\/){0,2}index\.html$/i.test(n)).sort((a, b) => a.split('/').length - b.split('/').length || byName(a, b))[0];
  if (built) return { prefix: prefix + built.slice(0, -10), entry: built.slice(-10) };
  if (source || pkg) throw new SiteError(SOURCE);
  const page = here().filter((n) => isHtml(n) && !n.includes('/')).sort(byName)[0];
  if (page) return { prefix, entry: page };
  throw new SiteError('There\'s no HTML page in that folder.');
}

// What a single HTML file may bring along from beside it. Not documents or data: a page
// from the internet could name those to get at them.
const PARTS = 'js|mjs|css|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|mp4|webm|ogv|mp3|wav|ogg|m4a|wasm|glb';
const PART = new RegExp(`\\.(${PARTS})$`, 'i');
const REFS = new RegExp(`(?:src|href|poster)\\s*=\\s*["']?([^"'\\s>]+)|url\\(\\s*["']?([^"')]+)|["'\`]([^"'\`\\s]+\\.(?:${PARTS}))["'\`]`, 'gi');

/** One HTML file, with the scripts, styles and pictures beside it that it uses. */
async function fromHtml(file) {
  const root = path.dirname(file);
  const entry = path.basename(file);
  const out = new Map([[entry, file]]);
  const missing = new Set();
  const queue = [entry];
  while (queue.length && out.size < 2000) {
    const name = queue.shift();
    if (!/\.(html?|css|m?js)$/i.test(name)) continue;
    const text = (await fsp.readFile(out.get(name))).toString('utf8');
    if (name === entry && /<script[^>]+src\s*=\s*["']?[^"'>\s]+\.(tsx?|jsx|vue|svelte)\b/i.test(text)) throw new SiteError('This page is part of a project that has to be built. Drop the project\'s folder instead.');
    for (const m of text.matchAll(REFS)) {
      let ref = m[1] || m[2] || m[3];
      if (!ref || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) continue;
      ref = ref.split(/[?#]/)[0];
      try { ref = decodeURIComponent(ref); } catch { continue; }
      if (!PART.test(ref)) continue;
      const tries = ref.startsWith('/') ? [ref.slice(1)] : [path.posix.join(path.posix.dirname(name), ref), path.posix.normalize(ref)];
      let found = false;
      for (const t of tries) {
        if (out.has(t)) { found = true; break; }
        if (t.startsWith('..') || skipped(t)) continue;
        const full = path.join(root, t);
        const st = await fsp.lstat(full).catch(() => null);
        if (st && st.isFile()) { out.set(t, full); queue.push(t); found = true; break; }
      }
      if (!found && m[1] && name === entry) missing.add(ref);
    }
  }
  return {
    entry, missing: missing.size,
    files: [...out].map(([name, full]) => ({ name, size: async () => (await fsp.stat(full)).size, read: () => fsp.readFile(full) })),
  };
}

/** What a path holds: { entry, files, missing }. null when it isn't a page or a folder at all. */
async function pickSite(p) {
  const st = await fsp.stat(p).catch(() => null);
  if (!st) throw new SiteError('That file or folder isn\'t there anymore.');
  const zip = !st.isDirectory() && /\.zip$/i.test(p);
  let r;
  if (!st.isDirectory() && !zip) {
    if (/\.(jsx|tsx)$/i.test(p)) throw new SiteError('That\'s React source code, which has to be built first. Drop a built folder, or the page saved as HTML.');
    if (!isHtml(p)) return null;
    r = await fromHtml(p);
  } else {
    const all = await (zip ? fromZip(p) : fromFolder(p));
    const { prefix, entry } = await findPage(all);
    r = { entry, missing: 0, files: all.filter((f) => f.name.startsWith(prefix)).map((f) => ({ ...f, name: f.name.slice(prefix.length) })) };
  }
  if (r.files.length > MAX_FILES) throw new SiteError(TOO_MANY);
  let bytes = 0;
  for (const f of r.files) { bytes += await f.size(); if (bytes > MAX_BYTES) throw new SiteError(TOO_BIG); }
  return { ...r, bytes };
}

module.exports = { pickSite, SiteError, isHtml, byName, MAX_BYTES };
