'use strict';

// The tokens and passwords of requests: { id: { v: encrypted, o: origin } }.
//
// A board only holds ids, and others may write on a shared board: they could
// point a request that uses your token at a server of their own. So a value is
// tied to the origin it was entered for ("https://api.example.com"), and is
// given out for no other one until the person says so.
//
// Values without an origin (from an older version, or typed before there was an
// address) get the one they are first used for. On a board others can write on,
// the person is asked about that too.
//
// No Electron code, so the tests load it: node tools/test-request.mjs

const crypto = require('crypto');

const MAX_SECRET = 20000;

/** 'https://api.example.com' for a web address, or ''. */
function originOf(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; }
}

/** store: { load() -> object | null, save(object), encrypt(text) -> base64, decrypt(base64) -> text } */
function createSecrets(store) {
  let saved = null;
  const load = () => { if (!saved) saved = Promise.resolve(store.load()).then((o) => Object.assign(Object.create(null), o)); return saved; };
  /** { v, o } of an id, or null. Older entries are only the encrypted text. */
  const entry = (all, id) => {
    const e = typeof id === 'string' ? all[id] : null;
    if (typeof e === 'string') return { v: e, o: '' };
    return e && typeof e.v === 'string' ? { v: e.v, o: typeof e.o === 'string' ? e.o : '' } : null;
  };

  async function keep(value, url) {
    const v = String(value ?? '').slice(0, MAX_SECRET);
    if (!v) return null;
    const all = await load();
    const id = crypto.randomUUID();
    all[id] = { v: await store.encrypt(v), o: originOf(url) };
    await store.save(all);
    return id;
  }

  /** Ties values to the origin of an address. Only after the person agreed to it. */
  async function bind(ids, url) {
    const to = originOf(url);
    const all = await load();
    let n = 0;
    for (const id of to ? ids : []) {
      const e = entry(all, id);
      if (e && e.o !== to) { all[id] = { v: e.v, o: to }; n++; }
    }
    if (n) await store.save(all);
  }

  /**
   * The values for a request to `url`: { values: { id: text } }, without the ids
   * that aren't on this PC. Or { code: 'secret-origin', ids, from: [origins], to }
   * when some (ids) belong to another origin ('' stands for one that has none yet).
   * shared: others can write on the board. use: the request is sent now.
   */
  async function open(ids, url, { shared = true, use = false } = {}) {
    const to = originOf(url);
    const all = await load();
    const found = [...new Set(ids)].map((id) => [id, entry(all, id)]).filter(([, e]) => e);
    const other = found.filter(([, e]) => (e.o ? e.o !== to : shared));
    if (other.length) return { code: 'secret-origin', ids: other.map(([id]) => id), from: [...new Set(other.map(([, e]) => e.o))], to };
    if (use) await bind(found.filter(([, e]) => !e.o).map(([id]) => id), url);
    const values = Object.create(null); // ids come from boards
    for (const [id, e] of found) { try { values[id] = await store.decrypt(e.v); } catch { /* from another Windows account */ } }
    return { values };
  }

  return { keep, bind, open };
}

module.exports = { createSecrets, originOf };
