// The rules of sync, with no page code and no imports: the main process loads
// this too (main/features/sync.js), and tools/test-sync.mjs tests it.
//
// A state is what this PC and the server last had in common:
//   { board: { title, createdAt, mode, extra }, items: { [id]: { order, data } } }
// diff(state, board) gives what changed here since then, as the changes the
// server takes. rebase(state, board, next) puts those same changes on top of a
// newer state, so work from two PCs ends up together.

const NAME = /^(?!__proto__$|constructor$|prototype$)[\w-]{1,64}$/;
const ID = NAME;
const TYPE = /^[a-z][a-z0-9-]{0,31}$/;
const has = (o, k) => Object.hasOwn(o, k);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Measured on each PC with its own fonts, so it never counts as a change. */
const LOCAL = new Set(['h']);
const synced = (k) => NAME.test(k) && !LOCAL.has(k);
const TITLE_MAX = 1000;

export const emptyState = () => ({ board: { title: '', createdAt: 0, mode: 'tidy', extra: {} }, items: {} });
export const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** Equal as JSON, whatever the order of the keys. */
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v ?? null, b[i] ?? null));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a).filter((k) => a[k] !== undefined);
  return keys.length === Object.keys(b).filter((k) => b[k] !== undefined).length && keys.every((k) => has(b, k) && same(a[k], b[k]));
}

/** A list whose entries have ids of their own, such as rows. Those merge one by one. */
function isRows(v) {
  if (!Array.isArray(v)) return false;
  const seen = new Set();
  return v.every((r) => isObj(r) && typeof r.id === 'string' && ID.test(r.id) && !seen.has(r.id) && seen.add(r.id));
}

// ---------- order keys ----------
//
// An item's place is a text that sorts between its neighbours, so moving one
// item changes only that item. Digits sort as they do in ASCII; a key never
// ends in "0", so there is always room before it.

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const WIDE = 6;
/** The first digits of a key as a number, moved by one, as a key again. Null when there is no room. */
function step(key, by) {
  let n = 0;
  for (let i = 0; i < WIDE; i++) n = n * 62 + (i < key.length ? DIGITS.indexOf(key[i]) : 0);
  n += by;
  if (n % 62 === 0) n += by;
  if (n <= 0 || n >= 62 ** WIDE) return null;
  let out = '';
  for (let i = 0; i < WIDE; i++) { out = DIGITS[n % 62] + out; n = Math.floor(n / 62); }
  return out;
}

/** A key after a and before b. '' for a is the start, null for b the end. */
export function between(a, b) {
  // At either end keys count up or down, so writing line after line doesn't make them longer.
  if (b === null) { const k = a ? step(a, 1) : 'V00001'; if (k) return k; }
  else if (!a) { const k = step(b, -1); if (k) return k; }
  let out = '';
  for (let i = 0; ; i++) {
    const x = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const y = b !== null && i < b.length ? DIGITS.indexOf(b[i]) : b === null ? 62 : 0;
    if (x === y) { out += DIGITS[x]; continue; }
    if (y - x > 1) return out + DIGITS[(x + y) >> 1];
    out += DIGITS[x]; // neighbours: anything after a's rest will do
    b = null;
  }
}

/** n keys in order between a and b, kept short by filling from the middle. */
export function keysBetween(a, b, n) {
  if (n <= 0) return [];
  if (b === null) { const out = []; for (let i = 0; i < n; i++) out.push(a = between(a, null)); return out; }
  const mid = between(a, b);
  const left = (n - 1) >> 1;
  return [...keysBetween(a, mid, left), mid, ...keysBetween(mid, b, n - 1 - left)];
}

const byPlace = (a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const inPlace = (items) => Object.entries(items).map(([id, it]) => ({ id, ...it })).sort(byPlace);

/** Indexes of the longest run that is already in order: everything else was moved. */
function longestRun(list) {
  const tails = [];
  const prev = [];
  list.forEach((x, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (byPlace(list[tails[m]], x) < 0) lo = m + 1; else hi = m; }
    prev[i] = lo ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const keep = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

/** Order keys that have to change so the items sort as they are listed. */
function placeAll(ids, base, moves) {
  const out = placeNew(ids, base, moves);
  // After very many inserts at one spot the keys get long. Then every item gets a new, short one.
  if (![...out.values()].some((k) => k.length > 100)) return out;
  return new Map(keysBetween('', null, ids.length).map((k, i) => [ids[i], k]));
}

function placeNew(ids, base, moves) {
  const known = ids.filter((id) => base[id]).map((id) => ({ id, order: base[id].order }));
  const run = longestRun(known);
  const fixed = new Map(known.filter((_, i) => run.has(i)).map((x) => [x.id, x.order]));
  const skip = new Set(moves ? [] : known.filter((x) => !fixed.has(x.id)).map((x) => x.id));
  const out = new Map();
  const seq = ids.filter((id) => !skip.has(id));
  let left = '';
  for (let i = 0; i < seq.length;) {
    if (fixed.has(seq[i])) { left = fixed.get(seq[i]); i++; continue; }
    let j = i;
    while (j < seq.length && !fixed.has(seq[j])) j++;
    // Two PCs can give two items the same key. Nothing fits between those, so the later ones get new keys too.
    while (j < seq.length && !(fixed.has(seq[j]) && fixed.get(seq[j]) > left)) j++;
    const keys = keysBetween(left, j < seq.length ? fixed.get(seq[j]) : null, j - i);
    for (let k = i; k < j; k++) out.set(seq[k], keys[k - i]);
    left = keys[keys.length - 1];
    i = j;
  }
  return out;
}

// ---------- what changed here ----------

/** A board's syncable parts, with everything the server wouldn't take left out. */
function read(board) {
  const b = clone({ title: board.title, createdAt: board.createdAt, mode: board.mode, extra: board.extra, items: board.items });
  const items = new Map();
  const odd = []; // items that can't be synced stay on this PC
  for (const it of Array.isArray(b.items) ? b.items : []) {
    if (isObj(it) && ID.test(it.id) && TYPE.test(it.type) && !items.has(it.id)) items.set(it.id, it); else if (it) odd.push(it);
  }
  const extra = {};
  for (const [k, v] of Object.entries(isObj(b.extra) ? b.extra : {})) if (NAME.test(k)) extra[k] = v;
  return {
    title: String(b.title ?? '').slice(0, TITLE_MAX), createdAt: Number.isFinite(b.createdAt) ? b.createdAt : 0,
    mode: /^[a-z]{1,20}$/.test(b.mode) ? b.mode : 'tidy', extra, items, odd,
  };
}

/** An empty page gets a line to type on, on each PC its own. As long as that's all there is, it isn't content. */
const isBlank = (state, b) => [...b.items].every(([id, it]) => it.type === 'text' && !String(it.text || '').trim() && !state.items[id]);

/** Space places cards marked "auto" by their measured size, so on each PC a little differently. */
const skipped = (k, a, b) => (k === 'x' || k === 'y') && a.auto && b.auto;

function diffFields(a, b, ok) {
  const set = {};
  const unset = [];
  const lists = {};
  for (const [k, v] of Object.entries(b)) {
    if (!ok(k) || (has(a, k) && same(a[k], v))) continue;
    if (has(a, k) && isRows(a[k]) && isRows(v)) lists[k] = diffRows(a[k], v); else set[k] = v;
  }
  for (const k of Object.keys(a)) if (ok(k) && !has(b, k)) unset.push(k);
  return { ...(Object.keys(set).length && { set }), ...(unset.length && { unset }), ...(Object.keys(lists).length && { lists }) };
}

function diffRows(a, b) {
  const was = new Map(a.map((r) => [r.id, r]));
  const now = new Set(b.map((r) => r.id));
  const put = b.filter((r) => !was.has(r.id) || !same(was.get(r.id), r));
  const del = a.filter((r) => !now.has(r.id)).map((r) => r.id);
  const after = mergeRows(a, { put, del });
  const order = b.map((r) => r.id);
  return { ...(put.length && { put }), ...(del.length && { del }), ...(after.some((r, i) => r.id !== order[i]) && { order }) };
}

/**
 * What changed on this PC: { board?, items } as the server takes them, or null.
 * create: the server doesn't have the board. moves: false leaves the order alone.
 */
export function diff(state, board, { create = false, moves = true } = {}) {
  const b = read(board);
  if (isBlank(state, b)) b.items.clear();
  const set = {};
  if (create || b.title !== state.board.title) set.title = b.title;
  if (create || (b.createdAt && b.createdAt !== state.board.createdAt)) set.createdAt = b.createdAt;
  // Each PC shows a board in the view it was left in there, so only a new board says which one it is.
  if (create) set.mode = b.mode;
  const extra = diffFields(state.board.extra, b.extra, () => true);
  if (extra.lists) { extra.set = { ...extra.set, ...Object.fromEntries(Object.keys(extra.lists).map((k) => [k, b.extra[k]])) }; delete extra.lists; }

  const items = [];
  const places = placeAll([...b.items.keys()], state.items, moves);
  for (const [id, it] of b.items) {
    const was = state.items[id];
    if (!was) {
      items.push({ op: 'put', id, order: places.get(id), data: Object.fromEntries(Object.entries(it).filter(([k]) => NAME.test(k))) });
      continue;
    }
    const f = diffFields(was.data, it, (k) => synced(k) && k !== 'id' && k !== 'type' && !skipped(k, was.data, it));
    if (it.type !== was.data.type) { // it became something else, so it goes whole
      items.push({ op: 'put', id, order: places.get(id) ?? was.order, data: Object.fromEntries(Object.entries(it).filter(([k]) => NAME.test(k))) });
      continue;
    }
    const order = places.get(id);
    if (f.set || f.unset || f.lists || order) items.push({ op: 'patch', id, ...(order && { order }), ...f });
  }
  for (const id of Object.keys(state.items)) if (!b.items.has(id)) items.push({ op: 'del', id });

  const own = { ...(Object.keys(set).length && { set }), ...((extra.set || extra.unset) && { extra }) };
  if (!items.length && !Object.keys(own).length) return null;
  return { ...(Object.keys(own).length && { board: own }), items };
}

// ---------- applying changes ----------

/** The rows in this order; rows it doesn't know stay behind the row they followed. Same as on the server. */
function inOrder(rows, order) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const known = new Set(order.filter((id) => byId.has(id)));
  const after = new Map();
  let prev = null;
  for (const r of rows) {
    if (known.has(r.id)) { prev = r.id; continue; }
    if (after.has(prev)) after.get(prev).push(r); else after.set(prev, [r]);
  }
  const out = [...(after.get(null) || [])];
  for (const id of known) out.push(byId.get(id), ...(after.get(id) || []));
  return out;
}

/** was: the rows both sides started from. A row changed since then isn't deleted. */
function mergeRows(rows, list, was = null) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const old = was && new Map(was.map((r) => [r.id, r]));
  for (const r of list.put || []) byId.set(r.id, r);
  for (const id of list.del || []) if (byId.has(id) && !(old && !same(old.get(id), byId.get(id)))) byId.delete(id);
  const next = [...byId.values()];
  return list.order ? inOrder(next, list.order) : next;
}

function applyFields(cur, f, was) {
  const out = { ...cur };
  for (const [k, v] of Object.entries(f.set || {})) out[k] = v;
  const rows = Object.entries(f.lists || {}).filter(([k]) => !(f.set && has(f.set, k)));
  for (const k of f.unset || []) if (has(out, k) && !(was && !same(was[k], out[k]))) delete out[k];
  for (const [k, l] of rows) if (isRows(out[k])) out[k] = mergeRows(out[k], l, was && isRows(was[k]) ? was[k] : null);
  return out;
}

/** A state with changes made to it. was: the state the changes were made on, when it isn't this one. */
export function apply(state, changes, was = null) {
  const out = { board: { ...state.board }, items: { ...state.items } };
  if (!changes) return out;
  if (changes.board) {
    Object.assign(out.board, changes.board.set);
    if (changes.board.extra) out.board.extra = applyFields(out.board.extra, changes.board.extra, was && was.board.extra);
  }
  for (const c of changes.items) {
    const cur = out.items[c.id];
    const old = was && was.items[c.id];
    if (c.op === 'del') { if (cur && !(old && !(same(old.data, cur.data) && old.order === cur.order))) delete out.items[c.id]; }
    else if (c.op === 'put') out.items[c.id] = { order: c.order, data: c.data };
    else if (cur) out.items[c.id] = { order: c.order || cur.order, data: applyFields(cur.data, c, old && old.data) };
  }
  return clone(out);
}

/**
 * Puts what changed here since `state` on top of `next`. Returns the content of
 * the board: { title, createdAt, extra, items }. For the same field, this PC's
 * change stays; the server keeps the other one as a conflict.
 */
export function rebase(state, board, next, { moves = true } = {}) {
  const b = read(board);
  const line = isBlank(state, b) ? [...b.items.values()] : [];
  if (line.length) b.items.clear();
  const mine = diff(state, board, { moves });
  if (mine) {
    // Something changed here and deleted there comes back whole.
    mine.items = mine.items.flatMap((c) => {
      if (c.op !== 'patch') return [c];
      const there = next.items[c.id];
      if (!there) return c.set || c.unset || c.lists ? [{ op: 'put', id: c.id, order: c.order || state.items[c.id].order, data: b.items.get(c.id) }] : [];
      // Rows changed here, but there it isn't a list of rows any more.
      const whole = Object.keys(c.lists || {}).filter((k) => !isRows(there.data[k]));
      return whole.length ? [{ ...c, set: { ...c.set, ...Object.fromEntries(whole.map((k) => [k, b.items.get(c.id)[k]])) } }] : [c];
    });
  }
  const out = apply(next, mine, state);
  const items = inPlace(out.items).map(({ id, data }) => {
    const here = b.items.get(id);
    if (!here) return data;
    const it = { ...data };
    for (const k of Object.keys(data)) if (skipped(k, here, data)) it[k] = here[k];
    for (const [k, v] of Object.entries(here)) if (!synced(k)) it[k] = v;
    return it;
  });
  const extra = { ...out.board.extra };
  for (const [k, v] of Object.entries(isObj(board.extra) ? board.extra : {})) if (!NAME.test(k)) extra[k] = clone(v);
  const title = out.board.title === b.title ? String(board.title ?? '') : out.board.title;
  return { title, createdAt: out.board.createdAt || board.createdAt, extra: Object.keys(extra).length ? extra : null, items: [...(items.length ? items : line), ...b.odd] };
}

/**
 * A starting state for a board that exists here and on the server, with nothing
 * known about when they last were the same. Whatever is only on one side stays.
 * Where both differ, mine says who wins. dead: ids known to be deleted.
 */
export function adopt(board, next, { mine = false, dead = {} } = {}) {
  const b = read(board);
  const st = emptyState();
  st.board = mine ? { ...next.board, extra: {} } : { title: b.title, createdAt: b.createdAt, mode: b.mode, extra: {} };
  for (const k of Object.keys(b.extra)) if (has(next.board.extra, k)) st.board.extra[k] = mine ? next.board.extra[k] : b.extra[k];
  for (const [id, it] of b.items) {
    const there = next.items[id];
    if (there) st.items[id] = { order: there.order, data: mine ? there.data : it };
    else if (has(dead, id)) st.items[id] = { order: 'V', data: it };
  }
  return clone(st);
}

/** What a board has now, as a state that `next` can replace without anything of the board counting as a change. */
function asIs(board, next) {
  const b = read(board);
  const st = adopt(board, next, { dead: Object.fromEntries([...b.items.keys()].map((id) => [id, 1])) });
  st.board.extra = b.extra;
  return st;
}

/**
 * Merges a board with a newer copy, the way main/sync/engine.js asks for it:
 * work = { mark, state, prev, dead, mine, force }. force: the board becomes the
 * newer copy, for someone who can only view it. Returns a function that does the
 * same to any content of that board, so undo steps can follow, or null when
 * the board already has it.
 */
export function merger(work, board) {
  const mark = board.sync || '';
  if (mark === work.mark) return null;
  if (work.force) return (content) => rebase(asIs(content, work.state), content, work.state, { moves: false });
  const known = !!work.prev && mark === work.prev.mark;
  const from = known ? work.prev.state : adopt(board, work.state, { mine: !!work.mine, dead: work.dead || {} });
  return (content) => rebase(from, content, work.state, { moves: known || !!work.mine });
}

/** Changes in parts the server takes at once. big: ids of items over the size limit, which are left out. */
export function parts(changes, { count = 400, bytes = 6e6, itemBytes = 8e6 } = {}) {
  const out = [];
  const big = [];
  let cur = [];
  let size = 0;
  for (const c of changes.items) {
    const n = new TextEncoder().encode(JSON.stringify(c)).length; // a push may be 16 MB
    if (n > itemBytes) { big.push(c.id); continue; }
    if (cur.length && (cur.length >= count || size + n > bytes)) { out.push(cur); cur = []; size = 0; }
    cur.push(c);
    size += n;
  }
  if (cur.length || changes.board) out.push(cur);
  return { big, list: out.map((items, i) => ({ ...(i === 0 && changes.board && { board: changes.board }), items })) };
}

/** A page of changes from the server, put into a state. dead collects deleted ids. */
export function takePage(state, page, dead = {}) {
  const out = { board: state.board, items: { ...state.items } };
  if (page.board) { const { title, createdAt = 0, mode, extra } = page.board; out.board = { title, createdAt, mode, extra }; }
  for (const it of page.items) {
    if (it.deleted) { delete out.items[it.id]; dead[it.id] = 1; } else { out.items[it.id] = { order: it.order, data: it.data }; delete dead[it.id]; }
  }
  return out;
}

/** A whole board from a state, for a PC that doesn't have it yet. */
export function toBoard(id, state) {
  const { title, createdAt, mode, extra } = state.board;
  const b = { id, title, mode, createdAt: createdAt || Date.now(), updatedAt: Date.now(), items: inPlace(state.items).map((x) => x.data) };
  if (Object.keys(extra).length) b.extra = extra;
  return clone(b);
}
