'use strict';

// Which boards link to a board, and which mention its title without a link.
// Reads the search index (search.js), which follows every change to the board
// files. Locked boards are skipped.
//
// Channels:
//   x:backlinks:get ({ id, title }) -> { links, mentions }, each [{ id, title, items: [{ id, context }] }]
//   x:backlinks:changed ([ids])     sent when board files change

const { ipcMain } = require('electron');
const { shared: search } = require('./search');

const MAX_BOARDS = 40;
const MAX_ITEMS = 5;
const RICH = ['text', 'sticky', 'checklist']; // where a link can be put
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const WORD = /[\p{L}\p{N}]/u;

/** True if `n` contains `t` as whole words. */
function mentions(n, t) {
  for (let at = n.indexOf(t); at >= 0; at = n.indexOf(t, at + 1)) {
    const before = n[at - 1] || ' ';
    const after = n[at + t.length] || ' ';
    const free = (edge, next) => !WORD.test(edge) || !WORD.test(next) || NO_SPACES.test(edge);
    if (free(t[0], before) && free(t[t.length - 1], after)) return true;
  }
  return false;
}

async function get({ id, title } = {}) {
  await search.refresh();
  const recs = [...search.index.values()].filter((r) => !r.locked && r.id !== id).sort((a, b) => b.updatedAt - a.updatedAt);
  const links = [];
  const loose = [];
  const name = search.normQ(String(title || '').trim());
  const named = name.length >= 4 && name !== 'untitled';
  for (const r of recs) {
    const seen = new Map();
    for (const l of r.links) if (l.to === id && !seen.has(l.item)) seen.set(l.item, { id: l.item, context: l.context });
    if (seen.size) { links.push({ id: r.id, title: r.title, items: [...seen.values()].slice(0, MAX_ITEMS) }); continue; }
    if (!named) continue;
    const found = r.entries.filter((e) => RICH.includes(e.type) && mentions(e.n, name)).slice(0, MAX_ITEMS);
    if (found.length) loose.push({ id: r.id, title: r.title, items: found.map((e) => ({ id: e.id, context: search.snippet(e, [name]).text.trim() })) });
  }
  return { links: links.slice(0, MAX_BOARDS), mentions: loose.slice(0, MAX_BOARDS) };
}

exports.register = (ctx) => {
  ipcMain.handle('x:backlinks:get', async (_e, req) => (req && ctx.validId(req.id) ? get(req) : { links: [], mentions: [] }));

  const changed = new Set();
  let timer = null;
  search.onChange((id) => {
    changed.add(id);
    clearTimeout(timer);
    timer = setTimeout(() => { const ids = [...changed]; changed.clear(); ctx.send('x:backlinks:changed', ids); }, 500);
  });
};
