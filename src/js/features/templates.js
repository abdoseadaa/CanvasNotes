// Templates: start a board from a ready-made layout, or save the open board
// as your own template. Built-in templates are made fresh each time (dates,
// ids); user templates live in library settings (settings().templates).

import { h, svgEl } from '../dom.js';
import { icon } from '../icons.js';
import { api, registerCommand, settings } from '../api.js';
import { newItem, estimateH, uid } from '../model.js';
import { toast, closeMenu } from '../ui.js';

// ---------- building blocks ----------

const text = (t, style = 'p', props = {}) => newItem('text', { text: t, style, ...props });
const sticky = (t, color = 'yellow', props = {}) => newItem('sticky', { text: t, color, ...props });
const checklist = (title, rows = [''], props = {}) => newItem('checklist', {
  title, rows: rows.map((r) => ({ id: uid(), text: r, done: false })), ...props,
});

/** Put items one under another, as Tidy shows them. */
function stack(items, x = 80, y = 60, gap = 16) {
  for (const it of items) {
    it.x = x;
    it.y = y;
    if (it.type === 'text') it.w = it.style === 'h1' ? 560 : 520;
    y += estimateH(it) + gap;
  }
  return y;
}

/** Lay items out in a grid starting at (x, y); returns the bottom edge. */
function grid(items, { x = 80, y = 60, cols = 4, colW = 260, gapX = 28, gapY = 28 } = {}) {
  let rowTop = y;
  let rowH = 0;
  items.forEach((it, i) => {
    const c = i % cols;
    if (c === 0 && i) { rowTop += rowH + gapY; rowH = 0; }
    it.x = x + c * (colW + gapX);
    it.y = rowTop;
    it.w = colW;
    rowH = Math.max(rowH, estimateH(it));
  });
  return rowTop + rowH;
}

const dayFmt = (d, opts) => d.toLocaleDateString(undefined, opts);
function monday(d = new Date()) {
  const m = new Date(d);
  m.setHours(0, 0, 0, 0);
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m;
}

// ---------- built-in templates ----------

export const BUILT_IN = [
  {
    id: 'weekly',
    name: 'Weekly planner',
    desc: 'Top priorities and a list for each day',
    icon: 'calendar-days',
    mode: 'tidy',
    build() {
      const mon = monday();
      const title = `Week of ${dayFmt(mon, { month: 'long', day: 'numeric' })}`;
      const head = text(title, 'h1');
      const top = checklist('Top 3 this week', ['', '', '']);
      const notes = sticky('Notes for next week', 'yellow');
      const days = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(mon);
        d.setDate(mon.getDate() + i);
        return checklist(dayFmt(d, { weekday: 'long', day: 'numeric', month: 'short' }), ['']);
      });
      // Space: heading, priorities and notes on top, the days in a grid below.
      stack([head]);
      top.x = 80; top.y = 130; top.w = 400;
      notes.x = 508; notes.y = 130; notes.w = 260;
      grid(days, { x: 80, y: 130 + Math.max(estimateH(top), estimateH(notes)) + 40, cols: 4, colW: 250 });
      return { title, items: [head, top, ...days, notes] };
    },
  },
  {
    id: 'meeting',
    name: 'Meeting notes',
    desc: 'Agenda, notes, decisions and action items',
    icon: 'users',
    mode: 'tidy',
    build() {
      const today = dayFmt(new Date(), { year: 'numeric', month: 'long', day: 'numeric' });
      const items = [
        text('Meeting notes', 'h1'),
        text(`Date: ${today}\nAttendees: `),
        text('Agenda', 'h2'),
        text('Updates since last time', 'bullet'),
        text('Main topic', 'bullet'),
        text('Next steps', 'bullet'),
        text('Notes', 'h2'),
        text('What was discussed'),
        text('Decisions', 'h2'),
        text('What we agreed on', 'bullet'),
      ];
      stack(items);
      const actions = checklist('Action items', ['Who does what, by when', '']);
      actions.x = 660; actions.y = 130; actions.w = 340;
      const parking = sticky('Parking lot: things to come back to', 'blue', { x: 660, y: 130 + estimateH(actions) + 28, w: 340 });
      return { title: 'Meeting notes', items: [...items, actions, parking] };
    },
  },
  {
    id: 'project',
    name: 'Project plan',
    desc: 'Goal, milestones and a to-do board',
    icon: 'folder-kanban',
    mode: 'tidy',
    build() {
      const intro = [
        text('Project plan', 'h1'),
        text('Goal: what does done look like?'),
        text('Milestones', 'h2'),
      ];
      let y = stack(intro);
      const milestones = checklist('Milestones', ['Kickoff', 'First version', 'Review', 'Launch'], { x: 80, y, w: 400 });
      const risks = sticky('Risks and open questions', 'pink', { x: 512, y, w: 280 });
      y += Math.max(estimateH(milestones), estimateH(risks)) + 36;
      const tasksHead = text('Tasks', 'h2', { x: 80, y, w: 520 });
      y += estimateH(tasksHead) + 16;
      const cols = [checklist('To do', ['', '']), checklist('In progress', ['']), checklist('Done', [''])];
      grid(cols, { x: 80, y, cols: 3, colW: 280 });
      return { title: 'Project plan', items: [...intro, milestones, tasksHead, ...cols, risks] };
    },
  },
  {
    id: 'mood',
    name: 'Mood board',
    desc: 'A loose canvas for images, colors and words',
    icon: 'palette',
    mode: 'space',
    build() {
      const head = text('Mood board', 'h1', { x: 80, y: 40, w: 520 });
      const hint = text('Drop or paste images anywhere. Drag things around until it feels right.', 'p', { x: 80, y: 104, w: 520 });
      const items = [
        head, hint,
        sticky('Colors', 'pink', { x: 80, y: 190, w: 200 }),
        sticky('Textures', 'blue', { x: 310, y: 230, w: 240 }),
        sticky('Type and shapes', 'purple', { x: 590, y: 180, w: 210 }),
        sticky('Words that fit', 'green', { x: 150, y: 360, w: 260 }),
        sticky('How it should feel', 'yellow', { x: 460, y: 390, w: 240 }),
        text('Inspiration', 'h2', { x: 860, y: 190, w: 300 }),
        text('Links, places, people', 'bullet', { x: 860, y: 246, w: 300 }),
      ];
      return { title: 'Mood board', items };
    },
  },
  {
    id: 'journal',
    name: 'Journal page',
    desc: 'A daily page with prompts',
    icon: 'notebook-pen',
    mode: 'tidy',
    build() {
      const title = dayFmt(new Date(), { weekday: 'long', month: 'long', day: 'numeric' });
      const items = [
        text(title, 'h1'),
        text('How am I feeling today?', 'quote'),
        text('Grateful for', 'h2'),
        text('Something small that went well', 'bullet'),
        text('Someone I appreciate', 'bullet'),
        text('What happened', 'h2'),
        text('Write freely.'),
      ];
      const y = stack(items);
      const tomorrow = checklist('Tomorrow', ['']);
      tomorrow.x = 80; tomorrow.y = y + 12; tomorrow.w = 400;
      const mood = sticky('Mood: ', 'yellow', { x: 640, y: 70, w: 220 });
      return { title, items: [...items, tomorrow, mood] };
    },
  },
  {
    id: 'reading',
    name: 'Reading list',
    desc: 'Books and articles to read, reading and done',
    icon: 'book-open',
    mode: 'tidy',
    build() {
      const head = text('Reading list', 'h1');
      const intro = text('One title per line. Check it off when you finish.');
      let y = stack([head, intro]);
      const cols = [
        checklist('To read', ['Title, author']),
        checklist('Reading now', ['']),
        checklist('Finished', ['']),
      ];
      y = grid(cols, { x: 80, y: y + 8, cols: 3, colW: 280 }) + 36;
      const rest = [text('Quotes worth keeping', 'h2'), text('A line you want to remember', 'quote')];
      stack(rest, 80, y);
      return { title: 'Reading list', items: [head, intro, ...cols, ...rest] };
    },
  },
  {
    id: 'brainstorm',
    name: 'Brainstorm',
    desc: 'Sticky notes in a grid, sorted by kind',
    icon: 'lightbulb',
    mode: 'space',
    build() {
      const head = text('What are we solving?', 'h1', { x: 80, y: 40, w: 720 });
      const kinds = [['Ideas', 'yellow'], ['Questions', 'pink'], ['Risks', 'blue'], ['Next steps', 'green']];
      const colW = 220;
      const gap = 28;
      const heads = kinds.map(([label], i) => text(label, 'h2', { x: 80 + i * (colW + gap), y: 120, w: colW }));
      const notes = [];
      for (let r = 0; r < 3; r++) {
        kinds.forEach(([, color], i) => notes.push(sticky('', color, { x: 80 + i * (colW + gap), y: 180 + r * 136, w: colW })));
      }
      return { title: 'Brainstorm', items: [head, ...heads, ...notes] };
    },
  },
];

// ---------- user templates ----------

export function userTemplates() {
  const s = settings();
  if (!Array.isArray(s.templates)) s.templates = [];
  return s.templates.filter((t) => t && typeof t === 'object' && Array.isArray(t.items));
}

const MODES = { tidy: 'Tidy', space: 'Space', kanban: 'Kanban', calendar: 'Calendar', draw: 'Draw' };
/** Every { file } in the items: pictures, posters and the images inside a database. */
function withFiles(x, out = []) {
  if (Array.isArray(x)) x.forEach((v) => withFiles(v, out));
  else if (x && typeof x === 'object') { if (typeof x.file === 'string' && x.file) out.push(x); Object.values(x).forEach((v) => { if (v && typeof v === 'object') withFiles(v, out); }); }
  return out;
}
const mediaFiles = (items) => [...new Set(withFiles(items).map((o) => o.file))];

/** Copy items (and extra) with fresh ids everywhere and fresh copies of their media. */
export async function freshCopy(items, extra) {
  const ids = new Map();
  for (const it of items) {
    ids.set(it.id, uid());
    for (const r of Array.isArray(it.rows) ? it.rows : []) if (r && r.id) ids.set(r.id, uid());
  }
  // Ids can be referenced anywhere (links between items, data in board.extra), so swap them all.
  let json = JSON.stringify({ items, extra: extra ?? null });
  for (const [a, b] of ids) json = json.split(JSON.stringify(a)).join(JSON.stringify(b));
  const out = JSON.parse(json);
  const files = mediaFiles(out.items);
  if (files.length) {
    const map = await window.cn.invoke('x:templates:copy-media', files).catch(() => ({}));
    for (const o of withFiles(out.items)) if (map[o.file]) o.file = map[o.file];
  }
  for (const it of out.items) { delete it.h; }
  return out;
}

/** Templates are stored as readable text, so a board with a password can't be one. */
function noTemplate(board) {
  if (board.locked) toast('A board with a password can\'t be a template, because templates aren\'t encrypted.');
  return !!board.locked;
}

export async function saveAsTemplate(name) {
  const board = api.board();
  if (!board || noTemplate(board)) return null;
  const label = String(name || board.title || 'My template').trim().slice(0, 80) || 'My template';
  const src = JSON.parse(JSON.stringify(board.items.filter((i) => !(i.type === 'text' && !String(i.text || '').trim() && !i.html))));
  const extra = board.extra ? JSON.parse(JSON.stringify(board.extra)) : null;
  if (extra) { delete extra.daily; delete extra.carried; } // a copy isn't that day's note (daily.js)
  if (JSON.stringify(src).length > 3e6) { toast('This board is too big to save as a template.'); return null; }
  const copy = await freshCopy(src, extra);
  const tpl = {
    id: uid(), name: label, title: board.title || label, mode: board.mode,
    items: copy.items, extra: copy.extra || undefined, media: mediaFiles(copy.items), createdAt: Date.now(),
  };
  const s = settings();
  s.templates = [tpl, ...userTemplates()].slice(0, 100);
  await api.saveLibrary();
  toast(`Saved template "${label}"`);
  return tpl;
}

async function deleteTemplate(tpl) {
  if (!window.confirm(`Delete the template "${tpl.name}"?\n\nBoards made from it stay as they are.`)) return false;
  const s = settings();
  s.templates = userTemplates().filter((t) => t.id !== tpl.id);
  await api.saveLibrary();
  if (Array.isArray(tpl.media) && tpl.media.length) window.cn.invoke('x:templates:delete-media', tpl.media).catch(() => {});
  return true;
}

/** Make a board from a built-in template (by id) or a user template object. */
export async function useTemplate(t) {
  let opts;
  if (typeof t === 'string' || (t && t.build)) {
    const tpl = typeof t === 'string' ? BUILT_IN.find((x) => x.id === t) : t;
    if (!tpl) return null;
    const built = tpl.build();
    // Positions are estimates, so let Space nudge things apart once it knows real heights.
    built.items.forEach((it) => { it.auto = true; });
    opts = { title: built.title || tpl.name, items: built.items, mode: tpl.mode };
  } else {
    const copy = await freshCopy(t.items || [], t.extra);
    opts = { title: t.title || t.name, items: copy.items, mode: MODES[t.mode] ? t.mode : 'tidy' };
    if (copy.extra) opts.extra = copy.extra;
  }
  // Space opens fitted to the whole layout when the board has no saved view.
  return api.createBoard(opts);
}

// ---------- previews ----------

const TYPE_FILL = { image: 'var(--active)', video: 'var(--active)', audio: 'var(--accent-bg)', drawing: 'var(--active)' };

function preview(items, mode) {
  const s = svgEl('svg', { class: 'tpl-prev', preserveAspectRatio: 'xMidYMin meet' });
  let boxes;
  if (mode === 'space') {
    boxes = items.map((it) => ({ it, x: it.x || 0, y: it.y || 0, w: it.w || 200, h: estimateH(it) }));
  } else {
    let y = 0;
    boxes = items.map((it) => {
      const b = { it, x: 0, y, w: it.type === 'text' ? 520 : Math.min(it.w || 300, 520), h: estimateH(it) };
      y += b.h + 14;
      return b;
    });
  }
  if (!boxes.length) boxes = [{ it: { type: 'text', style: 'p', text: '' }, x: 0, y: 0, w: 300, h: 20 }];
  const x1 = Math.min(...boxes.map((b) => b.x)) - 30;
  const y1 = Math.min(...boxes.map((b) => b.y)) - 30;
  const x2 = Math.max(...boxes.map((b) => b.x + b.w)) + 30;
  const y2raw = Math.max(...boxes.map((b) => b.y + b.h)) + 30;
  const w = x2 - x1;
  const y2 = Math.min(y2raw, y1 + w * 0.75); // tall pages show their top
  s.setAttribute('viewBox', `${x1} ${y1} ${w} ${y2 - y1}`);
  for (const { it, x, y, w: bw, h: bh } of boxes) {
    if (y > y2) continue;
    let el;
    if (it.type === 'text') {
      const big = it.style === 'h1' ? 26 : it.style === 'h2' ? 18 : 9;
      const len = Math.min(bw, Math.max(60, String(it.text || '').length * (big * 0.55)));
      el = svgEl('rect', { x, y: y + (it.style === 'h1' ? 8 : 4), width: len, height: big, rx: 4 });
      el.style.fill = it.style === 'h1' || it.style === 'h2' ? 'var(--text-2)' : 'var(--border-strong)';
    } else if (it.type === 'sticky') {
      el = svgEl('rect', { x, y, width: bw, height: bh, rx: 10 });
      el.style.fill = `var(--st-${it.color || 'yellow'})`;
      el.style.stroke = `var(--st-${it.color || 'yellow'}-d)`;
      el.style.strokeWidth = '2';
      el.style.strokeOpacity = '0.5';
    } else if (it.type === 'checklist') {
      el = svgEl('g', {});
      const r = svgEl('rect', { x, y, width: bw, height: bh, rx: 12 });
      r.style.fill = 'var(--card)';
      r.style.stroke = 'var(--border-strong)';
      r.style.strokeWidth = '2';
      el.append(r);
      const t = svgEl('rect', { x: x + 16, y: y + 16, width: Math.min(bw - 32, 120), height: 12, rx: 3 });
      t.style.fill = 'var(--text-3)';
      el.append(t);
      (it.rows || []).slice(0, 5).forEach((_, i) => {
        const b = svgEl('rect', { x: x + 16, y: y + 44 + i * 28, width: 14, height: 14, rx: 3 });
        b.style.fill = 'none';
        b.style.stroke = 'var(--border-strong)';
        b.style.strokeWidth = '2';
        el.append(b);
      });
    } else {
      el = svgEl('rect', { x, y, width: bw, height: bh, rx: 10 });
      el.style.fill = TYPE_FILL[it.type] || 'var(--hover)';
    }
    s.append(el);
  }
  return s;
}

// ---------- gallery ----------

let modal = null;
let onDocKey = null;

function closeGallery() {
  if (!modal) return;
  modal.remove();
  modal = null;
  document.removeEventListener('keydown', onDocKey, true);
  onDocKey = null;
}

export function openGallery() {
  closeMenu();
  closeGallery();
  const prevFocus = document.activeElement;
  const grid = h('div', { class: 'tpl-grid' });
  const mine = h('div', { class: 'tpl-grid' });
  const close = () => { closeGallery(); if (prevFocus && prevFocus.isConnected) prevFocus.focus({ preventScroll: true }); };

  const pick = async (t) => {
    closeGallery();
    try { await useTemplate(t); } catch (err) { console.error(err); toast('That template couldn\'t be used.'); }
  };

  const card = (t, items, isUser) => h('div', {
    class: 'tpl-card', role: 'button', tabindex: '0', 'aria-label': `${t.name}, ${MODES[t.mode] || 'Tidy'}`,
    onclick: () => pick(t),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(t); } },
  },
  h('div', { class: 'tpl-thumb' }, preview(items, t.mode)),
  h('div', { class: 'tpl-info' },
    h('div', { class: 'tpl-name' }, icon(t.icon || (isUser ? 'bookmark' : 'file-text'), 15), h('span', {}, t.name)),
    h('div', { class: 'tpl-desc' }, t.desc || (isUser ? `Saved ${new Date(t.createdAt || Date.now()).toLocaleDateString()}` : '')),
    h('span', { class: 'tpl-mode' }, MODES[t.mode] || 'Tidy')),
  isUser ? h('button', {
    class: 'ibtn tpl-del', title: 'Delete template', 'aria-label': `Delete template ${t.name}`,
    onclick: async (e) => {
      e.stopPropagation();
      if (await deleteTemplate(t)) { drawMine(); const c = box.querySelector('.tpl-card'); if (c) c.focus(); }
    },
  }, icon('trash-2', 15)) : null);

  for (const t of BUILT_IN) {
    let items = [];
    try { items = t.build().items; } catch (err) { console.error(err); }
    grid.append(card(t, items, false));
  }

  const mineHead = h('div', { class: 'tpl-section' }, 'Your templates');
  const drawMine = () => {
    const list = userTemplates();
    mine.replaceChildren(...list.map((t) => card(t, t.items, true)));
    mineHead.style.display = list.length ? '' : 'none';
    mine.style.display = list.length ? '' : 'none';
  };
  drawMine();

  const saveBtn = h('button', {
    class: 'btn', onclick: () => askTemplateName(() => drawMine()),
  }, icon('bookmark-plus', 15), 'Save this board as a template');

  const box = h('div', { class: 'tpl-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New board from template' },
    h('div', { class: 'tpl-head' },
      h('div', { class: 'tpl-title' }, 'New board from template'),
      h('button', { class: 'ibtn', title: 'Close (Esc)', 'aria-label': 'Close', onclick: close }, icon('x', 16))),
    h('div', { class: 'tpl-body' }, mineHead, mine, h('div', { class: 'tpl-section' }, 'Templates'), grid),
    h('div', { class: 'tpl-foot' }, api.board() ? saveBtn : null));
  modal = h('div', { class: 'tpl-backdrop' }, box);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) close(); });
  modal.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const cards = [...box.querySelectorAll('.tpl-card')];
    const i = cards.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const cols = Math.max(1, Math.round(grid.clientWidth / (cards[0].offsetWidth + 12)));
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    const next = cards[Math.max(0, Math.min(cards.length - 1, i + d))];
    if (next) next.focus();
  });
  document.body.append(modal);
  // Escape closes the gallery even when focus has left it (but not while naming a template).
  onDocKey = (e) => {
    if (e.key !== 'Escape' || document.querySelector('.tpl-ask') || document.querySelector('.pal-backdrop')) return;
    if (modal && !modal.contains(document.activeElement)) { e.preventDefault(); e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onDocKey, true);
  const first = box.querySelector('.tpl-card');
  if (first) first.focus();
}

/** Small dialog that asks for the template's name. */
function askTemplateName(done) {
  const board = api.board();
  if (!board || noTemplate(board)) return;
  const input = h('input', { class: 'pop-input', value: board.title || '', maxlength: '80', spellcheck: 'false', 'aria-label': 'Template name' });
  const save = h('button', { class: 'btn primary' }, 'Save');
  const pop = h('div', { class: 'tpl-ask', role: 'dialog', 'aria-label': 'Save as template' },
    h('div', { class: 'pop-title' }, 'Save board as template'),
    h('div', { class: 'pop-row' }, input, save),
    h('div', { class: 'pop-hint' }, 'Templates keep everything on the board, including images.'));
  const back = h('div', { class: 'tpl-backdrop tpl-ask-back' }, pop);
  let busy = false;
  const finish = () => back.remove();
  const submit = async () => {
    if (busy) return;
    busy = true;
    const name = input.value.trim() || board.title || 'My template';
    try { await saveAsTemplate(name); } catch (err) { console.error(err); toast('That template couldn\'t be saved.'); }
    finish();
    if (done) done();
  };
  save.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    if (e.key === 'Escape') { e.preventDefault(); finish(); }
  });
  back.addEventListener('pointerdown', (e) => { if (e.target === back) finish(); });
  document.body.append(back);
  input.focus();
  input.select();
}

// ---------- setup ----------

export function setup() {
  registerCommand({ id: 'templates.new', label: 'New board from template', icon: 'layout-template', run: openGallery });
  registerCommand({ id: 'templates.save', label: 'Save board as template', icon: 'bookmark-plus', run: () => askTemplateName() });

  // One small button beside "New board" in the sidebar.
  const nb = document.querySelector('#new-board');
  if (nb) {
    nb.after(h('button', {
      class: 'ibtn tpl-side-btn', id: 'template-btn', title: 'New board from template', 'aria-label': 'New board from template',
      onclick: openGallery,
    }, icon('layout-template', 16)));
  }
}
