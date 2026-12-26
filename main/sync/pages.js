'use strict';

// Keeps the page behind a board's web link as new as the board. The owner's PC
// draws it and sends it, a little after the last change, so changes of other
// people reach the page too as long as one of the owner's PCs is on.
// No Electron here.

const QUIET = 12_000; // after the last change
const AGAIN = 5 * 60_000; // after something went wrong
const MAX_PAGE = 6 * 1024 * 1024; // what the server takes

/**
 * deps:
 *   old()                 boards whose page is older than the board: [{ id, token, rev }]
 *   first(id)             true when the link shows nothing yet, so someone may be waiting for it
 *   ready(id, rev)        true when the board here has that revision
 *   board(id)             the board as an export shows it, or null
 *   draw(board)           resolves with the page as HTML
 *   send(id, { token, rev, html })
 *   changed()             trouble() has news
 */
function createPages(deps) {
  const seen = new Map(); // id -> { rev, at }
  const rest = new Map(); // id -> { code, until }
  let timer = null;
  let running = null;

  async function one({ id, token, rev }) {
    if (!(await deps.ready(id, rev))) return false;
    const board = await deps.board(id);
    if (!board) return false;
    const html = await deps.draw(board);
    if (html.length > MAX_PAGE) throw Object.assign(new Error('The page is too big'), { code: 'page-too-big' });
    await deps.send(id, { token, rev, html });
    return true;
  }

  async function work() {
    const list = deps.old();
    const now = Date.now();
    const ids = new Set(list.map((p) => p.id));
    for (const m of [seen, rest]) for (const id of [...m.keys()]) if (!ids.has(id)) m.delete(id);
    let next = Infinity;
    for (const p of list) {
      const s = seen.get(p.id);
      if (!s || s.rev !== p.rev) seen.set(p.id, { rev: p.rev, at: now });
      const due = Math.max(deps.first(p.id) ? 0 : seen.get(p.id).at + QUIET, (rest.get(p.id) || {}).until || 0);
      if (due > now) { next = Math.min(next, due); continue; }
      try {
        if (await one(p)) { rest.delete(p.id); seen.delete(p.id); } else next = Math.min(next, Date.now() + 3000);
      } catch (err) {
        if (!['offline', 'signed-out'].includes(err.code)) console.error('Web page', p.id, err.message);
        rest.set(p.id, { code: err.code || 'failed', until: Date.now() + AGAIN });
        next = Math.min(next, Date.now() + AGAIN);
      }
    }
    deps.changed();
    if (next < Infinity) wait(next - Date.now());
  }

  function wait(ms) { clearTimeout(timer); timer = setTimeout(() => { timer = null; check(); }, Math.max(50, ms)); }
  function check() {
    if (running) { running.again = true; return running.done; }
    const me = { again: false };
    running = me;
    me.done = work().catch((err) => console.error('Web pages', err)).finally(() => { running = null; if (me.again) check(); });
    return me.done;
  }

  return {
    check,
    /** What stands in the way: { [id]: code }. */
    trouble: () => Object.fromEntries([...rest].map(([id, r]) => [id, r.code])),
    retry() { rest.clear(); },
    stop() { clearTimeout(timer); seen.clear(); rest.clear(); },
  };
}

module.exports = { createPages };
