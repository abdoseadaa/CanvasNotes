// The library as a board, so folders, stickers, templates and settings sync by
// the same rules as notes (sync-core.js). No imports: the main process loads
// this too.
//
// Each folder, sticker, template and the place of each board in the sidebar is
// an item; settings are the board's extra fields. They are listed by id, never
// in the order they have here, because that order is each PC's own.

/** Settings that are the same on every PC. A new one stays on its PC until it's added here. */
export const SHARED = [
  'arrowStyle', 'background', 'backgroundImages', 'dailyFolder', 'dailyTemplate', 'drawStyle', 'dupDismissed',
  'inboxBoard', 'pageWidth', 'ruler', 'spaceMinimap', 'stickerLoops',
];

const ID = /^[\w-]{1,60}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v.filter((x) => isObj(x) && ID.test(x.id)) : []);
const THEMES = ['system', 'light', 'dark'];

/** Where a board is in the sidebar. */
const placeOf = (m) => ({ ...(m.folder && { folder: m.folder }), ...(Number.isFinite(m.order) && { order: m.order }), ...(m.pinned && { pinned: m.pinned }) });

export function libraryBoard(lib, id) {
  const items = [];
  const add = (type, key, x, data) => items.push({ id: `${key}-${x}`, type, ...data });
  for (const f of list(lib.folders)) add('folder', 'f', f.id, { name: String(f.name ?? ''), ...(f.parent && { parent: f.parent }), ...(Number.isFinite(f.order) && { order: f.order }) });
  const here = new Set();
  for (const m of list(lib.boards)) { here.add(m.id); add('place', 'b', m.id, placeOf(m)); }
  // Boards that aren't on this PC, or not yet. Leaving them out would delete their place on the others.
  for (const [k, p] of Object.entries(isObj(lib.elsewhere) ? lib.elsewhere : {})) if (ID.test(k) && !here.has(k) && isObj(p)) add('place', 'b', k, placeOf(p));
  const v = isObj(lib.stickers) ? lib.stickers : {};
  for (const g of list(v.groups)) add('group', 'g', g.id, { name: String(g.name ?? '') });
  // How often one was used is counted on each PC.
  for (const { id: sid, used, type, ...s } of list(v.list)) add('sticker', 's', sid, s);
  const s = isObj(lib.settings) ? lib.settings : {};
  for (const t of list(s.templates)) add('template', 't', t.id, { v: t });
  // Folders first, so a PC that gets this in two parts knows them before the boards in them.
  const rank = (it) => (it.type === 'folder' ? 0 : it.type === 'place' ? 2 : 1);
  items.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));

  const extra = {};
  for (const k of SHARED) if (s[k] !== undefined) extra[k] = s[k];
  if (THEMES.includes(lib.theme)) extra.theme = lib.theme;
  if (isObj(lib.palettes)) extra.palettes = lib.palettes;
  // Never newer than the server's: a PC that joins takes over what's there.
  return { id, title: 'Library', mode: 'library', createdAt: 1, updatedAt: 0, items, extra, ...(lib.sync && { sync: lib.sync }) };
}

/** Puts a merged library board into the library. Returns the media files of what was removed. */
export function intoLibrary(lib, { items, extra }) {
  const by = { folder: new Map(), place: new Map(), group: new Map(), sticker: new Map(), template: new Map() };
  for (const it of items) if (Object.hasOwn(by, it.type)) by[it.type].set(it.id.slice(2), it);
  const gone = [];
  /** Entries stay the same objects, with what's only known here. */
  const update = (old, map, write) => {
    const out = [];
    const seen = new Set();
    for (const x of list(old)) { seen.add(x.id); if (map.has(x.id)) { write(x, map.get(x.id)); out.push(x); } else gone.push(x); }
    for (const [id, it] of map) if (!seen.has(id)) { const x = { id }; write(x, it); out.push(x); }
    return out;
  };
  const put = (x, key, v) => { if (v === undefined) delete x[key]; else x[key] = v; };

  lib.folders = update(lib.folders, by.folder, (x, it) => { x.name = it.name; x.parent = it.parent || null; put(x, 'order', it.order); });
  const elsewhere = Object.fromEntries([...by.place].map(([id, it]) => [id, placeOf(it)]));
  for (const m of list(lib.boards)) {
    const p = elsewhere[m.id];
    delete elsewhere[m.id];
    if (!p) continue;
    m.folder = p.folder || null;
    put(m, 'order', p.order);
    put(m, 'pinned', p.pinned);
  }
  if (Object.keys(elsewhere).length) lib.elsewhere = elsewhere; else delete lib.elsewhere;

  gone.length = 0; // folders have no files
  const v = isObj(lib.stickers) ? lib.stickers : {};
  const groups = update(v.groups, by.group, (x, it) => { x.name = it.name; });
  const stickers = update(v.list, by.sticker, (x, { id, type, ...data }) => {
    for (const k of Object.keys(x)) if (k !== 'id' && k !== 'used' && !Object.hasOwn(data, k)) delete x[k];
    Object.assign(x, data);
    if (!Number.isFinite(x.used)) x.used = 0;
  });
  stickers.sort((a, b) => (a.added || 0) - (b.added || 0));
  if (groups.length || stickers.length || lib.stickers) lib.stickers = { ...v, groups, list: stickers };

  if (!isObj(lib.settings)) lib.settings = {};
  const s = lib.settings;
  const templates = update(s.templates, by.template, (x, it) => {
    if (!isObj(it.v)) return;
    for (const k of Object.keys(x)) if (k !== 'id') delete x[k];
    Object.assign(x, it.v, { id: x.id });
  }).filter((t) => Array.isArray(t.items)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (templates.length || s.templates) s.templates = templates;

  const e = isObj(extra) ? extra : {};
  for (const k of SHARED) put(s, k, e[k]);
  if (THEMES.includes(e.theme)) lib.theme = e.theme;
  if (isObj(e.palettes)) lib.palettes = e.palettes;
  const files = [];
  for (const x of gone) JSON.stringify(x, (k, val) => { if ((k === 'file') && typeof val === 'string') files.push(val); return val; });
  return [...new Set(files)];
}
