// Stickers on boards, and the panel with the vault they come from (top bar,
// / menu and Space's More menu). The player and the vault's data are in
// ../stickers.js, the maker and importing in sticker-maker.js.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, settings, registerInsert, registerItemActions, registerCommand, registerSettings } from '../api.js';
import { closeMenu, openMenu, pickFiles, toast } from '../ui.js';
import { mediaUrl, uid } from '../model.js';
import { flush } from '../store.js';
import { stopAll } from './sound-pins.js';
import { stickerForVault, picturesOn } from './ai-pictures.js';
import { vault, stickerView, stickerStill, stickerFields, itemFrom, addToVault, markUsed, inVault, hushStickers, beforeSound, loops, ratioOf } from '../stickers.js';

const DRAG = 'application/x-canvasnotes-sticker';
const SIZES = [['Small', 110], ['Medium', 180], ['Large', 280], ['Extra large', 420]];
const RECENT = 24;

const maker = () => import('./sticker-maker.js'); // on demand: few sessions need it

// ---------- on a board ----------

export function stickerWidget(it, c) {
  const s = stickerFields(it);
  const box = h('div', { class: `stk-box m-${c.mode}` });
  if (!s) { box.append(h('div', { class: 'stk-missing' }, icon('image-off', 18), h('span', {}, 'Sticker file not found'))); return box; }
  if (document.body.classList.contains('xp-png')) { // the picture export: nothing moves, no buttons
    box.append(stickerStill(it) || stickerView(s, { sound: false }));
    return box;
  }
  const view = stickerView({ ...s, name: it.name }, { auto: true });
  box.append(view);
  if (c.mode === 'tidy') {
    box.style.width = `${Math.max(40, it.w || 180)}px`;
    // Its corner sets the size, as on the canvas.
    const grip = h('div', { class: 'stk-size', title: 'Drag to resize' });
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const x0 = e.clientX;
      const w0 = box.offsetWidth;
      const rtl = getComputedStyle(box).direction === 'rtl' ? -1 : 1;
      const move = (ev) => { it.w = Math.round(Math.max(40, Math.min((box.closest('.tidy') || box).clientWidth, w0 + (ev.clientX - x0) * rtl))); box.style.width = `${it.w}px`; };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); c.change(); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    box.append(grip);
  }
  if (!inVault(s.file)) {
    const keep = iconBtn('bookmark-plus', 'Save to your stickers', () => { saveToVault(it); keep.remove(); });
    box.cnSelTools = [keep];
  }
  box.cnDestroy = () => view.cnDestroy();
  return box;
}

function saveToVault(it) {
  if (inVault(it.file)) { toast('You already have that sticker.'); return; }
  addToVault(it, { name: it.name || '' });
  toast('Saved to your stickers');
}

// ---------- the panel ----------

let panel = null; // { close, pick }
let tab = 'recent'; // kept while the app runs
let btn = null;

/** Asks for one line of text in a small popover. Resolves with it, or null. */
function askText(at, title, value, button) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'pop-input', type: 'text', value, maxlength: 60, 'aria-label': title });
    const box = h('div', { class: 'popover stk-ask', role: 'dialog', 'aria-label': title },
      h('div', { class: 'pop-title' }, title), h('div', { class: 'pop-row' }, input, h('button', { class: 'btn primary', onclick: () => done(input.value.trim() || null) }, button)));
    const off = (e) => { if (!box.contains(e.target)) done(null); };
    function done(v) { document.removeEventListener('pointerdown', off, true); box.remove(); resolve(v); }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim() || null); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
    });
    document.body.append(box);
    box.style.left = `${Math.max(8, Math.min(at.x, innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = `${Math.max(8, Math.min(at.y, innerHeight - box.offsetHeight - 8))}px`;
    setTimeout(() => document.addEventListener('pointerdown', off, true));
    input.focus();
    input.select();
  });
}

async function newGroup(at) {
  const name = await askText(at, 'New group', '', 'Create');
  if (!name) return null;
  const g = { id: uid(), name };
  vault().groups.push(g);
  api.saveLibrary();
  return g;
}

/** Takes a sticker out of the vault. Its file goes too, unless a board still uses it. */
function removeSticker(s, redraw) {
  const v = vault();
  const i = v.list.indexOf(s);
  if (i < 0) return;
  v.list.splice(i, 1);
  api.saveLibrary();
  redraw();
  let back = false;
  toast('Sticker removed. Boards that use it keep it.', 6000, { label: 'Undo', onClick: () => { back = true; vault().list.splice(i, 0, s); api.saveLibrary(); redraw(); } });
  setTimeout(() => {
    if (back || inVault(s.file)) return;
    flush().then(() => window.cn.invoke('x:templates:delete-media', [s.file, s.poster && s.poster.file].filter(Boolean))).catch((err) => console.error(err));
  }, 7000);
}

/**
 * Opens the vault. at: { x, y } of its top left corner. Resolves with the
 * sticker that was picked, or null.
 */
export function openStickers(at = null) {
  if (panel) panel.close();
  closeMenu();
  return new Promise((resolve) => {
    const views = []; // players in the grid
    const grid = h('div', { class: 'stkp-grid' });
    const chips = h('div', { class: 'stkp-tabs', role: 'tablist', 'aria-label': 'Groups' });
    const find = h('input', { class: 'pop-input', type: 'search', placeholder: 'Search stickers', spellcheck: 'false', 'aria-label': 'Search stickers' });
    const add = iconBtn('plus', 'Add stickers', () => {
      const r = add.getBoundingClientRect();
      openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
        ...(picturesOn() ? [{ label: 'Generate with AI', icon: 'sparkles', onClick: generate }] : []),
        { label: 'Import stickers', icon: 'upload', onClick: importFiles },
        { label: 'Make one from a picture or video', icon: 'wand-sparkles', onClick: create },
        { label: 'New group', icon: 'folder-plus', onClick: async () => { const g = await newGroup({ x: r.left - 120, y: r.bottom + 4 }); if (g) { tab = g.id; draw(); } } },
      ]);
    });
    const gen = picturesOn() ? iconBtn('sparkles', 'Generate a sticker with AI', () => generate()) : null;
    const el = h('div', { class: 'popover stkp', role: 'dialog', 'aria-label': 'Stickers' },
      h('div', { class: 'stkp-head' }, find, gen, add), chips, grid);

    const groupId = () => (vault().groups.some((g) => g.id === tab) ? tab : null);
    async function bring(files) {
      if (!files.length) return;
      const m = await maker();
      const made = await m.importStickers(files, groupId());
      if (made.length) { if (!groupId()) tab = 'all'; find.value = ''; draw(); }
    }
    async function importFiles() { bring(await pickFiles((await maker()).ACCEPT)); }
    async function create() {
      const [f] = await pickFiles('image/*,video/*', false);
      if (!f) return;
      const s = await (await maker()).makeSticker(f, { group: groupId() });
      if (s) { if (!groupId()) tab = 'all'; find.value = ''; draw(); }
    }

    async function generate() {
      const made = await stickerForVault(groupId());
      if (!made) { if (document.querySelector('#app.in-settings')) finish(null); return; } // went to add a key
      if (made.add && el.isConnected) { finish(made.sticker); return; }
      if (!groupId()) tab = 'all';
      find.value = '';
      if (el.isConnected) draw();
      toast('Sticker saved');
    }

    function shown() {
      const { list } = vault();
      const q = find.value.trim().toLowerCase();
      const byNew = (l) => l.slice().sort((a, b) => (b.added || 0) - (a.added || 0));
      if (q) {
        const names = new Map(vault().groups.map((g) => [g.id, g.name.toLowerCase()]));
        return byNew(list.filter((s) => `${s.name || ''} ${names.get(s.group) || ''}`.toLowerCase().includes(q)));
      }
      if (tab === 'recent') return list.filter((s) => s.used).sort((a, b) => b.used - a.used).slice(0, RECENT);
      if (tab === 'fav') return byNew(list.filter((s) => s.fav));
      if (tab === 'all') return byNew(list);
      return byNew(list.filter((s) => s.group === tab));
    }

    function menuFor(s, x, y) {
      openMenu({ x, y }, [
        { label: s.fav ? 'Remove from favorites' : 'Add to favorites', icon: 'star', onClick: () => { s.fav = !s.fav; api.saveLibrary(); draw(); } },
        {
          label: 'Move to group', icon: 'folder', children: () => [
            ...vault().groups.map((g) => ({ label: g.name, icon: 'folder', active: s.group === g.id, onClick: () => { s.group = g.id; api.saveLibrary(); draw(); } })),
            ...(s.group ? [{ label: 'No group', icon: 'folder-minus', onClick: () => { s.group = null; api.saveLibrary(); draw(); } }] : []),
            { label: 'New group', icon: 'folder-plus', onClick: async () => { const g = await newGroup({ x, y }); if (g) { s.group = g.id; api.saveLibrary(); draw(); } } },
          ],
        },
        { label: 'Rename', icon: 'pencil', onClick: async () => { const n = await askText({ x, y }, 'Name', s.name || '', 'Save'); if (n) { s.name = n; api.saveLibrary(); draw(); } } },
        'sep',
        { label: 'Remove', icon: 'trash-2', danger: true, onClick: () => removeSticker(s, () => { if (el.isConnected) draw(); }) },
      ]);
    }

    function groupMenu(g, x, y) {
      openMenu({ x, y }, [
        { label: 'Rename group', icon: 'pencil', onClick: async () => { const n = await askText({ x, y }, 'Group name', g.name, 'Save'); if (n) { g.name = n; api.saveLibrary(); draw(); } } },
        {
          label: 'Delete group', icon: 'trash-2', danger: true, onClick: () => {
            const v = vault();
            v.groups = v.groups.filter((x2) => x2 !== g);
            v.list.forEach((s) => { if (s.group === g.id) s.group = null; });
            if (tab === g.id) tab = 'all';
            api.saveLibrary();
            draw();
            toast('Group deleted. Its stickers are still in All.');
          },
        },
      ]);
    }

    function tile(s) {
      const f = stickerFields(s);
      if (!f) return null;
      const t = h('button', { class: 'stkp-tile', type: 'button', title: s.name || 'Add to the board', 'aria-label': s.name || 'Sticker', draggable: 'true', onclick: () => finish(s) });
      const view = stickerView({ ...f, name: s.name }, { hover: t, sound: false });
      const r = ratioOf(f);
      view.style.width = r >= 1 ? '100%' : `${r * 100}%`;
      views.push(view);
      t.append(view);
      if (f.kind === 'video') t.append(h('span', { class: 'stkp-kind' }, icon(f.sound ? 'volume-2' : 'film', 11)));
      if (s.fav) t.append(h('span', { class: 'stkp-fav' }, icon('star', 11)));
      t.addEventListener('contextmenu', (e) => { e.preventDefault(); menuFor(s, e.clientX, e.clientY); });
      t.addEventListener('dragstart', (e) => { e.dataTransfer.setData(DRAG, s.id); e.dataTransfer.effectAllowed = 'copy'; });
      const more = iconBtn('ellipsis', 'Sticker options', () => { const b = more.getBoundingClientRect(); menuFor(s, b.left, b.bottom + 4); }, 'stkp-more');
      return h('div', { class: 'stkp-cell' }, t, more);
    }

    const clear = () => { views.splice(0).forEach((v) => v.cnDestroy()); };
    function draw() {
      const v = vault();
      const top = grid.scrollTop;
      if (!v.list.some((s) => s.used) && tab === 'recent') tab = 'all';
      const tabs = [['recent', 'Recent', 'clock'], ['fav', 'Favorites', 'star'], ['all', 'All', null], ...v.groups.map((g) => [g.id, g.name, null, g])];
      if (!tabs.some(([id]) => id === tab)) tab = 'all';
      chips.hidden = !v.list.length && !v.groups.length;
      chips.replaceChildren(...tabs.map(([id, label, ic, g]) => {
        const sel = !find.value.trim() && id === tab;
        const b = h('button', { class: `stkp-tab${sel ? ' on' : ''}`, role: 'tab', 'aria-selected': String(sel), title: label, 'aria-label': label, onclick: () => { tab = id; find.value = ''; draw(); } }, ic ? icon(ic, 15) : label);
        if (g) {
          b.addEventListener('contextmenu', (e) => { e.preventDefault(); groupMenu(g, e.clientX, e.clientY); });
          if (sel) b.addEventListener('click', (e) => { e.stopImmediatePropagation(); const r = b.getBoundingClientRect(); groupMenu(g, r.left, r.bottom + 4); }, true);
          b.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); b.classList.add('over'); } });
          b.addEventListener('dragleave', () => b.classList.remove('over'));
          b.addEventListener('drop', (e) => { const s = v.list.find((x) => x.id === e.dataTransfer.getData(DRAG)); if (s) { e.preventDefault(); e.stopPropagation(); s.group = g.id; api.saveLibrary(); draw(); } });
          if (sel) b.append(icon('chevron-down', 13));
        }
        return b;
      }));
      clear();
      const list = shown();
      if (list.length) grid.replaceChildren(...list.map(tile).filter(Boolean));
      else if (v.list.length) {
        grid.replaceChildren(h('div', { class: 'stkp-empty' }, find.value.trim() ? 'No sticker has that name.' : tab === 'fav' ? 'Right-click a sticker to add it to your favorites.' : 'Nothing in this group yet. Drag stickers onto its name, or import some.'));
      } else {
        grid.replaceChildren(h('div', { class: 'stkp-empty' },
          icon('sticker', 26), h('div', { class: 'stkp-empty-t' }, 'No stickers yet'),
          h('div', {}, 'In WhatsApp, right-click a sticker and save it to your PC, then import it here. Pictures, GIFs and short videos work too.'),
          h('div', { class: 'stkp-empty-b' }, h('button', { class: 'btn primary', onclick: importFiles }, 'Import stickers'), h('button', { class: 'btn', onclick: create }, 'Make one'),
            picturesOn() ? h('button', { class: 'btn', onclick: generate }, 'Generate') : null)));
      }
      grid.scrollTop = top;
    }

    // ---------- open and close ----------
    const inside = (t) => el.contains(t) || !!(t.closest && t.closest('.menu, .modal, .stk-ask, .toasts, #sticker-btn'));
    const off = (e) => { if (!inside(e.target)) finish(null); };
    const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.menu, .modal, .stk-ask')) { e.preventDefault(); e.stopPropagation(); finish(null); } };
    const paste = (e) => {
      if (document.querySelector('.modal')) return;
      const files = [...(e.clipboardData ? e.clipboardData.files : [])];
      if (!files.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      bring(files);
    };
    const offs = [on('board:locked', () => finish(null)), on('board:opened', () => finish(null))];
    let place = null;
    function finish(s) {
      if (!panel || panel.el !== el) return;
      panel = null;
      clear();
      offs.forEach((f) => f());
      document.removeEventListener('pointerdown', off, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('paste', paste, true);
      window.removeEventListener('resize', place);
      el.remove();
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (s) markUsed(s);
      resolve(s);
    }
    find.addEventListener('input', () => { grid.scrollTop = 0; draw(); });
    el.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.stopPropagation(); el.classList.add('drop'); } });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
    el.addEventListener('drop', (e) => {
      el.classList.remove('drop');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      bring([...e.dataTransfer.files]);
    });
    document.body.append(el);
    panel = { el, close: () => finish(null) };
    draw();
    const r = at || (() => { const b = btn && btn.getBoundingClientRect(); return b && b.width ? { x: b.left, y: b.bottom + 6 } : { x: innerWidth - 400, y: 56 }; })();
    place = () => {
      el.style.left = `${Math.max(8, Math.min(r.x, innerWidth - el.offsetWidth - 8))}px`;
      el.style.top = `${Math.max(8, Math.min(r.y, innerHeight - el.offsetHeight - 8))}px`;
    };
    place();
    window.addEventListener('resize', place);
    if (btn) btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('paste', paste, true);
    find.focus({ preventScroll: true });
  });
}

/** From the top bar: picks a sticker and puts it on the board, after the line you were on. */
async function openAndInsert() {
  if (panel) { panel.close(); return; }
  if (!api.board()) return;
  const board = api.board();
  const line = document.activeElement && document.activeElement.closest('.tidy .blk') ? document.activeElement : null;
  const s = await openStickers();
  if (!s || api.board() !== board) return;
  if (line && line.isConnected) line.focus({ preventScroll: true });
  api.insertItems([itemFrom(s)], api.mode() === 'space' ? middle() : undefined);
}

function middle() {
  const r = document.getElementById('view').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 - 60 };
}

// ---------- setup ----------

/** The media file of an item as a File, for the maker. */
async function fileOf(it) {
  const r = await fetch(mediaUrl(it.file));
  if (!r.ok) throw new Error(`${it.file}: ${r.status}`);
  return new File([await r.blob()], it.file, { type: r.headers.get('content-type').split(';')[0] });
}

async function makeFrom(it) {
  try {
    const s = await (await maker()).makeSticker(await fileOf(it), { name: it.caption || '' });
    if (s) { tab = 'all'; openStickers(); }
  } catch (err) { console.error(err); toast('That file can\'t be used as a sticker.'); }
}

export function setup() {
  registerInsert({
    id: 'sticker', label: 'Sticker', icon: 'sticker', kw: 'sticker emoji gif whatsapp animated', slash: true, toolbar: true,
    run: async ({ rect, mode }) => {
      const s = await openStickers(rect ? (mode === 'space' ? { x: rect.right + 10, y: rect.top - 300 } : { x: rect.left, y: rect.bottom + 6 }) : null);
      return s ? [itemFrom(s)] : [];
    },
  });
  registerCommand({ id: 'board.sticker', label: 'Stickers', icon: 'sticker', run: () => openAndInsert() });
  registerItemActions((items) => {
    if (items.length !== 1) return [];
    const it = items[0];
    if (it.type === 'sticker') {
      return [
        { label: 'Sticker size', icon: 'scaling', children: () => SIZES.map(([label, size]) => ({ label, icon: 'sticker', onClick: () => { const r = ratioOf(it); it.w = Math.round(r >= 1 ? size : size * r); api.change(); api.rerender(); } })) },
        ...(inVault(it.file) ? [] : [{ label: 'Save to your stickers', icon: 'bookmark-plus', onClick: () => saveToVault(it) }]),
      ];
    }
    const video = it.type === 'video' && it.kind === 'file';
    return it.file && (it.type === 'image' || video) ? [{ label: 'Make a sticker', icon: 'sticker', onClick: () => makeFrom(it) }] : [];
  });

  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    btn = h('button', { class: 'ibtn', id: 'sticker-btn', title: 'Stickers', 'aria-label': 'Stickers', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: openAndInsert }, icon('sticker', 16));
    // Pressing it keeps the caret on its line, so the sticker lands after it.
    btn.addEventListener('pointerdown', (e) => e.preventDefault());
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    tools.append(btn);
  }

  // Dragged from the panel onto the page.
  const view = document.getElementById('view');
  view.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes(DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  view.addEventListener('drop', (e) => {
    const s = vault().list.find((x) => x.id === e.dataTransfer.getData(DRAG));
    if (!s || !api.board()) return;
    e.preventDefault();
    e.stopPropagation();
    if (panel) panel.close();
    markUsed(s);
    api.insertItems([itemFrom(s)], { x: e.clientX, y: e.clientY });
  }, true);

  on('board:opened', hushStickers);
  beforeSound.push(stopAll);
  registerSettings({
    tab: 'editing', id: 'stickers', title: 'Stickers', order: 20, kw: 'animated video loop gif',
    render: () => {
      const sel = h('select', { class: 'ai-select', 'aria-label': 'Moving stickers play' }, [[1, 'Once'], [2, '2 times'], [3, '3 times'], [5, '5 times'], [0, 'All the time']].map(([v, l]) => h('option', { value: String(v), selected: v === loops() || null }, l)));
      sel.addEventListener('change', () => { settings().stickerLoops = Number(sel.value); api.saveLibrary(); });
      return h('div', { class: 'set-row' }, h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Moving stickers play'), h('span', { class: 'set-hint' }, 'Then they stop. Hover over one to play it again.')), sel);
    },
  });
}
