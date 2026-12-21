'use strict';

// Version history: the file format, thinning, and what changed between two
// versions. No Electron and no file access here (see tools/test-protect.mjs).
//
// history/<board id>/<time>.v       a plain version
// history/<board id>/<time>.lock.v  an encrypted one (boards with a password)
// Each file is one line of JSON, { v, id, t, taken, why, media, enc? }, and
// then the gzipped board, encrypted when `enc` is there. `t` is when that
// content was saved, `taken` when the version was made.

const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { encrypt, decrypt, mediaOf, parseBoard } = require('./crypto');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const EVERY_MS = 10 * 60 * 1000;
const CAP_BYTES = 300 * 1024 * 1024;
const MAX_CONTENT = 256 * 1024 * 1024;
const NAME_RE = /^(\d{1,16})(\.lock)?\.v$/;

const fileName = (t, locked) => `${t}${locked ? '.lock' : ''}.v`;
function parseName(name) {
  const m = NAME_RE.exec(name);
  return m ? { name, t: Number(m[1]), locked: !!m[2] } : null;
}

const versionAad = (id, t) => `canvasnotes:version:1:${id}:${t}`;

/** s: { key, salt, kdf } to encrypt it, or null. */
async function encodeVersion({ id, t, taken, why, board }, s) {
  const { locked, ...plain } = board;
  const head = { v: 1, id, t, taken, why, media: mediaOf(plain) };
  let body = await gzip(Buffer.from(JSON.stringify(plain), 'utf8'));
  if (s) {
    const e = encrypt(s.key, body, versionAad(id, t));
    head.enc = { kdf: s.kdf, salt: s.salt, iv: e.iv, tag: e.tag };
    body = e.data;
  }
  return Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`, 'utf8'), body]);
}

/** The first line of a version file, or null when it isn't all there. */
function decodeHead(buf) {
  const nl = buf.indexOf(10);
  if (nl < 0) return null;
  try {
    const h = JSON.parse(buf.toString('utf8', 0, nl));
    return h && h.v === 1 && Number.isFinite(h.t) ? { ...h, media: Array.isArray(h.media) ? h.media : [], size: nl + 1 } : null;
  } catch { return null; }
}

/** Throws when it's damaged or the key is wrong. */
async function decodeVersion(buf, key) {
  const head = decodeHead(buf);
  if (!head) throw new Error('Damaged version');
  let body = buf.subarray(head.size);
  if (head.enc) {
    if (!key) throw new Error('Locked version');
    body = decrypt(key, { ...head.enc, data: body }, versionAad(head.id, head.t));
  }
  return { head, board: parseBoard(await gunzip(body, { maxOutputLength: MAX_CONTENT })) };
}

// ---------- which versions to keep ----------

/**
 * Times to delete: everything stays for a day, then the last one of each hour
 * for a week, then the last one of each day for 90 days.
 */
function thin(times, now) {
  const drop = [];
  const seen = new Set();
  for (const t of [...times].sort((a, b) => b - a)) {
    const age = now - t;
    if (age <= DAY) continue;
    const slot = age <= 7 * DAY ? `h${Math.floor(t / HOUR)}` : age <= 90 * DAY ? new Date(t).toDateString() : null;
    if (!slot || seen.has(slot)) drop.push(t); else seen.add(slot);
  }
  return drop;
}

/**
 * files: [{ id, t, size }] across all boards. Returns the ones to delete to get
 * under `cap`: oldest first, and a board's newest version only as a last resort.
 */
function overCap(files, cap) {
  let total = files.reduce((n, f) => n + f.size, 0);
  if (total <= cap) return [];
  const newest = new Map();
  for (const f of files) if (!newest.has(f.id) || newest.get(f.id).t < f.t) newest.set(f.id, f);
  const old = [...files].sort((a, b) => a.t - b.t);
  const drop = [];
  for (const last of [false, true]) {
    for (const f of old) {
      if (total <= cap) return drop;
      if ((newest.get(f.id) === f) !== last) continue;
      drop.push(f);
      total -= f.size;
    }
  }
  return drop;
}

// ---------- comparing ----------

// `h` is a measured height, `auto` a layout hint: neither is something you changed.
const contentOf = ({ h, auto, ...it }) => it;
const isBlankLine = (it) => it.type === 'text' && !String(it.text || '').trim();

/** Same hash = same content. View position, mode and save time don't count. */
function contentHash(board) {
  const s = JSON.stringify({ title: board.title || '', items: (board.items || []).filter(Boolean).map(contentOf), extra: board.extra || null });
  return crypto.createHash('sha256').update(s).digest('hex');
}

const isBlank = (board) => !(board.items || []).some((it) => it && !isBlankLine(it));

const bodyOf = ({ h, auto, x, y, w, z, ...it }) => JSON.stringify(it);
const placeOf = (it) => [it.x, it.y, it.w, it.z].join();

/** What changed from a to b, in items: { added, removed, edited, moved, title, look }. */
function diff(a, b) {
  const list = (x) => (x.items || []).filter((it) => it && it.id && !isBlankLine(it));
  const before = new Map(list(a).map((it) => [it.id, it]));
  const after = list(b);
  const out = { added: 0, removed: 0, edited: 0, moved: 0, title: (a.title || '') !== (b.title || ''), look: JSON.stringify(a.extra || null) !== JSON.stringify(b.extra || null) };
  const kept = new Set();
  for (const it of after) {
    const old = before.get(it.id);
    if (!old) { out.added++; continue; }
    kept.add(it.id);
    if (bodyOf(old) !== bodyOf(it)) out.edited++;
    else if (placeOf(old) !== placeOf(it)) out.moved++;
  }
  out.removed = before.size - kept.size;
  if (!out.moved) {
    const order = (l) => l.filter((it) => kept.has(it.id)).map((it) => it.id).join();
    if (order(list(a)) !== order(after)) out.moved = 1;
  }
  return out;
}

/** A copy whose items and rows have new ids, with references to them kept. */
function freshIds(content) {
  const ids = new Map();
  const add = (id) => { if (typeof id === 'string' && id && !ids.has(id)) ids.set(id, crypto.randomUUID()); };
  for (const it of content.items) {
    if (!it) continue;
    add(it.id);
    if (Array.isArray(it.rows)) it.rows.forEach((r) => r && add(r.id));
  }
  const walk = (v) => {
    if (typeof v === 'string') return ids.get(v) || v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [ids.get(k) || k, walk(x)]));
    return v;
  };
  return walk(content);
}

module.exports = {
  HOUR, DAY, EVERY_MS, CAP_BYTES, fileName, parseName, encodeVersion, decodeHead, decodeVersion, thin, overCap, contentHash, isBlank, diff, freshIds,
};
