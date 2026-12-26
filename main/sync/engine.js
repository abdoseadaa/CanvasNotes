'use strict';

// Keeps boards the same on this PC and on the server. No Electron here: the
// files, the page and the network come in through `deps`, so the tests can run
// two of these against a real server.
//
// For each board there is a copy of what this PC and the server last had in
// common (`state`). What differs from it here goes up; what the server has on
// top of it comes down and is merged into the board by the page (sync-core.js).
//
// A board file carries `sync`, the mark of the copy it was last merged with.
// - Same mark as the copy: what differs was changed here.
// - The mark before it: the merge didn't reach the file yet, or an older copy
//   of the board was saved over it. It's merged again from the older state.
// - Any other mark: the file came from somewhere else, such as OneDrive or a
//   backup. Then nothing is known, so nothing on either side is deleted.
// Without this a stale copy would look as if someone had undone the other
// PC's work, and that would spread.
//
// Boards of others (`role` in the server's list) sync the same way, except that
// they are never made, restored or deleted there. Deleting one here is leaving
// it. Someone who can only view a board gets what the server has, and sends
// nothing. When a board isn't in the list any more, its owner took it back: it
// goes to the trash here.
//
// Boards with a password never go up, and what the server had of them is
// deleted there. AI keys and request tokens aren't in boards at all.

const crypto = require('crypto');

const newMark = () => crypto.randomBytes(6).toString('hex');
const ROUNDS = 6;

/** code: what the server said, or 'offline'. */
class SyncError extends Error {
  constructor(code, message, more = {}) { super(message || code); this.code = code; Object.assign(this, more); }
}

/**
 * deps:
 *   core                          src/js/sync-core.js
 *   library                       the id of the library as a board (src/js/sync-library.js), or ''
 *   api(method, path, body)       answers with JSON or throws SyncError
 *   files.list() / files.trash()  ids of boards here and in the trash
 *   files.load(id)                a board or null; board.locked for one with a password
 *   files.keep(id)                keeps a version of a board as it is now
 *   page.apply(work)              merges into a board; resolves 'ok', or anything else to try later
 *   page.create(board, shared), page.trash(id, why), page.restore(id)  resolve true when done; why: '' or 'ended'
 *   shadows.get(id) / set(id, v) / remove(id)
 *   recs, saveRecs()              { [id]: { trashed, gone, wasLocked, stopped, problem, shared } }; shared: this person's role on someone else's board
 */
function createEngine(deps) {
  const { core, api, files, page, shadows, recs } = deps;
  const later = new Set(); // boards the page couldn't take yet
  let relist = false; // the server's list of boards has news about one of them
  let server = new Map(); // id -> the board as the server lists it
  let listed = false;
  const news = new Map(); // id -> the newest revision heard of; an answer still on its way may be older

  const rec = (id) => (recs[id] = recs[id] || {});
  const setRec = async (id, more) => {
    const r = rec(id);
    if (Object.entries(more).every(([k, v]) => r[k] === v)) return;
    Object.assign(r, more);
    for (const [k, v] of Object.entries(r)) if (v == null || v === false) delete r[k];
    if (!Object.keys(r).length) delete recs[id];
    await deps.saveRecs();
  };
  /** This person's role on someone else's board, or null for their own. */
  const roleOf = (sv) => (sv && sv.role && sv.role !== 'owner' ? sv.role : null);
  const path = (id, end = '') => `/v1/boards/${encodeURIComponent(id)}${end}`;
  const fresh = (mark) => ({ v: 1, mark, cursor: '', rev: 0, state: core.emptyState(), prev: null, outbox: null, dead: {}, behind: false });

  // ---------- one board ----------

  async function pull(id, sh) {
    let { state, cursor } = sh;
    let rev = sh.rev;
    const dead = { ...sh.dead };
    for (;;) {
      const p = await api('GET', path(id, `/changes?cursor=${encodeURIComponent(cursor)}`));
      if (p.full) state = core.emptyState();
      state = core.takePage(state, p, dead);
      cursor = p.cursor;
      rev = Math.max(rev, p.rev);
      if (!p.more && cursor === String(p.rev)) break;
    }
    const names = Object.keys(dead);
    for (const k of names.slice(0, Math.max(0, names.length - 5000))) delete dead[k];
    const next = { ...sh, cursor, rev, dead, behind: false };
    if (!core.same(state, sh.state)) Object.assign(next, { state, prev: { mark: sh.mark, state: sh.state }, mark: newMark() });
    await shadows.set(id, next); // before the board: see the marks above
    return next;
  }

  /** Has the page merge the board with the copy. True when the file then carries its mark. */
  async function merge(id, sh, board, more = {}) {
    if (!(sh.prev && (board.sync || '') === sh.prev.mark)) await files.keep(id);
    const r = await page.apply({ id, mark: sh.mark, state: sh.state, prev: sh.prev, dead: sh.dead, ...more });
    if (r !== 'ok') { later.add(id); return null; }
    later.delete(id);
    const now = await files.load(id);
    if (!now || now.locked) return null;
    if ((now.sync || '') !== sh.mark) { later.add(id); return null; }
    return now;
  }

  async function send(id, sh) {
    const { create, ...body } = sh.outbox;
    const a = await api('POST', path(id, '/push'), { ...body, ...(create && { create }) });
    let state = core.apply(sh.state, body);
    // Whatever the server wants again must look new here, so the next round sends it whole.
    for (const r of a.results) {
      if (r.status !== 'resend' || !state.items[r.id]) continue;
      if (r.lists) for (const k of r.lists) delete state.items[r.id].data[k]; else delete state.items[r.id];
    }
    state = core.clone(state);
    const next = { ...sh, state, outbox: null, rev: Math.max(sh.rev, a.rev), ...(a.clean ? { cursor: String(a.rev) } : { behind: true }) };
    await shadows.set(id, next);
    return next;
  }

  /** A board this person can only view: it becomes what the server has. */
  async function follow(id, board, sv) {
    let sh = await shadows.get(id);
    if (sh && sh.outbox) sh = { ...sh, outbox: null, behind: true, cursor: '' }; // from when they could still change it
    if (!sh || sh.behind || sv.rev > sh.rev) {
      const heard = news.get(id);
      sh = await pull(id, sh || fresh(board.sync || ''));
      if (news.get(id) === heard) sv.rev = sh.rev;
    }
    const mark = board.sync || '';
    if (mark === sh.mark && !core.diff(sh.state, board)) return;
    const from = sh.prev && mark === sh.prev.mark ? sh.prev.state : sh.state;
    if (core.diff(from, board)) await files.keep(id); // something was written here that can't be sent
    sh = { ...sh, prev: null, ...(mark === sh.mark && { mark: newMark() }) };
    await shadows.set(id, sh);
    if (await page.apply({ id, mark: sh.mark, state: sh.state, prev: null, dead: {}, force: true }) !== 'ok') later.add(id);
  }

  async function syncBoard(id) {
    let board = await files.load(id);
    if (!board) return;
    let sv = server.get(id) || null;
    if (rec(id).shared || roleOf(sv)) {
      if (!roleOf(sv)) { relist = true; return; }
      if (board.locked) return;
      if (roleOf(sv) === 'view') { await follow(id, board, sv); return; }
    }

    if (board.welcome && !sv && board.updatedAt === board.createdAt) return; // nobody touched it: every PC has its own

    if (board.locked) {
      await shadows.remove(id);
      if (sv && !sv.lockedAt) { await api('POST', path(id, '/lock')); sv.lockedAt = true; }
      await setRec(id, { wasLocked: true, stopped: null, problem: null, trashed: null });
      return;
    }
    if (sv && sv.lockedAt) {
      // Locked on another PC. This copy stays here as it is, and isn't sent. Only where the password
      // was taken off again does it go back up.
      if (!rec(id).wasLocked) { await shadows.remove(id); await setRec(id, { stopped: true }); return; }
      await shadows.remove(id);
      sv = null;
    }
    if (rec(id).stopped) await setRec(id, { stopped: null });

    let sh = await shadows.get(id);
    if (sh && !sv && !sh.outbox) sh = null; // the server lost it, or cleaned it up: send it again
    let first = !sh;
    if (!sh) sh = fresh(board.sync || '');
    const known = !!sv;
    const there = () => { const x = server.get(id); return x && !x.lockedAt ? x : null; };

    for (let round = 0; round < ROUNDS; round++) {
      if (!first && (board.sync || '') !== sh.mark) {
        board = await merge(id, sh, board);
        if (!board) return;
      }
      if (sh.outbox) {
        try { sh = await send(id, sh); } catch (err) {
          if (!err.refused) throw err; // no answer, or not now: the same push goes again later
          const again = ['too-old', 'ahead'].includes(err.code);
          sh = { ...sh, outbox: null, ...(again && { cursor: '', behind: true }) };
          await shadows.set(id, sh);
          if (err.code === 'no-board') { server.delete(id); if (!rec(id).shared) await shadows.remove(id); relist = true; return; }
          if (!again) throw err;
          continue;
        }
      }
      // With changes of our own, those go first: the server then sees what both sides changed and keeps what loses.
      if (sh.behind || (known && first) || (there() && there().rev > sh.rev && !core.diff(sh.state, board))) {
        const before = sh.mark;
        const heard = news.get(id);
        sh = await pull(id, sh);
        if (there() && news.get(id) === heard) there().rev = sh.rev;
        if (first) {
          // Both sides have the board, but this PC never synced it: the newer one wins where they differ.
          sh = { ...sh, prev: null };
          await shadows.set(id, sh);
          const same = !core.diff(sh.state, board);
          if (!same || sh.mark !== before) {
            board = await merge(id, sh, board, { mine: (board.updatedAt || 0) > Date.parse(sv.updatedAt) });
            if (!board) return;
          }
          first = false;
        }
        if (sh.mark !== before) continue;
      }
      board = await files.load(id);
      if (!board || board.locked) return;
      if ((board.sync || '') !== sh.mark && !first) continue;

      const create = !there();
      if (create && rec(id).shared) { relist = true; return; }
      const mine = core.diff(sh.state, board, { create: create && !sh.rev });
      const { list, big } = mine ? core.parts(mine) : { list: [], big: [] };
      await setRec(id, { problem: big.length ? 'item-too-big' : null });
      if (!list.length && !(create && !sh.rev)) return;
      for (const part of list.length ? list : [{ items: [] }]) {
        sh = { ...sh, outbox: { opId: crypto.randomUUID(), baseRev: Number(sh.cursor || 0), ...(create && { create: true }), ...part } };
        await shadows.set(id, sh); // first, so an answer that never came is asked for again, not sent as new
        try { sh = await send(id, sh); } catch (err) {
          if (err.refused) await shadows.set(id, { ...sh, outbox: null, ...(['too-old', 'ahead'].includes(err.code) && { cursor: '', behind: true }) });
          if (['too-old', 'ahead'].includes(err.code)) { later.add(id); return; }
          throw err;
        }
        server.set(id, { ...(server.get(id) || {}), id, rev: Math.max(sh.rev, news.get(id) || 0), lockedAt: null, deletedAt: null, updatedAt: new Date().toISOString() });
        await setRec(id, { wasLocked: null });
        if (sh.behind) break;
      }
      first = false;
    }
    later.add(id); // it keeps changing: go on in a moment
  }

  /** Errors that are about one board don't stop the others. */
  async function board(id) {
    if (rec(id).trashed || rec(id).gone) return;
    try { await syncBoard(id); } catch (err) {
      if (!(err instanceof SyncError)) {
        if (!(err instanceof TypeError || err instanceof RangeError)) throw err;
        console.error('Sync', id, err); // something on this board that nothing here can read
        await setRec(id, { problem: 'bad-input' });
        return;
      }
      if (['board-deleted', 'board-locked', 'view-only', 'not-owner'].includes(err.code) || (err.code === 'no-board' && rec(id).shared)) { relist = true; return; }
      if (!['item-too-big', 'too-big', 'account-full', 'board-full', 'too-many-boards', 'bad-input', 'no-board'].includes(err.code)) throw err;
      await setRec(id, { problem: err.code });
    }
  }

  // ---------- all boards ----------

  /** Someone else's board that this person doesn't have any more. */
  async function forget(id) {
    await shadows.remove(id);
    await setRec(id, { shared: null, trashed: null, gone: null, problem: null, stopped: null, wasLocked: null });
  }

  async function drop(id) {
    const sv = server.get(id);
    if (roleOf(sv)) { // leaving someone else's board
      try { await api('DELETE', path(id, '/people/me')); } catch (err) { if (err.code !== 'no-board') throw err; }
      server.delete(id);
      await forget(id);
      return;
    }
    if (sv && !sv.deletedAt) { await api('DELETE', path(id)); sv.deletedAt = true; }
    if (rec(id).gone) await shadows.remove(id);
    await setRec(id, { trashed: true, gone: null, problem: null });
  }

  async function all() {
    const { library = '' } = deps;
    const list = (q) => api('GET', `/v1/boards?${q}${library ? '&library=1' : ''}`);
    // A server from before sharing doesn't know `shared`. One's own boards sync with it all the same.
    const { boards } = await list('shared=1').catch((err) => { if (err.code !== 'bad-input') throw err; return list(''); });
    server = new Map(boards.map((b) => [b.id, { ...b, rev: Math.max(b.rev, news.get(b.id) || 0) }]));
    listed = true;
    const here = new Set(await files.list());
    const trash = new Set(await files.trash());
    const ids = new Set([...here, ...server.keys(), ...Object.keys(recs)]);
    if (library) {
      // First, so new boards find their folder.
      const sv = server.get(library);
      if (sv && sv.deletedAt) Object.assign(sv, await api('POST', path(library, '/restore')), { deletedAt: null });
      await board(library);
    }
    for (const id of ids) if (id === library || (server.get(id) || {}).mode === 'library' || id.startsWith('library-')) ids.delete(id); // also one that only looks like it

    for (const id of ids) {
      const sv = server.get(id);
      const role = roleOf(sv);
      if (role) await setRec(id, { shared: role, stopped: null, wasLocked: null });
      else if (sv && rec(id).shared) await setRec(id, { shared: null });
      const r = recs[id] || {};
      if (!sv && r.shared) {
        if (here.has(id) && !(await page.trash(id, 'ended'))) { relist = true; continue; }
        await forget(id);
        continue;
      }
      if (role && sv.deletedAt) {
        // Its owner put it in the trash. If they take it out again, it comes back here too.
        if (here.has(id) && !(await page.trash(id, ''))) { relist = true; continue; }
        await setRec(id, { trashed: true, gone: null });
        continue;
      }
      if (!sv) {
        if (here.has(id)) { if (r.trashed || r.gone) await setRec(id, { trashed: null, gone: null }); await board(id); } else if (r.trashed || r.gone) { await shadows.remove(id); await setRec(id, { trashed: null, gone: null }); }
        continue;
      }
      if (here.has(id)) {
        if (sv.deletedAt && !r.trashed && (await shadows.get(id))) {
          // Deleted on another PC. It goes to the trash here, with anything not sent yet.
          if (await page.trash(id, '')) await setRec(id, { trashed: true }); else relist = true;
          continue;
        }
        if (sv.deletedAt) { // taken out of the trash here, or still here when this PC joined
          Object.assign(sv, await api('POST', path(id, '/restore')), { deletedAt: null });
        }
        if (r.trashed || r.gone) await setRec(id, { trashed: null, gone: null });
        await board(id);
        continue;
      }
      if (sv.deletedAt) { if (!r.trashed) await setRec(id, { trashed: true, gone: null }); continue; }
      if (sv.lockedAt) continue;
      if (r.gone || (trash.has(id) && !r.trashed && (await shadows.get(id)))) { await drop(id); continue; } // deleted here
      if (trash.has(id) && (!role || r.trashed)) { // restored on another PC
        if (await page.restore(id)) { await setRec(id, { trashed: null }); await board(id); }
        continue;
      }
      // New to this PC, or its file went missing.
      try {
        const sh = await pull(id, fresh(''));
        if (sh.mark === '') { sh.mark = newMark(); await shadows.set(id, sh); }
        if (await page.create({ ...core.toBoard(id, sh.state), sync: sh.mark }, role ? { role, owner: String(sv.owner || '') } : null)) await setRec(id, { trashed: null });
        else await shadows.remove(id);
      } catch (err) { if (!(err instanceof SyncError) || !['no-board', 'board-deleted', 'board-locked'].includes(err.code)) throw err; }
    }
  }

  return {
    all, board,
    /** The server said a board changed. False when only all() can handle that. */
    heard(id, rev, deleted) {
      const sv = server.get(id);
      const r = recs[id] || {};
      news.set(id, Math.max(rev, news.get(id) || 0));
      if (!sv || deleted || sv.deletedAt || sv.lockedAt || r.trashed || r.gone || r.stopped) return false;
      sv.rev = Math.max(sv.rev, rev);
      return true;
    },
    /** Who has which board, for the page: null until the server's list came in. */
    shares() {
      if (!listed) return null;
      const out = {};
      for (const [id, sv] of server) {
        if (sv.deletedAt || sv.lockedAt) continue;
        if (roleOf(sv)) out[id] = { role: sv.role, owner: String(sv.owner || '') };
        else if (sv.people || sv.link) out[id] = { role: 'owner', people: sv.people || 0, ...(sv.link && { link: sv.link.token, shown: sv.link.rev > 0 }) };
      }
      return out;
    },
    /** Boards whose web page is older than the board: [{ id, token, rev }]. */
    oldPages() {
      return [...server.values()].filter((sv) => sv.link && !roleOf(sv) && !sv.deletedAt && !sv.lockedAt && sv.link.rev < sv.rev)
        .map((sv) => ({ id: sv.id, token: sv.link.token, rev: sv.rev }));
    },
    /** True when this PC has a board as it was at this revision on the server. */
    async upTo(id, rev) { const sh = await shadows.get(id); const b = sh && await files.load(id); return !!b && !b.locked && sh.rev >= rev && !sh.behind && (b.sync || '') === sh.mark; },
    pageSent(id, token, rev) { const sv = server.get(id); if (sv && sv.link && sv.link.token === token) sv.link.rev = rev; },
    /** A board was deleted for good here. */
    async removed(id) { if (rec(id).trashed) await shadows.remove(id); else if (server.has(id) || (await shadows.get(id))) await setRec(id, { gone: true }); },
    /** True once when all() has to run again. */
    stale() { const r = relist; relist = false; return r; },
    /** Boards that couldn't be finished, to try again. */
    waiting() { const ids = [...later]; later.clear(); return ids; },
  };
}

module.exports = { createEngine, SyncError };
