'use strict';

// Search across all boards.
//
// The main process keeps an index of every board file in boards/. It stays
// fresh three ways: a file watcher marks changed boards, a cheap stat pass
// runs when the palette opens, and the page can hand over the open board so
// edits that haven't been written yet are found too.
//
// Channels:
//   x:search:query   ({ q, ids })          -> { groups, tags, total }
//   x:search:tags    ({ ids })             -> [{ tag, count }]
//   x:search:refresh ({ board? })          -> true

const { ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const { linksIn, itemTime, isDay } = require('../lib/notes');
const { replaceTags } = require('../lib/tags');

const fsp = fs.promises;

let ctx = null;
const index = new Map(); // id -> { id, title, titleN, mtime, size, entries, live }
const dirty = new Set();
const changeListeners = []; // fns(boardId), when a board file changes
let built = false;
let refreshing = null;
let itemTextFn = null;

// ---------- item text ----------

// Same as itemText() in src/js/model.js. Used only if that file can't be loaded here.
function fallbackItemText(it) {
  if (!it) return '';
  const plain = (v) => String(v || '');
  const fromHtml = (html) => replaceTags(String(html || ''), (t) => (/^<(br\b|\/(p|div|li|h\d)>)/i.test(t) ? '\n' : ''))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  switch (it.type) {
    case 'text':
    case 'sticky':
      return it.text ? plain(it.text) : fromHtml(it.html);
    case 'checklist':
      return [it.title || '', ...(Array.isArray(it.rows) ? it.rows : []).map((r) => (r && r.text) || '')].filter(Boolean).join('\n');
    case 'video':
      return [it.title || '', it.url || ''].filter(Boolean).join('\n');
    case 'audio':
      return plain(it.name || 'Voice note');
    case 'image':
      return plain(it.caption);
    case 'link':
      return [it.title || '', it.desc || '', it.url || ''].filter(Boolean).join('\n');
    case 'pdf':
      return plain(it.name || 'PDF');
    case 'site':
      return [it.title || '', it.text || ''].filter(Boolean).join('\n');
    case 'table':
      return (Array.isArray(it.rows) ? it.rows : []).map((r) => Object.values((r && r.cells) || {})
        .map((v) => (v === true ? '✓' : typeof v === 'string' ? v : '')).join('\t')).join('\n');
    case 'db':
      return [it.title || '', ...(Array.isArray(it.rows) ? it.rows : []).map((r) => Object.values((r && r.v) || {}).filter((v) => typeof v === 'string' || typeof v === 'number').join('\t'))].filter(Boolean).join('\n');
    case 'cards':
      return [it.title || '', ...(Array.isArray(it.cards) ? it.cards : []).flatMap((c) => c && [c.q, c.a, ...(c.options || []), c.why])].filter(Boolean).join('\n');
    case 'code':
      return [it.name || '', it.text || ''].filter(Boolean).join('\n');
    case 'math':
      return plain(it.tex);
    default:
      return plain(it.text || it.title || (it.html ? fromHtml(it.html) : ''));
  }
}

/** Load itemText() from the page's model.js so search always matches what the app shows. */
async function loadItemText() {
  const file = path.join(ctx.paths.SRC, 'js', 'model.js');
  try {
    const src = await fsp.readFile(file, 'utf8');
    if (!/^\s*import\s/m.test(src)) {
      const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
      if (typeof mod.itemText === 'function') return mod.itemText;
    }
  } catch { /* fall through */ }
  try {
    const mod = await import(pathToFileURL(file).href);
    if (typeof mod.itemText === 'function') return mod.itemText;
  } catch { /* fall through */ }
  return fallbackItemText;
}

function textOf(it) {
  try {
    const t = itemTextFn ? itemTextFn(it) : fallbackItemText(it);
    return typeof t === 'string' ? t : String(t || '');
  } catch {
    return fallbackItemText(it);
  }
}

// ---------- normalizing ----------

const MARKS = /\p{M}/gu;

/** Lower-case, accent-free copy of s, plus a map back to s's indexes when lengths differ. */
function norm(s) {
  const simple = s.normalize('NFD').replace(MARKS, '').toLowerCase();
  if (simple.length === s.length) return { n: simple, map: null };
  let n = '';
  const map = [];
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const out = ch.normalize('NFD').replace(MARKS, '').toLowerCase();
    for (let k = 0; k < out.length; k++) map.push(i);
    n += out;
    i += ch.length;
  }
  map.push(s.length);
  return { n, map };
}

const normQ = (s) => s.normalize('NFD').replace(MARKS, '').toLowerCase();
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]{1,40})/gu;

function tagsIn(text) {
  const out = new Set();
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(text))) out.add(m[2].toLowerCase());
  return [...out];
}

// ---------- building ----------

function indexBoard(b, stat) {
  if (!b || !ctx.validId(b.id)) return null;
  const entries = [];
  // Boards with a password are found by title only, even while they're open.
  const items = Array.isArray(b.items) && !b.locked ? b.items : [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it.id !== 'string' || typeof it.type !== 'string') continue;
    const text = textOf(it).slice(0, 20000);
    if (!text.trim()) continue;
    const { n, map } = norm(text);
    entries.push({
      id: it.id, type: it.type, style: it.style || null, kind: it.kind || null, order: i,
      // #include in code isn't a tag
      text, n, map, tags: it.type === 'code' || it.type === 'math' ? [] : tagsIn(text), at: itemTime(it),
    });
  }
  const title = String(b.title || 'Untitled');
  return {
    id: b.id, title, titleN: normQ(title), updatedAt: +b.updatedAt || 0,
    mtime: stat ? stat.mtimeMs : 0, size: stat ? stat.size : 0, entries,
    // For other features (see `shared` below).
    locked: !!b.locked, mode: b.mode === 'space' ? 'space' : 'tidy', createdAt: +b.createdAt || 0,
    daily: b.extra && isDay(b.extra.daily) ? b.extra.daily : null, links: linksIn(items),
  };
}

async function readBoard(id) {
  const file = path.join(ctx.paths.BOARDS, `${id}.json`);
  try {
    const stat = await fsp.stat(file);
    const b = await ctx.readJson(file);
    const rec = indexBoard(b, stat);
    if (rec) index.set(id, rec); else index.delete(id);
  } catch {
    index.delete(id);
  }
}

async function inBatches(list, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const x = list[i++]; await fn(x); }
  });
  await Promise.all(workers);
}

/** Stat every board file and re-read the ones that changed. */
function refreshAll() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    let names = [];
    try { names = await fsp.readdir(ctx.paths.BOARDS); } catch { names = []; }
    const ids = names.filter((nm) => nm.endsWith('.json')).map((nm) => nm.slice(0, -5)).filter(ctx.validId);
    const present = new Set(ids);
    for (const id of index.keys()) if (!present.has(id)) index.delete(id);
    const stale = [];
    await inBatches(ids, 24, async (id) => {
      try {
        const st = await fsp.stat(path.join(ctx.paths.BOARDS, `${id}.json`));
        const rec = index.get(id);
        if (!rec || rec.mtime !== st.mtimeMs || rec.size !== st.size) stale.push(id);
      } catch { index.delete(id); }
    });
    await inBatches(stale, 12, readBoard);
    dirty.clear();
    built = true;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function ensureFresh() {
  if (!built) { await refreshAll(); return; }
  if (refreshing) await refreshing;
  if (dirty.size) {
    const ids = [...dirty];
    dirty.clear();
    await inBatches(ids, 12, readBoard);
  }
}

function watch() {
  try {
    const w = fs.watch(ctx.paths.BOARDS, { persistent: false }, (_ev, name) => {
      if (!name) { built = false; return; }
      const nm = String(name);
      if (!nm.endsWith('.json')) return;
      const id = nm.slice(0, -5);
      if (ctx.validId(id)) { dirty.add(id); changeListeners.forEach((fn) => fn(id)); }
    });
    w.on('error', () => { built = false; });
  } catch {
    // No watcher: the stat pass when the palette opens keeps things fresh.
  }
}

// ---------- querying ----------

function parseQuery(q) {
  const raw = String(q || '').slice(0, 300);
  const endsWithSpace = /\s$/.test(raw);
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const terms = [];
  const tags = [];
  parts.forEach((p, i) => {
    if (p.startsWith('#')) {
      const t = normQ(p.slice(1)).replace(/[^\p{L}\p{N}_-]/gu, '');
      // The tag being typed matches as a prefix; finished ones match exactly.
      if (t) tags.push({ t, prefix: i === parts.length - 1 && !endsWithSpace });
      else if (i === parts.length - 1) tags.push({ t: '', prefix: true });
    } else {
      const t = normQ(p);
      if (t) terms.push(t);
    }
  });
  return { terms, tags };
}

const tagOk = (entryTags, f) => (f.prefix ? entryTags.some((x) => x.startsWith(f.t)) : entryTags.includes(f.t));

function toOrig(e, i) { return e.map ? e.map[Math.min(i, e.map.length - 1)] : i; }

/** The line around the first match, cut to a readable length, with highlight ranges. */
function snippet(e, needles) {
  const text = e.text;
  let first = -1;
  for (const nd of needles) {
    const at = e.n.indexOf(nd);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  const o = first >= 0 ? toOrig(e, first) : 0;
  let ls = text.lastIndexOf('\n', o - 1) + 1;
  let le = text.indexOf('\n', o);
  if (le < 0) le = text.length;
  const MAX = 140;
  if (le - ls > MAX) {
    const s = Math.max(ls, o - 50);
    ls = s > ls ? text.lastIndexOf(' ', s) + 1 || s : ls;
    if (ls < s - 15) ls = s;
    le = Math.min(le, ls + MAX);
  }
  const pre = ls > 0 && text.slice(0, ls).trim() ? '…' : '';
  const post = le < text.length && text.slice(le).trim() ? '…' : '';
  const part = text.slice(ls, le);
  const ranges = [];
  for (const nd of needles) {
    if (!nd) continue;
    let from = 0;
    const seg = e.n;
    while (ranges.length < 30) {
      const at = seg.indexOf(nd, from);
      if (at < 0) break;
      from = at + nd.length;
      const s = toOrig(e, at);
      const en = toOrig(e, at + nd.length);
      if (s >= le) break;
      if (en <= ls) continue;
      ranges.push([Math.max(0, s - ls) + pre.length, Math.min(le, en) - ls + pre.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const l = merged[merged.length - 1];
    if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else merged.push([...r]);
  }
  return { text: pre + part + post, ranges: merged };
}

function titleRanges(title, terms) {
  const { n, map } = norm(title);
  const e = { n, map };
  const out = [];
  for (const t of terms) {
    const at = n.indexOf(t);
    if (at >= 0) out.push([toOrig(e, at), toOrig(e, at + t.length)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

function wordStart(n, t) {
  const at = n.indexOf(t);
  return at === 0 || (at > 0 && /[^\p{L}\p{N}]/u.test(n[at - 1]));
}

/** Nothing for a board that got a password after it was indexed. */
const entriesOf = (b) => (ctx && ctx.boards.isLocked(b.id) ? [] : b.entries);

const PER_BOARD = 6;
const MAX_GROUPS = 40;

function query({ q, ids } = {}) {
  const { terms, tags } = parseQuery(q);
  const allowed = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [...index.keys()];
  const groups = [];
  let total = 0;
  if (!terms.length && !tags.length) return { groups, total, tags: [] };

  for (const [order, id] of allowed.entries()) {
    const b = index.get(id);
    if (!b) continue;
    const titleHit = !tags.length && terms.length && terms.every((t) => b.titleN.includes(t));
    const items = [];
    let score = 0;
    for (const e of entriesOf(b)) {
      if (tags.length && !tags.every((f) => tagOk(e.tags, f))) continue;
      if (terms.length && !terms.every((t) => e.n.includes(t))) continue;
      const needles = terms.length ? terms : tags.map((f) => `#${f.t}`);
      let s = 1;
      for (const t of terms) if (wordStart(e.n, t)) s += 1;
      if (e.type === 'text' && (e.style === 'h1' || e.style === 'h2')) s += 1;
      score += s;
      items.push({ e, s, needles });
    }
    if (!titleHit && !items.length) continue;
    total += items.length + (titleHit ? 1 : 0);
    if (titleHit) score += 20 + terms.filter((t) => wordStart(b.titleN, t)).length * 5;
    groups.push({
      id: b.id,
      title: b.title,
      titleHit: !!titleHit,
      titleRanges: titleHit ? titleRanges(b.title, terms) : [],
      count: items.length,
      score: score + Math.max(0, 3 - order * 0.01),
      updatedAt: b.updatedAt,
      items: items.slice(0, PER_BOARD).map(({ e, needles }) => {
        const sn = snippet(e, needles);
        return { id: e.id, type: e.type, style: e.style, kind: e.kind, text: sn.text, ranges: sn.ranges, tags: e.tags.slice(0, 8) };
      }),
    });
  }
  groups.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  return { groups: groups.slice(0, MAX_GROUPS), total };
}

function allTags(ids) {
  const allowed = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [...index.keys()];
  const counts = new Map();
  for (const id of allowed) {
    const b = index.get(id);
    if (!b) continue;
    for (const e of entriesOf(b)) for (const t of e.tags) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts].map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, 300);
}

// ---------- wiring ----------

function register(c) {
  ctx = c;
  // Re-index once the app's own itemText() is loaded.
  loadItemText().then((fn) => { itemTextFn = fn; index.clear(); built = false; });
  watch();
  ctx.boards.onLockChange((id) => { index.delete(id); dirty.add(id); });

  ipcMain.handle('x:search:refresh', async (_e, opts = {}) => {
    await refreshAll();
    if (opts && opts.board && ctx.validId(opts.board.id)) {
      // The open board may have edits that aren't on disk yet. Keep the file's
      // stat so the next save (a new stat) replaces this copy.
      const prev = index.get(opts.board.id);
      const rec = indexBoard(opts.board, null);
      if (rec) {
        if (prev) { rec.mtime = prev.mtime; rec.size = prev.size; rec.locked = rec.locked || prev.locked; }
        index.set(rec.id, rec);
      }
    }
    return true;
  });

  ipcMain.handle('x:search:query', async (_e, opts = {}) => {
    await ensureFresh();
    const res = query(opts || {});
    if (opts && opts.withTags) res.tags = allTags(opts.ids);
    return res;
  });

  ipcMain.handle('x:search:tags', async (_e, opts = {}) => {
    await ensureFresh();
    return allTags(opts && opts.ids);
  });
}

/**
 * The index, for other main-process features. Records of locked boards have
 * `locked: true`; skip them.
 */
const shared = {
  index,
  /** Brings the index in line with the files on disk. */
  async refresh() { if (refreshing) await refreshing; await refreshAll(); },
  onChange: (fn) => changeListeners.push(fn),
  norm, normQ, snippet,
};

module.exports = { register, shared, _test: { parseQuery, norm, snippet, indexBoard, query, allTags, index, fallbackItemText } };
