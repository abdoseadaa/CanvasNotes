// Search and command palette (Ctrl+K).
//
// Searches every board through the index in main/features/search.js:
// board titles, the text of every item, checklist rows, video titles and
// #tags. "#tag" filters by tag, "> name" lists commands, and an empty box
// shows recent boards and all tags.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, getCommands, registerCommand, settings, on, viewIcon } from '../api.js';
import { closeMenu } from '../ui.js';

const TYPE_ICON = {
  sticky: 'sticky-note', checklist: 'list-checks', image: 'image', sticker: 'sticker', audio: 'mic', drawing: 'pencil', drawref: 'pencil', divider: 'minus',
  table: 'table', link: 'link', pdf: 'file-text', shape: 'shapes', frame: 'frame', arrow: 'move-up-right', cards: 'layers', code: 'code', math: 'sigma', soundpin: 'map-pin',
  db: 'database', dblist: 'radio', chart: 'chart-column', embed: 'app-window', request: 'send', site: 'panels-top-left',
};
const STYLE_ICON = { h1: 'heading-1', h2: 'heading-2', bullet: 'list', quote: 'quote' };
const TYPE_LABEL = {
  text: 'Text', sticky: 'Sticky note', checklist: 'Checklist', image: 'Image', video: 'Video', audio: 'Voice note', drawing: 'Drawing', drawref: 'Linked drawing',
  table: 'Table', link: 'Link', pdf: 'PDF', shape: 'Shape', frame: 'Frame', arrow: 'Arrow', cards: 'Flashcards', code: 'Code', math: 'Equation', soundpin: 'Sound pin',
  db: 'Database', dblist: 'Live list', chart: 'Chart', embed: 'Web page', request: 'API request', site: 'Imported page',
};

export function itemIcon(r) {
  if (r.type === 'text') return STYLE_ICON[r.style] || 'type';
  if (r.type === 'video') return r.kind === 'link' ? 'link' : 'clapperboard';
  return TYPE_ICON[r.type] || 'square';
}

function typeLabel(r) {
  if (r.type === 'text') return r.style === 'h1' || r.style === 'h2' ? 'Heading' : r.style === 'bullet' ? 'List' : r.style === 'quote' ? 'Quote' : 'Text';
  if (r.type === 'video' && r.kind === 'link') return 'Link';
  return TYPE_LABEL[r.type] || r.type;
}

const isTextField = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.isContentEditable);
const boardIds = () => ((api.library() && api.library().boards) || []).map((b) => b.id);
const boardMeta = (id) => ((api.library() && api.library().boards) || []).find((b) => b.id === id);

/** Text with highlighted ranges, built without innerHTML. */
function marked(text, ranges = []) {
  const out = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s < at || e <= s) continue;
    if (s > at) out.push(text.slice(at, s));
    out.push(h('mark', {}, text.slice(s, e)));
    at = e;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function cmdMatch(label, q) {
  const l = label.toLowerCase();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { ok: true, strong: false };
  const ok = words.every((w) => l.includes(w));
  const strong = ok && words.every((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(l));
  return { ok, strong };
}

function cmdRanges(label, q) {
  const l = label.toLowerCase();
  const out = [];
  for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = l.indexOf(w);
    if (at >= 0) out.push([at, at + w.length]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

// ---------- recent boards ----------

function noteRecent(board) {
  if (!board || !api.library()) return;
  const s = settings();
  const list = Array.isArray(s.recentBoards) ? s.recentBoards.filter((x) => typeof x === 'string' && x !== board.id) : [];
  list.unshift(board.id);
  s.recentBoards = list.slice(0, 12);
}

function recentBoards() {
  const lib = api.library();
  if (!lib) return [];
  const s = settings();
  const ids = Array.isArray(s.recentBoards) ? s.recentBoards : [];
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    const m = boardMeta(id);
    if (m && !seen.has(id)) { seen.add(id); out.push(m); }
  }
  const cur = api.board() ? api.board().id : null;
  const rest = lib.boards.filter((b) => !seen.has(b.id)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return [...out, ...rest].filter((b) => b.id !== cur).slice(0, 6);
}

// ---------- palette ----------

let P = null; // the open palette

export function openPalette(initial = '') {
  if (P) { P.input.value = initial; P.update(); P.input.focus(); return; }
  closeMenu();
  const prevFocus = document.activeElement;

  const input = h('input', {
    class: 'pal-input', type: 'text', spellcheck: 'false', autocomplete: 'off',
    placeholder: 'Search all boards, #tags, or > for commands', 'aria-label': 'Search',
  });
  const list = h('div', { class: 'pal-list', role: 'listbox', 'aria-label': 'Results' });
  const status = h('span', { class: 'pal-status' });
  const box = h('div', { class: 'palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search and commands' },
    h('div', { class: 'pal-head' }, icon('search', 18), input, h('kbd', { class: 'pal-kbd' }, 'Esc')),
    list,
    h('div', { class: 'pal-foot' },
      h('span', {}, h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' to move'),
      h('span', {}, h('kbd', {}, 'Enter'), ' to open'),
      h('span', {}, h('kbd', {}, '#'), ' tags'),
      h('span', {}, h('kbd', {}, '>'), ' commands'),
      status));
  const backdrop = h('div', { class: 'pal-backdrop' }, box);
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });
  document.body.append(backdrop);

  let rows = []; // selectable: { el, run }
  let active = -1;
  let seq = 0;
  let timer = null;
  let tagsCache = null;
  let ready = false;

  function setActive(i, scroll = true) {
    if (active >= 0 && rows[active]) { rows[active].el.classList.remove('on'); rows[active].el.setAttribute('aria-selected', 'false'); }
    active = rows.length ? Math.max(0, Math.min(rows.length - 1, i)) : -1;
    if (active >= 0) {
      const el = rows[active].el;
      el.classList.add('on');
      el.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', el.id);
      if (scroll) el.scrollIntoView({ block: 'nearest' });
    }
  }

  let rowN = 0;
  function row(parts, run, cls = '') {
    const el = h('div', { class: `pal-row ${cls}`.trim(), role: 'option', id: `pal-r${++rowN}`, 'aria-selected': 'false' }, parts);
    const idx = rows.length;
    rows.push({ el, run });
    el.addEventListener('pointermove', () => { if (active !== idx) setActive(idx, false); });
    el.addEventListener('click', () => { setActive(idx, false); choose(); });
    return el;
  }

  const header = (label, extra) => h('div', { class: 'pal-group', role: 'presentation' }, h('span', { class: 'pal-group-t' }, label), extra ? h('span', { class: 'pal-group-n' }, extra) : null);

  function choose() {
    const r = rows[active];
    if (!r) return;
    r.run();
  }

  function go(boardId, itemId) {
    close(false);
    api.openBoard(boardId, itemId ? { reveal: itemId } : {});
  }

  function commandRow(c, q) {
    return row([
      h('span', { class: 'pal-ic' }, icon(c.icon || 'chevron-right', 16)),
      h('span', { class: 'pal-text' }, marked(c.label, q ? cmdRanges(c.label, q) : [])),
      c.keys ? h('kbd', { class: 'pal-keys' }, c.keys) : null,
    ], () => { close(false); setTimeout(() => { try { c.run(); } catch (err) { console.error(err); } }); }, 'cmd');
  }

  function tagRow(t) {
    return row([
      h('span', { class: 'pal-ic' }, icon('hash', 16)),
      h('span', { class: 'pal-text' }, t.tag),
      h('span', { class: 'pal-count' }, String(t.count)),
    ], () => { input.value = `#${t.tag} `; update(); input.focus(); }, 'tag');
  }

  function boardRow(b, ranges) {
    const cur = api.board() && api.board().id === b.id;
    return row([
      h('span', { class: 'pal-ic' }, icon(viewIcon((api.library().boards.find((m) => m.id === b.id) || {}).mode), 16)),
      h('span', { class: 'pal-text pal-board' }, marked(b.title || 'Untitled', ranges)),
      cur ? h('span', { class: 'pal-type' }, 'Open now') : null,
    ], () => go(b.id));
  }

  function itemRow(g, r) {
    return row([
      h('span', { class: 'pal-ic' }, icon(itemIcon(r), 16)),
      h('span', { class: 'pal-text' }, marked(r.text.replace(/\s/g, ' '), r.ranges)),
      h('span', { class: 'pal-type' }, typeLabel(r)),
    ], () => go(g.id, r.id));
  }

  /** Start a new list of rows; call before building the parts for render(). */
  function begin() {
    rows = [];
    rowN = 0;
    active = -1;
  }

  function render(parts, keep = 0) {
    list.replaceChildren(...parts.filter(Boolean));
    setActive(keep, false);
    list.scrollTop = 0;
  }

  function empty(msg) {
    return h('div', { class: 'pal-empty' }, msg);
  }

  async function getTags() {
    if (!tagsCache) tagsCache = await window.cn.invoke('x:search:tags', { ids: boardIds() }).catch(() => []);
    return tagsCache;
  }

  async function update() {
    clearTimeout(timer);
    const q = input.value;
    const my = ++seq;
    const t = q.trim();

    // Commands only
    if (t.startsWith('>')) {
      const cq = t.slice(1).trim();
      begin();
      const cmds = getCommands().filter((c) => c.id !== 'search.open' && cmdMatch(c.label, cq).ok)
        .sort((a, b) => (cmdMatch(b.label, cq).strong - cmdMatch(a.label, cq).strong) || a.label.localeCompare(b.label));
      const parts = [header('Commands')];
      cmds.forEach((c) => parts.push(commandRow(c, cq)));
      if (!cmds.length) parts.push(empty('No commands match'));
      render(parts);
      status.textContent = '';
      return;
    }

    // Empty: recent boards and tags
    if (!t) {
      const recent = () => {
        const parts = [];
        const rec = recentBoards();
        if (rec.length) { parts.push(header('Recent boards')); rec.forEach((b) => parts.push(boardRow(b, []))); }
        return parts;
      };
      begin();
      render(recent());
      const tags = await getTags();
      if (my !== seq) return;
      const keep = active;
      begin();
      const parts = recent();
      if (tags.length) {
        parts.push(header('Tags', `${tags.length}`));
        tags.slice(0, 8).forEach((tg) => parts.push(tagRow(tg)));
      }
      parts.push(header('Try'));
      parts.push(row([h('span', { class: 'pal-ic' }, icon('chevron-right', 16)), h('span', { class: 'pal-text' }, 'Show all commands'), h('kbd', { class: 'pal-keys' }, '>')],
        () => { input.value = '> '; update(); input.focus(); }, 'cmd'));
      render(parts, keep);
      status.textContent = '';
      return;
    }

    timer = setTimeout(async () => {
      const lastTag = /(^|\s)#([^\s#]*)$/.exec(q);
      let res;
      try {
        res = await window.cn.invoke('x:search:query', { q, ids: boardIds() });
      } catch (err) {
        console.error(err);
        res = { groups: [], total: 0 };
      }
      const tags = lastTag ? await getTags() : null;
      if (my !== seq || !P) return;

      begin();
      const parts = [];
      // Tags being typed
      if (lastTag) {
        const pre = lastTag[2].toLowerCase();
        const hits = tags.filter((tg) => tg.tag.startsWith(pre) && tg.tag !== pre);
        const exact = tags.find((tg) => tg.tag === pre);
        if (!pre || hits.length) {
          parts.push(header(pre ? 'Matching tags' : 'All tags', `${pre ? hits.length : tags.length}`));
          (pre ? hits : tags).slice(0, pre ? 6 : 40).forEach((tg) => parts.push(tagRow(tg)));
        } else if (!exact) {
          parts.push(empty(`No notes are tagged #${pre}`));
        }
      }
      // Commands that match well
      const plain = t.replace(/(^|\s)#\S*/g, ' ').trim();
      if (plain && !lastTag) {
        const cmds = getCommands().filter((c) => c.id !== 'search.open' && cmdMatch(c.label, plain).strong).slice(0, 3);
        if (cmds.length) { parts.push(header('Commands')); cmds.forEach((c) => parts.push(commandRow(c, plain))); }
      }
      // Results grouped by board
      for (const g of res.groups) {
        const more = g.count > g.items.length ? `${g.count} matches` : g.count > 1 ? `${g.count} matches` : '';
        if (g.titleHit) {
          parts.push(header('Board', ''));
          parts.push(boardRow(g, g.titleRanges));
          if (g.items.length) parts.push(header(g.title || 'Untitled', more));
        } else {
          parts.push(header(g.title || 'Untitled', more));
        }
        g.items.forEach((r) => parts.push(itemRow(g, r)));
      }
      const anyResult = res.groups.length;
      if (!anyResult && !lastTag && !parts.length) parts.push(empty('No results'));
      else if (!anyResult && !lastTag) parts.push(empty('No notes match'));
      render(parts);
      status.textContent = res.total ? `${res.total} result${res.total === 1 ? '' : 's'}` : '';
    }, ready ? 40 : 0);
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); setActive(active + 8); }
    else if (e.key === 'PageUp') { e.preventDefault(); setActive(active - 8); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); setActive(rows.length - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') {
      // Tab completes the tag being typed.
      const r = rows[active];
      if (r && r.el.classList.contains('tag')) { e.preventDefault(); r.run(); } else e.preventDefault();
    }
  });
  // Keep keys from reaching the views underneath, and keep typing in the box.
  box.addEventListener('keydown', (e) => e.stopPropagation());
  box.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });

  function close(restore = true) {
    if (!P) return;
    clearTimeout(timer);
    seq++;
    backdrop.remove();
    P = null;
    if (restore && prevFocus && prevFocus.isConnected && prevFocus.focus) prevFocus.focus({ preventScroll: true });
  }

  P = { input, update, close };
  input.value = initial;
  input.focus();
  update();
  // Bring the index up to date, including unsaved edits to the open board.
  const b = api.board();
  window.cn.invoke('x:search:refresh', { board: b ? JSON.parse(JSON.stringify(b)) : null })
    .catch((err) => console.error(err))
    .then(() => { ready = true; tagsCache = null; if (P && P.input === input) update(); });
}

export function closePalette() { if (P) P.close(); }
export const isPaletteOpen = () => !!P;

// ---------- setup ----------

export function setup() {
  registerCommand({ id: 'search.open', label: 'Search', icon: 'search', keys: 'Ctrl+K', run: () => openPalette() });
  registerCommand({ id: 'search.tags', label: 'Browse tags', icon: 'hash', run: () => openPalette('#') });

  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    tools.append(h('button', {
      class: 'ibtn', id: 'search-btn', title: 'Search (Ctrl+K)', 'aria-label': 'Search',
      onclick: () => openPalette(),
    }, icon('search', 16)));
  }

  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
    if (P) { e.preventDefault(); P.close(); return; }
    if (e.defaultPrevented || isTextField(document.activeElement)) return;
    e.preventDefault();
    openPalette();
  });

  on('tag:clicked', (tag) => {
    const t = String(tag || '').replace(/^#/, '').trim();
    if (t) openPalette(`#${t} `);
  });

  on('board:opened', noteRecent);
}
