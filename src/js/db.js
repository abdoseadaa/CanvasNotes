// The database widget: a table, Kanban or gallery over the same rows, with
// filters and sorting. Also draws live lists, which show rows from databases on
// every board. The rows come from a source (db-source.js), so the views don't
// know which of the two they're showing. The data rules are in db-model.js.

import { h, iconBtn, clamp } from './dom.js';
import { icon } from './icons.js';
import { on } from './api.js';
import { openMenu, toast } from './ui.js';
import { popover } from './due.js';
import { parseTSV } from './table-model.js';
import {
  DB_PRESETS, dbKey, FIELD_KINDS, FILTERS, MAX_FIELDS, SUMS, UNITS, VIEW_KINDS, activeFilters, currentView, filterOps, groupField, groupRows, hasOptions, isEmpty, isFreshDb,
  kindOf, newDb, newField, newOption, newView, normalizeDb, optionOf, parseValue, removeField, removeOption, rowName, setFieldKind, shownFields, summarize, sumsFor,
  dayFirst, valuesFromFilters, valueText, viewKind, viewRows,
} from './db-model.js';
import { databaseNames, listSource, ownSource } from './db-source.js';
import { changeValue, chip, colorDots, dragGhost, openOptions, pickImage, stop, valueView } from './db-kit.js';
import { closeRecord, openRecord } from './db-record.js';

const PAGE = 60; // rows drawn at first, and with each "Show more"
const STATE = new Map(); // item id -> what the views remember while the app is open
const stateOf = (it) => {
  if (!STATE.has(it.id)) STATE.set(it.id, { sel: null, keep: new Set(), shown: PAGE, x: 0 });
  return STATE.get(it.id);
};

/** Set by other features: chart(it, view) makes a chart of the view on screen, link(it) shows the request that fills a database. */
export const dbHooks = { chart: null, link: null };

const menuBtn = (ic, label, onclick, extra = null, cls = '') => h('button', { class: `menu-item ${cls}`.trim(), onclick }, ic ? icon(ic, 15) : null, h('span', {}, label), extra);
const below = (el, right = false) => { const r = el.getBoundingClientRect(); return { x: right ? r.right - 220 : r.left, y: r.bottom + 5, flipY: r.top }; };

export function dbWidget(it, c) {
  normalizeDb(it);
  const own = it.type === 'db';
  const st = stateOf(it);
  const src = own ? ownSource(it, c) : listSource(it, c);
  const fixed = !!it.snap; // a copy for an export: nothing to click

  const title = h('input', { class: 'db-title', value: it.title, placeholder: own ? 'Untitled database' : 'Live list', 'aria-label': 'Title', dir: 'auto', spellcheck: 'false', maxlength: '200' });
  const from = h('span', { class: 'db-from' });
  const tabs = h('div', { class: 'db-tabs', role: 'tablist' });
  const tools = h('div', { class: 'db-tools' });
  const chips = h('div', { class: 'db-chips' });
  const body = h('div', { class: 'db-body nodrag' });
  const box = h('div', { class: `card db${c.mode === 'space' ? ' in-space' : ''}${fixed ? ' fixed' : ''}` },
    h('div', { class: 'db-head' }, title, from), h('div', { class: 'db-bar' }, tabs, tools), chips, body);

  let editing = null; // { save(), quit() } of the cell being typed in
  let dirty = false; // something changed that isn't drawn yet
  let down = false; // the pointer is pressed: redrawing now would swallow the click
  let grid = null; // the table, while it's shown
  let sheet = null; // its element, kept between redraws so it keeps the focus
  let live = true;
  let opened = false; // a row of ours is open in the dialog

  const view = () => currentView(it);
  const rows = () => viewRows(src, view(), st.keep);

  // ---------- drawing ----------

  function draw() {
    if (!live) return;
    if (editing || down) { dirty = true; return; }
    dirty = false;
    if (document.activeElement !== title && title.value !== it.title) title.value = it.title;
    const sc = body.querySelector('.db-scroll');
    if (sc) st.x = sc.scrollLeft;
    drawFrom();
    drawTabs();
    drawChips();
    const v = view();
    grid = null;
    if (!own && !src.ready) body.replaceChildren(h('div', { class: 'db-empty' }, 'Reading your boards…'));
    else if (!own && !it.all && !it.from.length && !fixed) body.replaceChildren(sourceView());
    else {
      const list = rows();
      const nodes = v.kind === 'kanban' ? kanbanView(v, list) : v.kind === 'gallery' ? galleryView(v, list) : tableView(v, list);
      if (sheet && nodes[0] === sheet && body.firstChild === sheet) { while (body.lastChild !== sheet) body.lastChild.remove(); body.append(...nodes.slice(1)); } else body.replaceChildren(...nodes);
      if (own && isFreshDb(it) && !fixed) body.append(presetView());
    }
    body.className = `db-body nodrag v-${v.kind}`;
    const now = body.querySelector('.db-scroll');
    if (now) now.scrollLeft = st.x;
    if (grid) paintSel(false);
  }
  const flush = () => { if (dirty && !editing && !down) draw(); };

  /** After changing the view itself: rows kept in sight for editing go back to following the filters. */
  function viewChanged() { st.keep.clear(); st.shown = PAGE; src.changed(); }

  function drawTabs() {
    const v = view();
    tabs.replaceChildren(...it.views.map((x) => h('button', {
      class: `db-tab${x === v ? ' on' : ''}`, role: 'tab', 'aria-selected': String(x === v), title: x === v ? 'View options' : x.name,
      onclick: (e) => { if (x === v) { if (!fixed) viewMenu(e.currentTarget, x); return; } it.view = x.id; st.sel = null; st.x = 0; viewChanged(); },
    }, icon(viewKind(x.kind).icon, 14), h('span', { dir: 'auto' }, x.name))),
    iconBtn('plus', 'Add a view', (e) => openMenu(below(e.currentTarget), [{ heading: 'Add a view' }, ...VIEW_KINDS.map((k) => ({ label: k.label, icon: k.icon, onClick: () => addView(k.key) }))]), 'db-ghost-btn'));
    const nf = activeFilters(src, v).length;
    tools.replaceChildren(
      iconBtn('list-filter', 'Filter', (e) => filterPop(e.currentTarget), nf ? 'on' : ''),
      iconBtn('arrow-up-down', 'Sort', (e) => sortPop(e.currentTarget), v.sort.length ? 'on' : ''),
      iconBtn('eye', 'Fields', (e) => fieldsPop(e.currentTarget)),
      ...(dbHooks.chart ? [iconBtn('chart-column', 'Make a chart of this view', () => dbHooks.chart(it, v))] : []),
      h('button', { class: 'btn primary db-new', onclick: (e) => newRowHere({}, e.currentTarget) }, icon('plus', 14), 'New'));
  }

  function drawChips() {
    const v = view();
    const list = activeFilters(src, v).map((f) => {
      const field = src.fields.find((x) => x.id === f.field);
      const need = FILTERS[f.op][1];
      const val = need === 'option' ? optionOf(field, f.value).name : need === 'date' ? valueText({ kind: 'date' }, f.value) : f.value;
      return `${field.name || 'Untitled'} ${FILTERS[f.op][0]}${need ? ` ${val}` : ''}`;
    });
    chips.hidden = !list.length;
    chips.replaceChildren(...list.map((t) => h('button', { class: 'tbl-chip on', dir: 'auto', title: 'Change filters', onclick: (e) => filterPop(e.currentTarget) }, icon('list-filter', 11), t)),
      ...(list.length ? [iconBtn('x', 'Clear filters', () => { v.filters = []; viewChanged(); })] : []));
  }

  // ---------- where a live list looks ----------

  function drawFrom() {
    if (own) { const link = !fixed && it.link && dbHooks.link ? dbHooks.link(it) : null; from.hidden = !link; from.replaceChildren(...(link || [])); return; }
    from.hidden = !it.all && !it.from.length;
    const n = new Set(src.rows.map((r) => r.src.boardId)).size;
    from.replaceChildren(h('button', { class: 'db-frombtn', title: 'Choose databases', onclick: (e) => sourcePop(e.currentTarget) }, icon('radio', 13),
      `${it.all ? 'All databases' : it.from.length === 1 ? nameOf(it.from[0]) : `${it.from.length} databases`} on ${n} ${n === 1 ? 'board' : 'boards'}`));
  }

  const nameOf = (key) => { const t = src.targets().find((x) => dbKey(x.db.title) === key); return (t && t.db.title.trim()) || key || 'Untitled'; };

  /** Checkboxes for the databases to show, by name. */
  function sourceList() {
    const el = h('div', { class: 'db-sources' }, h('div', { class: 'db-none' }, 'Reading your boards…'));
    const change = () => { st.keep.clear(); src.changed(); };
    databaseNames().then((names) => {
      const row = (label, note, get, set) => {
        const i = h('input', { type: 'checkbox' });
        i.checked = get();
        i.addEventListener('change', () => { set(i.checked); change(); el.querySelectorAll('input').forEach((x) => x.cnSync()); });
        i.cnSync = () => { i.checked = get(); };
        return h('label', { class: 'db-source' }, i, h('span', { dir: 'auto' }, label), h('span', { class: 'db-note' }, note));
      };
      if (!names.length) { el.replaceChildren(h('div', { class: 'db-none' }, 'There are no databases yet. Add one to any board and it shows here.')); return; }
      el.replaceChildren(
        row('All databases', '', () => it.all, (x) => { it.all = x; }),
        ...names.map((n) => row(n.name, n.boards.length > 2 ? `${n.boards.length} boards` : n.boards.join(', '), () => it.all || it.from.includes(n.key), (x) => {
          if (it.all) { it.all = false; it.from = names.map((m) => m.key); }
          it.from = x ? [...new Set([...it.from, n.key])] : it.from.filter((k) => k !== n.key);
        })));
    });
    return el;
  }
  const sourceView = () => h('div', { class: 'db-empty db-pick' }, h('div', { class: 'db-pick-t' }, 'Which databases should this list show?'),
    h('div', { class: 'db-note' }, 'Databases with the same name on different boards are joined.'), sourceList());
  function sourcePop(el) {
    const p = h('div', { class: 'popover db-pop', role: 'dialog', 'aria-label': 'Databases' }, h('div', { class: 'pop-title' }, 'Show rows from'), sourceList());
    p.addEventListener('keydown', stop);
    popover(el.getBoundingClientRect(), p);
  }

  // ---------- starting points ----------

  function presetView() {
    return h('div', { class: 'db-presets' }, h('span', { class: 'db-note' }, 'Start with'), DB_PRESETS.slice(1).map((p) => h('button', { class: 'tbl-chip', onclick: () => {
      Object.assign(it, newDb(p.key));
      st.sel = null;
      src.changed();
    } }, icon(p.icon, 12), p.label)));
  }

  // ---------- rows ----------

  /** Adds a row with what the filters (and column) ask for, then puts the caret in it. */
  async function newRowHere(extra = {}, el = null, at = {}) {
    if (editing) editing.save();
    const v = { ...valuesFromFilters(src, view()), ...extra };
    const go = async (to) => {
      const id = await src.add(v, { ...at, to });
      if (!id || !live) return;
      st.keep.add(id);
      const list = rows();
      st.shown = Math.max(st.shown, list.findIndex((r) => r.id === id) + 1);
      draw();
      if (view().kind === 'table') { st.sel = { row: id, field: src.fields[0].id }; startEdit(id, src.fields[0]); } else open(id, 'name');
    };
    const targets = own ? [] : src.targets();
    if (own || targets.length === 1) { await go(targets[0]); return; }
    if (!targets.length) { toast('Choose a database for this list first.'); return; }
    openMenu(el ? below(el, true) : { x: innerWidth / 2, y: innerHeight / 2 }, [{ heading: 'Add to' }, ...targets.slice(0, 30).map((t) => ({ label: `${t.db.title.trim() || 'Untitled'} · ${t.board || 'Untitled'}`, icon: 'database', onClick: () => go(t) }))]);
  }

  function open(id, focus = null) {
    if (editing) editing.save();
    opened = true;
    openRecord(src, id, {
      focus, order: () => rows().map((r) => r.id),
      addField: (rect) => addFieldPop(rect),
      onClose: (last) => { opened = false; if (live) { st.sel = view().kind === 'table' ? { row: last, field: src.fields[0].id } : null; draw(); } },
    });
  }

  function rowMenu(row, at) {
    const sorted = view().sort.length > 0;
    openMenu(at, [
      { label: 'Open', icon: 'maximize-2', onClick: () => open(row.id) },
      ...(own ? [
        ...(sorted ? [] : [
          { label: 'Insert above', icon: 'arrow-up', onClick: () => newRowHere({}, null, { before: row.id }) },
          { label: 'Insert below', icon: 'arrow-down', onClick: () => newRowHere({}, null, { after: row.id }) }]),
        { label: 'Duplicate', icon: 'copy', onClick: async () => {
          const id = await src.add(JSON.parse(JSON.stringify(row.v)), { after: row.id });
          if (id && row.note) src.note(src.row(id), row.note);
        } },
      ] : []),
      'sep',
      { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => { if (st.sel && st.sel.row === row.id) st.sel = null; src.remove(row); } },
    ]);
  }

  // ---------- the table ----------

  const more = (total) => (total > st.shown ? h('button', { class: 'db-more', onclick: () => { st.shown += PAGE * 3; draw(); } }, `Show more (${(total - st.shown).toLocaleString()} hidden)`) : null);
  const nothing = (list) => (list.length ? null : h('div', { class: 'db-nothing' }, src.rows.length ? 'No rows match the filters.' : own ? 'No rows yet.' : 'No rows yet. Rows added to these databases show here.'));

  function tableView(v, list) {
    const fields = shownFields(src, v);
    const widths = v.widths && !own ? v.widths : {};
    const cols = `28px ${fields.map((f) => `${(!own && widths[f.id]) || f.w}px`).join(' ')} minmax(32px, 1fr)`;
    const sort = new Map(v.sort.map((s) => [s.field, s.dir]));
    const headRow = h('div', { class: 'db-tr db-th', role: 'row' }, h('div', { class: 'db-gut' }),
      fields.map((f) => {
        const b = h('button', { class: 'db-fbtn', title: `${kindOf(f.kind).label} field`, onclick: (e) => { if (!fixed) fieldMenu(e.currentTarget, f); } }, icon(kindOf(f.kind).icon, 13), h('span', { dir: 'auto' }, f.name || 'Untitled'),
          sort.has(f.id) ? icon(sort.get(f.id) > 0 ? 'arrow-up' : 'arrow-down', 12) : null);
        const rz = h('span', { class: 'db-rz' });
        rz.addEventListener('pointerdown', (e) => resizeField(e, f));
        return h('div', { class: 'db-td', role: 'columnheader' }, b, rz);
      }),
      own && src.fields.length < MAX_FIELDS ? h('button', { class: 'db-addf', title: 'Add a field', 'aria-label': 'Add a field', onclick: (e) => addFieldPop(e.currentTarget.getBoundingClientRect()) }, icon('plus', 15)) : h('span'));

    const trs = list.slice(0, st.shown).map((row) => {
      const handle = h('button', { class: 'db-handle', tabindex: '-1', title: own && !v.sort.length ? 'Drag to move, click for more' : 'Row options', 'aria-label': 'Row options' }, icon('grip-vertical', 14));
      handle.addEventListener('pointerdown', (e) => rowDrag(e, row, handle, !!own && !v.sort.length));
      return h('div', { class: 'db-tr', role: 'row', 'data-row': row.id }, h('div', { class: 'db-gut' }, handle), fields.map((f) => cell(row, f)), h('span'));
    });
    const sums = fields.map((f) => { const s = v.sums && v.sums[f.id] ? summarize(f, list, v.sums[f.id]) : null; return s ? [h('span', { class: 'db-sum-l' }, s.label), s.text] : null; });
    const foot = h('div', { class: `db-tr db-foot${sums.some(Boolean) ? ' has' : ''}`, role: 'row' }, h('div', { class: 'db-gut' }), fields.map((f, i) => h('button', {
      class: `db-sum${sums[i] ? '' : ' none'}`, title: 'Calculate', onclick: (e) => sumMenu(e.currentTarget, v, f),
    }, sums[i] || 'Calculate')), h('span'));

    if (!sheet) makeSheet();
    grid = sheet.firstChild;
    grid.setAttribute('aria-label', it.title || 'Database');
    grid.style.gridTemplateColumns = cols;
    grid.replaceChildren(...[headRow, ...trs, h('button', { class: 'db-addrow', onclick: () => newRowHere() }, icon('plus', 14), 'New row'), list.length ? foot : null].filter(Boolean));
    return [sheet, nothing(list), more(list.length)].filter(Boolean);
  }

  function makeSheet() {
    const g = h('div', { class: 'db-grid', role: 'grid', tabindex: '0' });
    sheet = h('div', { class: 'db-scroll' }, g);
    g.addEventListener('click', onCellClick);
    g.addEventListener('contextmenu', (e) => { const tr = e.target.closest('.db-tr[data-row]'); if (!tr || editing) return; e.preventDefault(); e.stopPropagation(); rowMenu(src.row(tr.dataset.row), { x: e.clientX, y: e.clientY }); });
    g.addEventListener('keydown', onGridKey);
    g.addEventListener('copy', onCopy);
    g.addEventListener('paste', onPaste);
    g.addEventListener('focus', () => {
      if (!st.sel && g.matches(':focus-visible')) step(0, 0);
      else paintSel(false);
    });
    g.addEventListener('blur', () => { if (!editing) g.classList.remove('active'); });
  }

  function cell(row, f) {
    const can = src.can(row, f);
    const td = h('div', { class: `db-td k-${f.kind}${f.main ? ' main' : ''}${can || it.snap ? '' : ' off'}`, role: 'gridcell', 'data-f': f.id, title: can || f.readOnly ? null : 'This row\'s database has no such field' });
    fill(td, row, f);
    return td;
  }
  function fill(td, row, f) {
    td.replaceChildren(...valueView(f, row.v[f.id]));
    if (f.main) td.append(h('button', { class: 'db-open', tabindex: '-1', title: 'Open row (Shift+Enter)', 'aria-label': 'Open row', onclick: (e) => { e.stopPropagation(); open(row.id); } }, icon('maximize-2', 12)));
    if (f.main && row.note) td.classList.add('noted');
  }

  const cellAt = (s) => (s && grid ? grid.querySelector(`.db-tr[data-row="${CSS.escape(s.row)}"] > [data-f="${CSS.escape(s.field)}"]`) : null);
  function paintSel(scroll = true) {
    if (!grid) return;
    grid.querySelectorAll('.db-td.sel').forEach((x) => x.classList.remove('sel'));
    const el = cellAt(st.sel);
    grid.classList.toggle('active', !!el && (document.activeElement === grid || !!editing));
    if (!el) return;
    el.classList.add('sel');
    if (scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function onCellClick(e) {
    const td = e.target.closest('.db-td[data-f]');
    if (!td || editing || fixed) return;
    const id = td.parentElement.dataset.row;
    const f = src.fields.find((x) => x.id === td.dataset.f);
    const row = src.row(id);
    if (!f || !row) return;
    st.sel = { row: id, field: f.id };
    grid.focus({ preventScroll: true });
    paintSel(false);
    act(row, f, td, 'click', e);
  }

  /** Enter or a click on a cell. */
  function act(row, f, td, how, e = null) {
    if (!src.can(row, f)) return;
    if (f.kind === 'check' && how === 'click' && !(e && e.target.closest('.db-check'))) return; // only the box itself
    st.keep.add(row.id); // stays in sight while it's worked on, whatever the filters say
    if (!changeValue(td.getBoundingClientRect(), src, row, f)) startEdit(row.id, f, null, e);
  }

  /** Types in a cell. `text` replaces what's there. */
  function startEdit(id, f, text = null, click = null) {
    const row = src.row(id);
    const td = cellAt({ row: id, field: f.id });
    if (!row || !td || !src.can(row, f)) return;
    if (editing) editing.save();
    st.keep.add(id);
    st.sel = { row: id, field: f.id };
    const old = row.v[f.id];
    const start = f.kind === 'number' ? (old == null ? '' : String(old)) : String(old ?? '');
    const ta = h('textarea', { class: 'db-edit', rows: '1', dir: 'auto', spellcheck: String(f.kind === 'text'), 'aria-label': f.name || 'Cell' });
    ta.value = text == null ? start : text;
    td.classList.add('editing');
    td.replaceChildren(ta);
    let over = false;
    const finish = (keep) => {
      if (over) return;
      over = true;
      editing = null;
      const now = src.row(id);
      if (now) {
        let v = keep ? parseValue(f, ta.value) : old;
        if (keep && v === undefined) { toast(f.kind === 'number' ? 'That isn\'t a number.' : 'That doesn\'t fit this field.'); v = old; }
        const same = String(v ?? '') === String(old ?? '');
        if (!same || (own && String(now.v[f.id] ?? '') !== String(v ?? ''))) { down = true; src.set(now, f, v); down = false; dirty = true; }
        td.classList.remove('editing');
        fill(td, src.row(id) || now, f);
      }
      paintSel(false);
      setTimeout(flush);
    };
    editing = { save: () => finish(true), quit: () => finish(false) };
    if (f.kind !== 'number') ta.addEventListener('input', () => { const now = src.row(id); if (now) src.type(now, f, ta.value); });
    ta.addEventListener('blur', () => finish(true));
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); finish(false); grid.focus({ preventScroll: true }); flush(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (e.ctrlKey) { finish(true); open(id); return; } finish(true); after(0, 1); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true); after(e.shiftKey ? -1 : 1, 0); }
    });
    ta.addEventListener('paste', (e) => {
      const t = e.clipboardData && e.clipboardData.getData('text/plain');
      if (own && t && t.includes('\t')) { e.preventDefault(); e.stopPropagation(); finish(false); pasteAt({ row: id, field: f.id }, t); }
    });
    ta.focus({ preventScroll: true });
    if (text != null || !click) ta.setSelectionRange(ta.value.length, ta.value.length); else ta.select();
    paintSel(!click);
  }

  function after(dx, dy) { if (!grid) return; if (dirty) draw(); grid.focus({ preventScroll: true }); if (!step(dx, dy) && dy > 0) paintSel(); }

  /** Moves the selected cell. Sideways steps go on to the next row. False at the edge. */
  function step(dx, dy) {
    const list = rows().slice(0, st.shown);
    const fields = shownFields(src, view());
    if (!list.length) return false;
    let y = st.sel ? list.findIndex((r) => r.id === st.sel.row) : -1;
    let x = st.sel ? fields.findIndex((f) => f.id === st.sel.field) : -1;
    if (y < 0 || x < 0) { y = 0; x = 0; } else { x += dx; y += dy; }
    if (dx && x < 0 && y > 0) { x = fields.length - 1; y--; } else if (dx && x >= fields.length && y < list.length - 1) { x = 0; y++; }
    if (x < 0 || y < 0 || x >= fields.length || y >= list.length) return false;
    st.sel = { row: list[y].id, field: fields[x].id };
    paintSel();
    return true;
  }

  function onGridKey(e) {
    if (e.target !== grid) { if (e.key === 'Escape') { e.stopPropagation(); grid.focus({ preventScroll: true }); } return; }
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const row = st.sel && src.row(st.sel.row);
    const f = st.sel && src.fields.find((x) => x.id === st.sel.field);
    const used = () => { e.preventDefault(); e.stopPropagation(); };
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (move && !mod && !e.altKey) { used(); step(...(move[0] && row && ((move[0] < 0 && f === shownFields(src, view())[0]) || (move[0] > 0 && f === shownFields(src, view()).at(-1))) ? [0, 0] : move)); return; }
    if (e.key === 'Tab') { if (step(e.shiftKey ? -1 : 1, 0)) used(); return; }
    if (e.key === 'Escape') { if (st.sel) { used(); st.sel = null; paintSel(); } return; }
    if (!row || !f || fixed) return;
    if (e.key === 'Enter' && (mod || e.shiftKey)) { used(); open(row.id); return; }
    if (e.key === 'Enter' || e.key === 'F2') { used(); act(row, f, cellAt(st.sel), 'key'); return; }
    if (mod || e.altKey) return;
    if (e.key === ' ' && f.kind === 'check') { used(); act(row, f, cellAt(st.sel), 'key'); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { used(); if (src.can(row, f) && !isEmpty(f, row.v[f.id])) { st.keep.add(row.id); src.set(row, f, null); } return; }
    if (e.key.length === 1) {
      used();
      if (f.kind === 'text' || f.kind === 'number' || f.kind === 'url') startEdit(row.id, f, e.key === ' ' ? null : e.key);
      else if (hasOptions(f) && e.key !== ' ') { act(row, f, cellAt(st.sel), 'key'); const i = document.querySelector('.db-optpop input'); if (i) { i.value = e.key; i.dispatchEvent(new Event('input')); } }
    }
  }

  function onCopy(e) {
    if (e.target !== grid && document.activeElement !== grid) return;
    const row = st.sel && src.row(st.sel.row);
    const f = st.sel && src.fields.find((x) => x.id === st.sel.field);
    if (!row || !f) return;
    e.preventDefault();
    e.stopPropagation();
    e.clipboardData.setData('text/plain', f.kind === 'check' ? (row.v[f.id] ? 'Yes' : 'No') : f.kind === 'number' ? String(row.v[f.id] ?? '') : valueText(f, row.v[f.id], true));
  }
  async function onPaste(e) {
    if (document.activeElement !== grid || !st.sel || !e.clipboardData) return;
    e.preventDefault();
    e.stopPropagation();
    const files = [...e.clipboardData.files].filter((f) => /^image\//.test(f.type));
    const f = src.fields.find((x) => x.id === st.sel.field);
    if (files.length) {
      const id = st.sel.row;
      if (!f || f.kind !== 'image') { toast('Select an image cell to paste a picture into.'); return; }
      const img = await pickImage(files);
      if (img && src.row(id)) src.set(src.row(id), f, img);
      return;
    }
    const t = e.clipboardData.getData('text/plain');
    if (t) pasteAt(st.sel, t);
  }

  /** Pastes cells from a spreadsheet: values that don't fit are left out, new rows are added at the end. */
  function pasteAt(at, text) {
    const g = /[\t\n]/.test(text.trim()) ? parseTSV(text) : [[text.trim()]];
    const list = rows();
    const fields = shownFields(src, view());
    const y0 = list.findIndex((r) => r.id === at.row);
    const x0 = fields.findIndex((f) => f.id === at.field);
    if (y0 < 0 || x0 < 0) return;
    if (!own) {
      const row = src.row(at.row);
      const f = fields[x0];
      const v = src.can(row, f) ? parseValue(f, g[0][0], false) : undefined;
      if (v === undefined) toast('That doesn\'t fit this field.'); else src.set(row, f, v);
      return;
    }
    let lost = 0;
    const first = g[0].map((_, dx) => dayFirst(g.map((l) => l[dx])));
    g.slice(0, 1000).forEach((line, dy) => {
      let row = list[y0 + dy];
      if (!row) { row = { id: `r${Math.random().toString(36).slice(2, 10)}`, v: { ...valuesFromFilters(src, view()) }, at: Date.now() }; it.rows.push(row); }
      st.keep.add(row.id);
      line.forEach((s, dx) => {
        const f = fields[x0 + dx];
        if (!f) return;
        const v = parseValue(f, s, true, first[dx]);
        if (v === undefined) { lost++; return; }
        if (isEmpty(f, v)) delete row.v[f.id]; else row.v[f.id] = v;
      });
    });
    st.shown = Math.max(st.shown, y0 + g.length);
    src.changed();
    if (lost) toast(`${lost} ${lost === 1 ? 'value' : 'values'} didn't fit and ${lost === 1 ? 'was' : 'were'} left out.`);
  }

  function resizeField(e, f) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const td = e.currentTarget.parentElement;
    const zoom = td.getBoundingClientRect().width / td.offsetWidth || 1;
    const x0 = e.clientX;
    const w0 = td.offsetWidth;
    const v = view();
    let w = w0;
    document.body.classList.add('tbl-resizing');
    const mv = (ev) => {
      w = clamp(Math.round(w0 + (ev.clientX - x0) / zoom), 64, 800);
      grid.style.gridTemplateColumns = `28px ${shownFields(src, v).map((x) => `${x.id === f.id ? w : (!own && v.widths && v.widths[x.id]) || x.w}px`).join(' ')} minmax(32px, 1fr)`;
    };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('tbl-resizing');
      if (w === w0) return;
      if (own) f.w = w; else v.widths = { ...v.widths, [f.id]: w };
      src.changed();
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  }

  function rowDrag(e, row, handle, canMove) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (editing) editing.save();
    const r = handle.getBoundingClientRect();
    const menu = () => rowMenu(src.row(row.id), { x: r.left, y: r.bottom + 4, flipY: r.top });
    if (!canMove) { menu(); return; }
    const tr = handle.closest('.db-tr');
    let before; // undefined: nowhere, null: last
    const mark = h('div', { class: 'db-mark' });
    dragGhost(e, tr, {
      click: menu,
      cancel: () => mark.remove(),
      over: (ev) => {
        const all = [...grid.querySelectorAll('.db-tr[data-row]')];
        const next = all.find((x) => { const b = x.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
        before = next ? next.dataset.row : null;
        if (next) next.before(mark); else all[all.length - 1].after(mark);
      },
      drop: () => {
        mark.remove();
        if (before === undefined) return;
        // Last on screen isn't last in the database when rows are hidden.
        const all = rows();
        const last = all[Math.min(all.length, st.shown) - 1];
        if (before === null && last) { const i = it.rows.findIndex((x) => x.id === last.id); before = it.rows[i + 1] ? it.rows[i + 1].id : null; }
        src.move(row.id, before);
      },
    });
  }

  function sumMenu(el, v, f) {
    const now = v.sums && v.sums[f.id];
    openMenu(below(el), [{ label: 'None', active: !now, onClick: () => { if (v.sums) delete v.sums[f.id]; src.changed(); } },
      ...sumsFor(f.kind).map((s) => ({ label: SUMS[s], active: now === s, onClick: () => { v.sums = { ...v.sums, [f.id]: s }; src.changed(); } }))]);
  }

  // ---------- cards (Kanban and gallery) ----------

  function cardOf(row, v, skip = null, cover = null) {
    const name = rowName(src, row);
    const vals = shownFields(src, v).filter((f) => !f.main && f !== skip && f !== cover && f.kind !== 'image' && !isEmpty(f, row.v[f.id]))
      .map((f) => h('div', { class: `db-cv k-${f.kind}`, title: f.name }, f.kind === 'check' ? [...valueView(f, true), h('span', { class: 'db-note' }, f.name)] : valueView(f, row.v[f.id])));
    const el = h('div', { class: 'db-card', tabindex: '0', role: 'button', 'data-row': row.id, 'aria-label': name || 'Untitled' },
      cover ? h('div', { class: 'db-cover' }, row.v[cover.id] ? valueView(cover, row.v[cover.id], { big: true }) : icon('image', 20)) : null,
      h('div', { class: 'db-cardin' }, h('div', { class: `db-cn${name ? '' : ' none'}`, dir: 'auto' }, name || 'Untitled', row.note ? icon('file-text', 12) : null), vals));
    el.addEventListener('keydown', (e) => {
      if (e.target !== el) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(row.id); }
      else if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); src.remove(src.row(row.id)); }
    });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); rowMenu(src.row(row.id), { x: e.clientX, y: e.clientY }); });
    return el;
  }

  function kanbanView(v, list) {
    const f = groupField(src, v);
    if (!f) {
      return [h('div', { class: 'db-empty' }, h('div', {}, 'Kanban columns come from a status field.'), own ? h('button', { class: 'btn', onclick: () => {
        const s = newField('select', 'Status', { options: ['To do', 'Doing', 'Done'].map((n, i) => ({ ...newOption(n), color: ['gray', 'blue', 'green'][i] })) });
        it.fields.push(s);
        v.group = s.id;
        src.changed();
      } }, icon('plus', 14), 'Add a status') : null)];
    }
    const track = h('div', { class: 'db-scroll db-track' });
    for (const col of groupRows(src, v, list)) {
      const id = col.option ? col.option.id : null;
      const cards = h('div', { class: 'db-cards' }, col.rows.slice(0, st.shown).map((row) => {
        const el = cardOf(row, v, f);
        el.addEventListener('pointerdown', (e) => cardDrag(e, row, el, f, v, track));
        return el;
      }), col.rows.length > st.shown ? more(col.rows.length) : null);
      track.append(h('div', { class: 'db-col', 'data-col': id || '' },
        h('div', { class: 'db-colh' }, col.option ? chip(col.option) : h('span', { class: 'db-note' }, `No ${f.name.toLowerCase() || 'status'}`), h('span', { class: 'db-note' }, String(col.rows.length)),
          own && col.option ? iconBtn('ellipsis', 'Column options', (e) => columnPop(e.currentTarget, f, col.option), 'db-ghost-btn') : null),
        cards, h('button', { class: 'db-addcard', onclick: (e) => newRowHere(id ? { [f.id]: id } : {}, e.currentTarget) }, icon('plus', 14), 'New')));
    }
    if (own) track.append(h('button', { class: 'db-addcol', onclick: (e) => namePop(e.currentTarget, 'New column', '', (n) => { if (src.option(f, n)) src.changed(); }) }, icon('plus', 14), 'Column'));
    return [track];
  }

  function cardDrag(e, row, el, f, v, track) {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.stopPropagation();
    if (fixed) return;
    const canSet = src.can(row, f);
    const sorted = v.sort.length > 0 || !own;
    const mark = h('div', { class: 'db-mark' });
    let to = null;
    dragGhost(e, el, {
      scrollers: [track],
      click: () => open(row.id),
      cancel: () => { mark.remove(); track.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); },
      over: (ev) => {
        let best = null;
        for (const col of track.querySelectorAll('.db-col')) {
          const b = col.getBoundingClientRect();
          const d = ev.clientX < b.left ? b.left - ev.clientX : ev.clientX > b.right ? ev.clientX - b.right : 0;
          if (!best || d < best.d) best = { col, d };
        }
        track.querySelectorAll('.db-col').forEach((x) => x.classList.toggle('drop', canSet && x === best.col));
        const box2 = best.col.querySelector('.db-cards');
        const next = [...box2.querySelectorAll('.db-card')].find((x) => { const b = x.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
        to = { col: best.col.dataset.col || null, before: next ? next.dataset.row : null, last: !next && box2.querySelector('.db-card:last-of-type') };
        if (!sorted) { if (next) next.before(mark); else box2.append(mark); }
      },
      drop: () => {
        mark.remove();
        track.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
        if (!to) return;
        const now = src.row(row.id);
        if (!now) return;
        const was = now.v[f.id] || null;
        if (to.col !== was && !canSet) { toast('This row\'s database has no such field.'); return; }
        st.keep.add(row.id);
        if (sorted) { if (to.col !== was) src.set(now, f, to.col); return; }
        if (to.col) now.v[f.id] = to.col; else delete now.v[f.id];
        let before = to.before;
        if (!before && to.last && to.last.dataset.row !== row.id) { const i = it.rows.findIndex((x) => x.id === to.last.dataset.row); before = it.rows[i + 1] ? it.rows[i + 1].id : null; }
        if (before === row.id) src.changed(); else src.move(row.id, before);
      },
    });
  }

  function columnPop(el, f, o) {
    const name = h('input', { class: 'pop-input', value: o.name, maxlength: '80', 'aria-label': 'Column name' });
    const save = () => { const n = name.value.trim(); if (n && n !== o.name) { o.name = n; src.changed(); } };
    const at = f.options.indexOf(o);
    const mv = (n) => { f.options.splice(at, 1); f.options.splice(at + n, 0, o); close(); src.changed(); };
    const p = h('div', { class: 'popover db-pop', role: 'dialog', 'aria-label': 'Column' }, name, colorDots(o, () => src.changed()),
      at > 0 ? menuBtn('arrow-left', 'Move left', () => mv(-1)) : null, at < f.options.length - 1 ? menuBtn('arrow-right', 'Move right', () => mv(1)) : null,
      menuBtn('trash-2', 'Delete column', () => { close(); removeOption(it, f, o.id); src.changed(); }, null, 'danger'));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(); } });
    p.addEventListener('keydown', stop);
    const close = popover(el.getBoundingClientRect(), p, save);
    name.focus();
    name.select();
  }

  function galleryView(v, list) {
    const cover = src.fields.find((f) => f.id === v.cover && f.kind === 'image') || src.fields.find((f) => f.kind === 'image') || null;
    const g = h('div', { class: 'db-gallery' }, list.slice(0, st.shown).map((row) => {
      const el = cardOf(row, v, null, cover);
      el.addEventListener('click', (e) => { if (!e.target.closest('button') && !fixed) open(row.id); });
      return el;
    }), fixed ? null : h('button', { class: 'db-newcard', onclick: (e) => newRowHere({}, e.currentTarget) }, icon('plus', 16), 'New'));
    return [g, src.rows.length && !list.length ? nothing(list) : null, more(list.length)].filter(Boolean);
  }

  // ---------- views ----------

  function addView(kind) {
    const names = it.views.map((v) => v.name);
    let name = viewKind(kind).label;
    for (let i = 2; names.includes(name); i++) name = `${viewKind(kind).label} ${i}`;
    const v = newView(kind, name);
    it.views.push(v);
    it.view = v.id;
    viewChanged();
  }

  function viewMenu(el, v) {
    const at = it.views.indexOf(v);
    const mv = (n) => { it.views.splice(at, 1); it.views.splice(at + n, 0, v); src.changed(); };
    openMenu(below(el), [
      { label: 'Rename', icon: 'pencil', onClick: () => namePop(tabs.querySelector('.db-tab.on') || el, 'View name', v.name, (n) => { v.name = n.slice(0, 60); src.changed(); }) },
      { label: 'Show as', icon: viewKind(v.kind).icon, children: () => VIEW_KINDS.map((k) => ({ label: k.label, icon: k.icon, active: v.kind === k.key, onClick: () => { if (v.name === viewKind(v.kind).label) v.name = k.label; v.kind = k.key; viewChanged(); } })) },
      ...(v.kind === 'kanban' && src.fields.filter((f) => f.kind === 'select').length > 1 ? [{ label: 'Columns from', icon: 'circle-dot', children: () => src.fields.filter((f) => f.kind === 'select').map((f) => ({ label: f.name || 'Untitled', active: groupField(src, v) === f, onClick: () => { v.group = f.id; src.changed(); } })) }] : []),
      ...(v.kind === 'gallery' && src.fields.filter((f) => f.kind === 'image').length > 1 ? [{ label: 'Cover from', icon: 'image', children: () => src.fields.filter((f) => f.kind === 'image').map((f) => ({ label: f.name || 'Untitled', active: v.cover === f.id, onClick: () => { v.cover = f.id; src.changed(); } })) }] : []),
      { label: 'Duplicate', icon: 'copy', onClick: () => { const n = { ...JSON.parse(JSON.stringify(v)), id: newView(v.kind).id, name: `${v.name} copy`.slice(0, 60) }; it.views.splice(at + 1, 0, n); it.view = n.id; viewChanged(); } },
      ...(at > 0 ? [{ label: 'Move left', icon: 'arrow-left', onClick: () => mv(-1) }] : []),
      ...(at < it.views.length - 1 ? [{ label: 'Move right', icon: 'arrow-right', onClick: () => mv(1) }] : []),
      ...(it.views.length > 1 ? ['sep', { label: 'Delete view', icon: 'trash-2', danger: true, onClick: () => { it.views.splice(at, 1); it.view = it.views[Math.max(0, at - 1)].id; viewChanged(); } }] : []),
    ]);
  }

  /** Asks for a name in a small popover. */
  function namePop(el, label, value, onSave) {
    const input = h('input', { class: 'pop-input', value, placeholder: label, 'aria-label': label, maxlength: '80' });
    const btn = h('button', { class: 'btn primary' }, 'Save');
    const p = h('div', { class: 'popover db-pop', role: 'dialog', 'aria-label': label }, h('div', { class: 'pop-row' }, input, btn));
    const close = popover(el.getBoundingClientRect(), p);
    const save = () => { const n = input.value.trim(); close(false); if (n && n !== value) onSave(n); };
    btn.addEventListener('click', save);
    p.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); save(); } });
    input.focus();
    input.select();
  }

  // ---------- filter, sort and fields ----------

  const select = (options, value, onChange, label) => {
    const s = h('select', { class: 'tbl-op db-sel', 'aria-label': label }, options.map(([v, l]) => h('option', { value: v }, l)));
    s.value = value;
    s.addEventListener('change', () => onChange(s.value));
    return s;
  };
  const fieldChoices = () => src.fields.map((f) => [f.id, f.name || 'Untitled']);

  function filterPop(el, add = null) {
    const v = view();
    const p = h('div', { class: 'popover db-pop wide', role: 'dialog', 'aria-label': 'Filter' });
    p.addEventListener('keydown', stop);
    const blank = (field) => { const op = filterOps(field.kind)[0]; return { field: field.id, op, value: FILTERS[op][1] === 'option' ? (field.options[0] || {}).id : '' }; };
    if (add) v.filters.push(blank(add)); else if (!v.filters.length) v.filters.push(blank(src.fields.find((f) => f.kind === 'select') || src.fields[0]));
    const changed = () => viewChanged();
    function draw2(focusLast = false) {
      p.replaceChildren(h('div', { class: 'pop-title' }, 'Filter'),
        v.filters.length > 1 ? h('div', { class: 'db-any' }, 'Show rows that match', select([['', 'all of these'], ['1', 'any of these']], v.any ? '1' : '', (x) => { if (x) v.any = true; else delete v.any; changed(); }, 'Match')) : null,
        h('div', { class: 'tbl-conds' }, v.filters.map((f, i) => {
          const field = src.fields.find((x) => x.id === f.field) || src.fields[0];
          const need = FILTERS[f.op][1];
          let val = null;
          if (need === 'option') val = select([['', 'Choose…'], ...field.options.map((o) => [o.id, o.name])], f.value || '', (x) => { f.value = x; changed(); }, 'Value');
          else if (need) {
            val = h('input', { class: 'pop-input', type: need === 'date' ? 'date' : 'text', inputmode: need === 'number' ? 'decimal' : null, value: f.value || '', placeholder: need === 'number' ? '0' : 'Value', 'aria-label': 'Value' });
            val.addEventListener('input', () => { f.value = val.value; changed(); });
          }
          return h('div', { class: 'tbl-cond' },
            select(fieldChoices(), field.id, (x) => { Object.assign(f, blank(src.fields.find((y) => y.id === x))); changed(); draw2(); }, 'Field'),
            select(filterOps(field.kind).map((o) => [o, FILTERS[o][0]]), f.op, (x) => { const was = FILTERS[f.op][1]; f.op = x; if (FILTERS[x][1] !== was) f.value = ''; changed(); draw2(); }, 'Condition'),
            val, iconBtn('x', 'Remove filter', () => { v.filters.splice(i, 1); changed(); draw2(); }));
        })),
        h('button', { class: 'tbl-link', onclick: () => { v.filters.push(blank(src.fields[0])); changed(); draw2(true); } }, icon('plus', 14), 'Add a filter'));
      if (focusLast) { const last = p.querySelector('.tbl-cond:last-child select'); if (last) last.focus(); }
    }
    draw2();
    popover(el.getBoundingClientRect(), p);
    viewChanged();
    const first = p.querySelector('.tbl-cond:last-child .db-sel');
    if (first) first.focus({ preventScroll: true });
  }

  function sortPop(el) {
    const v = view();
    const p = h('div', { class: 'popover db-pop wide', role: 'dialog', 'aria-label': 'Sort' });
    p.addEventListener('keydown', stop);
    if (!v.sort.length) v.sort.push({ field: src.fields[0].id, dir: 1 });
    const words = (f) => (f.kind === 'number' ? ['Low to high', 'High to low'] : f.kind === 'date' ? ['Oldest first', 'Newest first'] : f.kind === 'select' ? ['In option order', 'Reversed'] : f.kind === 'check' ? ['Unchecked first', 'Checked first'] : ['A to Z', 'Z to A']);
    function draw2() {
      p.replaceChildren(h('div', { class: 'pop-title' }, 'Sort'), h('div', { class: 'tbl-conds' }, v.sort.map((s, i) => {
        const f = src.fields.find((x) => x.id === s.field) || src.fields[0];
        const [up, dn] = words(f);
        return h('div', { class: 'tbl-cond' }, select(fieldChoices(), f.id, (x) => { s.field = x; viewChanged(); draw2(); }, 'Field'),
          select([['1', up], ['-1', dn]], String(s.dir), (x) => { s.dir = +x; viewChanged(); }, 'Order'), iconBtn('x', 'Remove', () => { v.sort.splice(i, 1); viewChanged(); draw2(); }));
      })), v.sort.length < 5 ? h('button', { class: 'tbl-link', onclick: () => { const used = v.sort.map((s) => s.field); v.sort.push({ field: (src.fields.find((f) => !used.includes(f.id)) || src.fields[0]).id, dir: 1 }); viewChanged(); draw2(); } }, icon('plus', 14), 'Add a sort') : null);
    }
    draw2();
    popover(el.getBoundingClientRect(), p);
    viewChanged();
  }

  function fieldsPop(el) {
    const v = view();
    const p = h('div', { class: 'popover db-pop', role: 'dialog', 'aria-label': 'Fields' });
    p.addEventListener('keydown', stop);
    function draw2() {
      p.replaceChildren(h('div', { class: 'pop-title' }, 'Fields in this view'), h('div', { class: 'db-flist' }, src.fields.map((f) => {
        const hidden = !f.main && v.hidden.includes(f.id);
        return h('div', { class: `db-frow${hidden ? ' off' : ''}` }, icon(kindOf(f.kind).icon, 14), h('span', { dir: 'auto' }, f.name || 'Untitled'),
          own ? iconBtn('pencil', 'Edit field', (e) => fieldMenu(e.currentTarget, f)) : null,
          f.main ? null : iconBtn(hidden ? 'eye-off' : 'eye', hidden ? 'Show' : 'Hide', () => { v.hidden = hidden ? v.hidden.filter((x) => x !== f.id) : [...v.hidden, f.id]; src.changed(); draw2(); }));
      })), own && src.fields.length < MAX_FIELDS ? h('button', { class: 'tbl-link', onclick: () => addFieldPop(el.getBoundingClientRect()) }, icon('plus', 14), 'Add a field') : null);
    }
    draw2();
    popover(el.getBoundingClientRect(), p);
  }

  function addFieldPop(rect) {
    const name = h('input', { class: 'pop-input', placeholder: 'Field name', 'aria-label': 'Field name', maxlength: '80' });
    const make = (k) => {
      const f = newField(k.key, name.value.trim() || k.label);
      it.fields.push(f);
      close(false);
      src.changed();
      const sc = body.querySelector('.db-scroll');
      if (sc && view().kind === 'table') { sc.scrollLeft = sc.scrollWidth; st.x = sc.scrollLeft; }
    };
    const p = h('div', { class: 'popover db-pop', role: 'dialog', 'aria-label': 'Add a field' }, name, h('div', { class: 'db-kinds' }, FIELD_KINDS.map((k) => menuBtn(k.icon, k.label, () => make(k)))));
    p.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && e.target === name) { e.preventDefault(); make(FIELD_KINDS[0]); } });
    const close = popover(rect, p);
    name.focus({ preventScroll: true });
  }

  /** The menu of a field: name, kind and options for a database; sorting and filtering for both. */
  function fieldMenu(el, f0) {
    if (editing) editing.save();
    const v = view();
    const id = f0.id;
    const field = () => src.fields.find((x) => x.id === id);
    const p = h('div', { class: 'popover db-pop db-fmenu', role: 'dialog', 'aria-label': 'Field' });
    let saveName = () => {};
    const go = (page) => { saveName(); saveName = () => {}; p.replaceChildren(...page().filter(Boolean)); const i = p.querySelector('input'); if (i && page === main) { i.focus({ preventScroll: true }); i.select(); } };
    const back = (label) => h('div', { class: 'db-back' }, h('button', { class: 'ibtn', title: 'Back', 'aria-label': 'Back', onclick: () => go(main) }, icon('arrow-left', 15)), h('span', {}, label));
    const move = (n) => {
      const i = it.fields.findIndex((x) => x.id === id);
      const [x] = it.fields.splice(i, 1);
      it.fields.splice(i + n, 0, x);
      close(false);
      src.changed();
    };
    const kinds = () => [back('Kind'), ...FIELD_KINDS.map((k) => menuBtn(k.icon, k.label, () => {
      const lost = setFieldKind(it, id, k.key);
      src.changed();
      go(main);
      if (lost) toast(`${lost} ${lost === 1 ? 'value' : 'values'} didn't fit and ${lost === 1 ? 'was' : 'were'} cleared. Ctrl+Z brings ${lost === 1 ? 'it' : 'them'} back.`, 7000);
    }, field().kind === k.key ? h('span', { class: 'db-on' }, icon('check', 14)) : null))];
    const units = () => [back('Number format'), ...UNITS.map((u) => menuBtn(null, u === '' ? 'Plain number' : u === '%' ? 'Percent' : u, () => { if (u) field().unit = u; else delete field().unit; src.changed(); go(main); }, (field().unit || '') === u ? h('span', { class: 'db-on' }, icon('check', 14)) : null))];
    const options = () => {
      const f = field();
      const list = h('div', { class: 'db-flist' }, f.options.map((o, i) => {
        const n = h('input', { class: 'db-oname', value: o.name, 'aria-label': 'Option name', maxlength: '80' });
        n.addEventListener('change', () => { if (n.value.trim()) { o.name = n.value.trim(); src.changed(); } else n.value = o.name; });
        const dot = h('button', { class: `db-dot c-${o.color}`, title: 'Color', 'aria-label': 'Next color', onclick: () => { const cs = ['gray', 'yellow', 'pink', 'blue', 'green', 'purple']; o.color = cs[(cs.indexOf(o.color) + 1) % cs.length]; src.changed(); go(options); } });
        return h('div', { class: 'db-frow' }, dot, n, i > 0 ? iconBtn('arrow-up', 'Move up', () => { f.options.splice(i, 1); f.options.splice(i - 1, 0, o); src.changed(); go(options); }) : null,
          iconBtn('x', 'Delete option', () => { removeOption(it, f, o.id); src.changed(); go(options); }));
      }));
      const add = h('input', { class: 'pop-input', placeholder: 'Add an option', 'aria-label': 'Add an option', maxlength: '80' });
      add.addEventListener('keydown', (e) => { if (e.key !== 'Enter' || !add.value.trim()) return; e.preventDefault(); if (src.option(f, add.value.trim())) { src.changed(); go(options); p.querySelector('.pop-input').focus(); } });
      return [back('Options'), list, add];
    };
    const main = () => {
      const f = field();
      const i = it.fields ? it.fields.indexOf(f) : -1;
      let name = null;
      if (own) {
        name = h('input', { class: 'pop-input', value: f.name, placeholder: 'Field name', 'aria-label': 'Field name', maxlength: '80' });
        saveName = () => { const n = name.value.trim(); const now = field(); if (now && n && n !== now.name) { now.name = n; src.changed(); } };
        name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(); } });
      }
      const arrow = () => h('span', { class: 'menu-more' }, icon('chevron-right', 14));
      const sortBy = (dir) => { v.sort = [{ field: id, dir }]; close(false); viewChanged(); };
      return [name,
        own && !f.main ? menuBtn(kindOf(f.kind).icon, kindOf(f.kind).label, () => go(kinds), arrow()) : null,
        own && f.kind === 'number' ? menuBtn('hash', `Format: ${!f.unit ? 'plain' : f.unit === '%' ? 'percent' : f.unit}`, () => go(units), arrow()) : null,
        own && hasOptions(f) ? menuBtn('list', 'Edit options', () => go(options), arrow()) : null,
        own ? h('div', { class: 'menu-sep' }) : null,
        menuBtn('arrow-up', 'Sort ascending', () => sortBy(1)), menuBtn('arrow-down', 'Sort descending', () => sortBy(-1)),
        menuBtn('list-filter', 'Filter by this', () => { close(false); filterPop(tools.firstChild, f); }),
        f.main ? null : menuBtn('eye-off', 'Hide in this view', () => { close(false); v.hidden = [...v.hidden, id]; src.changed(); }),
        own && i > 1 ? menuBtn('arrow-left', 'Move left', () => move(-1)) : null,
        own && i > 0 && i < it.fields.length - 1 ? menuBtn('arrow-right', 'Move right', () => move(1)) : null,
        own && !f.main ? h('div', { class: 'menu-sep' }) : null,
        own && !f.main ? menuBtn('trash-2', 'Delete field', () => { saveName = () => {}; close(false); removeField(it, id); src.changed(); toast(`Deleted “${f.name}”. Ctrl+Z brings it back.`); }, null, 'danger') : null];
    };
    p.addEventListener('keydown', stop);
    const close = popover(el.getBoundingClientRect(), p, () => saveName());
    go(main);
  }

  // ---------- wiring ----------

  title.addEventListener('input', () => { it.title = title.value; c.change(); });
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); if (grid) { grid.focus({ preventScroll: true }); step(0, 0); } } });
  if (fixed) title.readOnly = true;

  // The views' own keys (arrows, Delete, typing) stay off in here. Ctrl shortcuts go through.
  box.addEventListener('keydown', (e) => { if (!(e.ctrlKey || e.metaKey) || ['a', 'c', 'x', 'v', 'd'].includes(e.key.toLowerCase())) e.stopPropagation(); });
  box.addEventListener('pointerdown', () => { down = true; }, true);
  box.addEventListener('click', () => { down = false; }, true); // it got through
  const release = () => { if (!down) return; setTimeout(() => { down = false; flush(); }); };
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  // Scrolling sideways in a wide table or Kanban, instead of panning the canvas.
  body.addEventListener('wheel', (e) => {
    const sc = body.querySelector('.db-scroll');
    if (!sc || e.ctrlKey || e.metaKey) return;
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    if (!dx || Math.abs(dx) < Math.abs(e.shiftKey ? 0 : e.deltaY) || sc.scrollWidth <= sc.clientWidth) return;
    e.stopPropagation();
    if (e.shiftKey && !e.deltaX) { e.preventDefault(); sc.scrollLeft += dx; }
  }, { passive: false });

  src.onChange(draw);
  // Dates say "Today" and "Tomorrow", so they change with the day.
  const offDay = on('day:changed', draw);

  box.cnFocus = () => {
    if (own && !it.title && grid && it.rows.length === 1) { startEdit(it.rows[0].id, src.fields[0]); return; }
    if (grid) { grid.focus({ preventScroll: true }); step(0, 0); } else title.focus({ preventScroll: true });
  };
  box.cnDestroy = () => {
    if (editing) editing.save();
    live = false;
    if (opened) closeRecord();
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', release, true);
    offDay();
    src.destroy();
  };

  draw();
  return box;
}
