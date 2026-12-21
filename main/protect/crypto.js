'use strict';

// Encryption for boards with a password. No Electron and no file access here,
// so tools/test-protect.mjs can test it on its own.
//
// A locked board file:
//   { id, title, updatedAt, locked: { v, kdf, salt, media, iv, tag, data } }
// `data` is the whole board as JSON, AES-256-GCM with a scrypt key. `media`
// lists the media files the board uses (random names, no content), so the ones
// a locked board needs are never cleaned up while nobody can read it.

const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const ALGO = 'aes-256-gcm';
const KDF = Object.freeze({ name: 'scrypt', N: 2 ** 17, r: 8, p: 1 });
const HEAD_BYTES = 8192;

// Quotes inside JSON strings are escaped, so text in a note can't match this.
const LOCKED_RE = /"locked"\s*:\s*\{\s*"v"\s*:/;
const SALT_RE = /"salt"\s*:\s*"([A-Za-z0-9+/=]+)"/;

/** Limits what a damaged or crafted file can make us compute. */
function validKdf(k) {
  return !!k && k.name === 'scrypt' && Number.isInteger(k.N) && k.N >= 2 && k.N <= 2 ** 20 && (k.N & (k.N - 1)) === 0
    && Number.isInteger(k.r) && k.r >= 1 && k.r <= 16 && Number.isInteger(k.p) && k.p >= 1 && k.p <= 4;
}

/** Password -> 32-byte key. The same password typed on another keyboard gives the same key (NFKC). */
async function deriveKey(password, saltB64, kdf) {
  const salt = Buffer.from(String(saltB64 || ''), 'base64');
  if (!validKdf(kdf) || salt.length < 16) throw new Error('Damaged lock data');
  return scrypt(String(password).normalize('NFKC'), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * kdf.N * kdf.r * kdf.p + 32 * 1024 * 1024 });
}

/** A new key for a new password: { key, salt, kdf }. */
async function newKey(password, kdf = KDF) {
  const salt = crypto.randomBytes(16).toString('base64');
  return { key: await deriveKey(password, salt, kdf), salt, kdf: { ...kdf } };
}

/** Every call uses a fresh random IV. */
function encrypt(key, buf, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv(ALGO, key, iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([c.update(buf), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data };
}

/** Throws when the key is wrong or anything was changed. */
function decrypt(key, { iv, tag, data }, aad) {
  const t = Buffer.from(String(tag || ''), 'base64');
  const v = Buffer.from(String(iv || ''), 'base64');
  if (t.length !== 16 || v.length !== 12) throw new Error('Damaged lock data');
  const d = crypto.createDecipheriv(ALGO, key, v, { authTagLength: 16 });
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(t);
  return Buffer.concat([d.update(data), d.final()]);
}

const boardAad = (id) => `canvasnotes:board:1:${id}`;

/** Names the app gives media files. Nothing else is ever deleted from the media folder. */
const isMediaName = (n) => typeof n === 'string' && /^[\w-]{1,80}\.[a-z0-9]{1,8}$/i.test(n);

/** Every media file name a board refers to (any "file" field, anywhere). */
function mediaOf(board) {
  const out = new Set();
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 12) return;
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    for (const [k, x] of Object.entries(v)) {
      if (k === 'file' && typeof x === 'string' && x) {
        const name = x.split(/[\\/]/).pop();
        if (isMediaName(name)) out.add(name);
      } else walk(x, depth + 1);
    }
  };
  walk(board, 0);
  return [...out];
}

const isLocked = (raw) => !!raw && typeof raw === 'object' && !!raw.locked && typeof raw.locked === 'object';

/** A board object -> what goes on disk for a locked board. s: { key, salt, kdf } */
function sealBoard(board, s) {
  const { locked, ...plain } = board;
  const e = encrypt(s.key, Buffer.from(JSON.stringify(plain), 'utf8'), boardAad(plain.id));
  return {
    id: plain.id,
    title: String(plain.title || ''),
    updatedAt: plain.updatedAt || 0,
    locked: { v: 1, kdf: s.kdf, salt: s.salt, media: mediaOf(plain), iv: e.iv, tag: e.tag, data: e.data.toString('base64') },
  };
}

/** Parses JSON without letting an error message quote the notes. */
function parseBoard(buf) {
  let b = null;
  try { b = JSON.parse(buf.toString('utf8')); } catch { /* reported below, without the content */ }
  if (!b || typeof b !== 'object' || !Array.isArray(b.items)) throw new Error('Damaged board');
  return b;
}

/** The disk form -> the board. Throws when the key is wrong or the file was changed. */
function openBoard(raw, key) {
  if (!isLocked(raw) || raw.locked.v !== 1 || typeof raw.locked.data !== 'string') throw new Error('Damaged lock data');
  const l = raw.locked;
  return parseBoard(decrypt(key, { iv: l.iv, tag: l.tag, data: Buffer.from(l.data, 'base64') }, boardAad(raw.id)));
}

/** Reads the start of a board file's text: { locked, salt }. */
function peekText(text) {
  const m = LOCKED_RE.exec(text);
  if (!m) return { locked: false, salt: null };
  const s = SALT_RE.exec(text.slice(m.index));
  return { locked: true, salt: s ? s[1] : null };
}

/** Seconds to wait after the nth wrong password in a row. */
const retryDelay = (n) => (n < 1 ? 0 : Math.min(60, 2 ** (n - 1)));

module.exports = {
  KDF, HEAD_BYTES, validKdf, deriveKey, newKey, encrypt, decrypt, isMediaName, mediaOf, isLocked, sealBoard, openBoard, parseBoard, peekText, retryDelay,
};
