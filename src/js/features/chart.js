// Charts made from a table: the card both views show, its settings, "Make a
// chart" on tables and the AI action that suggests one.
//
// chart-data.js reads the table and computes the numbers; chart-draw.js draws
// them. The model only ever picks the type, columns and title.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerItemActions } from '../api.js';
import { toast } from '../ui.js';
import { newItem } from '../model.js';
import { registerAiAction, runAi, holdItems, place, undoToast } from '../ai-core.js';
import { heightGrip } from '../height-grip.js';
import { arrange } from '../arrange.js';
import {
  CHART_KINDS, AGGS, PALETTES, MAX_SERIES, isPie, readTable, profile, defaultConfig, validConfig, syncChart, buildModel,
} from '../chart-data.js';
import { drawChart, seriesColor } from '../chart-draw.js';

const MIN_H = 180;
const heightOf = (it) => Math.max(MIN_H, Math.min(1400, Math.round(+it.height) || 320));

const tableOf = (it, board = api.board()) => (board && it.table ? board.items.find((t) => t.id === it.table && t.type === 'table') : null) || null;

// ---------- following the table ----------

const live = new Set(); // refresh functions of the chart cards on screen

/** Brings every chart's copy of its data up to date. Runs inside the change that caused it, so both save and undo together. */
function syncBoard(board) {
  if (!board || !Array.isArray(board.items)) return;
  for (const it of board.items) {
    if (it.type !== 'chart') continue;
    const t = tableOf(it, board);
    if (t) { try { syncChart(it, t); } catch (err) { console.error(err); } }
  }
}

// ---------- the card ----------

export function chartWidget(it, c) {
  const t0 = tableOf(it);
  if (t0) syncChart(it, t0);
  const stage = h('div', { class: 'ch-stage', tabindex: '0' });
  const tip = h('div', { class: 'ch-tip', hidden: true });
  const gone = h('div', { class: 'ch-gone', hidden: true }, icon('unlink', 13), h('span', {}, 'The table is gone from this board. Showing its last data.'));
  const setBtn = iconBtn('sliders-horizontal', 'Chart settings', () => openSettings(it, c, box, setBtn, refresh));
  const box = h('div', { class: 'card chart' }, stage, gone, h('div', { class: 'ch-tools' }, setBtn), tip);

  let drawn = null;
  let key = '';
  let shown = -1;

  const size = () => ({ width: stage.clientWidth, height: stage.clientHeight });
  function refresh(force = false) {
    box.style.height = `${heightOf(it)}px`;
    const orphan = !!api.board() && !tableOf(it);
    gone.hidden = !orphan;
    const s = size();
    if (!s.width || !s.height) return;
    const k = JSON.stringify([s, it.kind, it.labelCol, it.ys, it.group, it.agg, it.title, it.palette, it.colors, it.plain, it.data]);
    if (!force && k === key) return;
    key = k;
    hide();
    try { drawn = drawChart(it, s); } catch (err) { console.error(err); drawn = null; }
    stage.replaceChildren(drawn ? drawn.svg : h('div', { class: 'ch-fail' }, 'This chart couldn\'t be drawn.'));
  }

  function hide() {
    if (shown < 0) return;
    shown = -1;
    tip.hidden = true;
    if (drawn) drawn.svg.querySelectorAll('.ch-over').forEach((g) => g.replaceChildren());
  }

  function show(i) {
    if (!drawn || i < 0 || i >= drawn.count) { hide(); return; }
    if (i === shown) return;
    hide();
    shown = i;
    const d = drawn.at(i);
    d.mark();
    tip.replaceChildren(...[
      d.title ? h('div', { class: 'ch-tip-t' }, d.title) : null,
      ...d.rows.map((r) => h('div', { class: 'ch-tip-r' },
        h('span', { class: 'ch-tip-k', style: { background: r.color || 'transparent' } }),
        h('span', { class: 'ch-tip-n' }, r.name),
        h('span', { class: 'ch-tip-v' }, r.value))),
    ].filter(Boolean));
    tip.hidden = false;
    // Beside the mark, on the side with more room.
    const w = tip.offsetWidth;
    const hh = tip.offsetHeight;
    const s = size();
    const left = d.x + 14 + w <= s.width ? d.x + 14 : Math.max(4, d.x - 14 - w);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(Math.max(4, Math.min(s.height - hh - 4, d.y - hh / 2)))}px`;
  }

  // The canvas may be zoomed, so turn screen pixels into the drawing's own.
  stage.addEventListener('pointermove', (e) => {
    if (!drawn || e.buttons) { hide(); return; }
    const r = stage.getBoundingClientRect();
    const k = stage.clientWidth / (r.width || 1);
    show(drawn.hit((e.clientX - r.left) * k, (e.clientY - r.top) * k));
  });
  stage.addEventListener('pointerleave', hide);
  stage.addEventListener('blur', hide);
  stage.addEventListener('keydown', (e) => {
    // In Space the arrow keys move a selected card, unless the chart was reached with Tab.
    if (!drawn || !drawn.count || e.ctrlKey || e.metaKey || e.altKey || !stage.matches(':focus-visible')) return;
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    show(shown < 0 ? (d > 0 ? 0 : drawn.count - 1) : (shown + d + drawn.count) % drawn.count);
  });
  box.addEventListener('dblclick', (e) => { if (!e.target.closest('.ch-tools, .h-grip')) openSettings(it, c, box, setBtn, refresh); });

  if (c.mode === 'tidy') box.append(heightGrip(it, c, { min: MIN_H, onSize: () => refresh() }));
  const ro = new ResizeObserver(() => refresh());
  ro.observe(stage);
  live.add(refresh);
  box.style.height = `${heightOf(it)}px`;
  box.cnLayout = () => refresh(); // Space calls this while resizing
  box.cnFocus = () => stage.focus({ preventScroll: true });
  box.cnDestroy = () => { ro.disconnect(); live.delete(refresh); if (settingsFor === box) closeSettings(); };
  return box;
}

// ---------- settings ----------

let settingsPop = null;
let settingsFor = null;
let settingsOff = () => {};

function closeSettings() {
  if (!settingsPop) return;
  settingsOff();
  settingsPop.remove();
  settingsPop = null;
  settingsFor = null;
}

function select(label, options, value, onChange) {
  const s = h('select', { class: 'ai-select', 'aria-label': label }, options.map((o) => h('option', { value: o.key }, o.label)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}
const field = (label, ...kids) => h('div', { class: 'ch-field' }, h('div', { class: 'ch-label' }, label), ...kids);

function openSettings(it, c, box, anchor, refresh) {
  if (settingsPop) { const same = settingsFor === box; closeSettings(); if (same) return; }
  const pop = h('div', { class: 'popover ch-set', role: 'dialog', 'aria-label': 'Chart settings' });
  settingsPop = pop;
  settingsFor = box;

  const apply = (patch, redraw = true) => {
    Object.assign(it, patch);
    for (const k of ['title', 'colors', 'plain', 'palette']) if (it[k] === undefined) delete it[k];
    const t = tableOf(it);
    if (t) syncChart(it, t);
    c.change();
    refresh();
    if (redraw) paint();
  };

  function setKind(kind, cols) {
    const patch = { kind };
    const numeric = (id) => { const col = cols.find((k) => k.id === id); return col && (col.numeric || col.time); };
    if (kind === 'scatter' && !numeric(it.labelCol)) {
      // The horizontal axis needs numbers too: take a free number column.
      const ys = it.ys || [];
      const free = cols.find((k) => k.numeric && !ys.includes(k.id));
      if (free) patch.labelCol = free.id;
      else if (ys.length > 1) { patch.labelCol = ys[0]; patch.ys = ys.slice(1); }
    }
    if (kind !== 'scatter' && it.kind === 'scatter') {
      const label = cols.find((k) => k.time) || cols.find((k) => !k.numeric && k.kind !== 'check' && k.filled);
      patch.labelCol = label ? label.id : null;
    }
    apply(patch);
  }

  function paint() {
    const focus = document.activeElement && pop.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    const scroll = pop.scrollTop;
    const t = tableOf(it);
    const src = t ? readTable(t) : (it.data || { cols: [], rows: [] });
    const cols = profile(src);
    const model = buildModel(it);
    const kind = model.kind;
    const count = it.agg === 'count' && kind !== 'scatter';
    const ys = it.ys || [];

    const title = h('input', { class: 'pop-input', 'aria-label': 'Title', maxlength: '160', placeholder: buildModel({ ...it, title: '' }).title, value: it.title || '' });
    title.addEventListener('input', () => apply({ title: title.value.trim() ? title.value : undefined }, false));

    const kinds = h('div', { class: 'ch-kinds', role: 'radiogroup', 'aria-label': 'Type' }, CHART_KINDS.map((k) => h('button', {
      class: `ch-kind${k.key === kind ? ' on' : ''}`, role: 'radio', 'aria-checked': String(k.key === kind), 'aria-label': k.label, title: k.label,
      onclick: () => setKind(k.key, cols),
    }, icon(k.icon, 17))));

    const colOpt = (list) => list.map((k) => ({ key: k.id, label: k.name }));
    const nums = cols.filter((k) => k.numeric || ys.includes(k.id));
    const xCols = kind === 'scatter' ? cols.filter((k) => k.numeric || k.time || k.id === it.labelCol) : cols;
    const x = field(kind === 'scatter' ? 'Horizontal axis' : isPie(kind) ? 'Slices' : 'Labels',
      select('Labels', [...(kind === 'scatter' && it.labelCol ? [] : [{ key: '', label: kind === 'scatter' ? 'Choose a column' : 'Row numbers' }]), ...colOpt(xCols)], it.labelCol || '',
        (v) => apply({ labelCol: v || null, group: it.group === v ? null : it.group, ...(count && !v ? { agg: 'none' } : {}) })));

    // One value column where only one makes sense, else a tick for each.
    const single = isPie(kind) || (it.group && !count);
    let values = null;
    if (!count) {
      values = field(kind === 'scatter' ? 'Vertical axis' : 'Values', !nums.length
        ? h('div', { class: 'ch-none' }, 'No number columns')
        : single
          ? select('Values', [...(ys.length ? [] : [{ key: '', label: 'Choose a column' }]), ...colOpt(nums)], ys[0] || '', (v) => apply({ ys: v ? [v] : [] }))
          : h('div', { class: 'ch-ticks' }, nums.map((k) => {
            const box2 = h('input', { type: 'checkbox', 'aria-label': k.name });
            box2.checked = ys.includes(k.id);
            box2.disabled = !box2.checked && ys.length >= MAX_SERIES;
            box2.addEventListener('change', () => {
              const next = new Set(ys);
              if (box2.checked) next.add(k.id); else next.delete(k.id);
              apply({ ys: cols.map((q) => q.id).filter((id) => next.has(id)) });
            });
            return h('label', { class: 'ch-tick' }, box2, h('span', {}, k.name));
          })));
    }
    const group = isPie(kind) ? null : field('Split by',
      select('Split by', [{ key: '', label: 'Nothing' }, ...colOpt(cols.filter((k) => k.id !== it.labelCol && !ys.includes(k.id)))], it.group || '',
        (v) => apply({ group: v || null, ...(v && kind !== 'scatter' && (it.agg || 'none') === 'none' ? { agg: 'sum' } : {}) })));
    const agg = kind === 'scatter' ? null : field('Rows with the same label',
      select('Rows with the same label', AGGS.filter((a) => (a.key !== 'none' || !it.group) && (a.key !== 'count' || it.labelCol)), it.agg || 'none', (v) => apply({ agg: v })));

    const palette = field('Colors', h('div', { class: 'ch-seg', role: 'radiogroup', 'aria-label': 'Colors' }, PALETTES.map((p) => {
      const cur = (it.palette || 'theme') === p.key;
      return h('button', {
        class: cur ? 'on' : null, role: 'radio', 'aria-checked': String(cur), 'aria-label': `${p.label} colors`,
        onclick: () => apply({ palette: p.key === 'theme' ? undefined : p.key }),
      }, p.label);
    })));
    const entries = model.error ? [] : model.slices || model.series;
    if ((it.palette || 'theme') === 'theme' && entries.length) palette.append(h('div', { class: 'ch-colors' }, entries.map((s) => colorRow(s))));
    if (entries.length > 1 && !['line', 'scatter'].includes(kind)) {
      const tick = h('input', { type: 'checkbox', 'aria-label': 'Patterns' });
      tick.checked = !it.plain;
      tick.addEventListener('change', () => apply({ plain: tick.checked ? undefined : true }));
      palette.append(h('label', { class: 'ch-tick' }, tick, h('span', {}, 'Patterns, so colors aren\'t the only difference')));
    }

    pop.replaceChildren(...[
      h('div', { class: 'ch-set-head' }, h('span', { class: 'pop-title' }, 'Chart'), iconBtn('x', 'Close', closeSettings)),
      kinds, field('Title', title), x, values, group, agg, palette,
      model.error ? h('div', { class: 'pop-err', role: 'alert' }, model.error) : null,
    ].filter(Boolean));
    pop.scrollTop = scroll;
    // Other types have more to set, so the panel may have grown past the window's edge.
    if (pop.isConnected) pop.style.top = `${Math.round(Math.max(8, Math.min(pop.offsetTop, innerHeight - pop.offsetHeight - 8)))}px`;
    if (focus) { const el = [...pop.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === focus); if (el) el.focus({ preventScroll: true }); }
  }

  function colorRow(s) {
    const dots = h('div', { class: 'ch-dots', hidden: true }, Array.from({ length: 8 }, (_, i) => h('button', {
      class: 'ch-dot', style: { background: `var(--chart-${i + 1})` }, title: `Color ${i + 1}`, 'aria-label': `Color ${i + 1} for ${s.name}`,
      onclick: () => {
        const colors = { ...(it.colors || {}) };
        if (i === s.slot) delete colors[s.key]; else colors[s.key] = i + 1;
        apply({ colors: Object.keys(colors).length ? colors : undefined });
      },
    })));
    return h('div', { class: 'ch-color' },
      h('button', { class: 'ch-color-b', 'aria-label': `Color of ${s.name}`, onclick: () => { dots.hidden = !dots.hidden; } },
        h('span', { class: 'ch-dot', style: { background: seriesColor(it, s.key, s.slot) } }), h('span', { class: 'ch-color-n' }, s.name)),
      dots);
  }

  paint();
  document.body.append(pop);
  // Beside the chart when there's room, else under the button.
  const b = box.getBoundingClientRect();
  const a = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const left = b.right + 10 + w <= innerWidth - 8 ? b.right + 10 : Math.max(8, Math.min(a.right - w, innerWidth - w - 8));
  const top = b.right + 10 + w <= innerWidth - 8 ? b.top : a.bottom + 6;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(Math.max(8, Math.min(top, innerHeight - Math.min(pop.offsetHeight, innerHeight - 16) - 8)))}px`;

  const away = (e) => { if (!pop.contains(e.target) && !box.querySelector('.ch-tools').contains(e.target)) closeSettings(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeSettings(); } };
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', esc, true);
  settingsOff = () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc, true); };
}

// ---------- making charts ----------

function addChart(table, props, done = 'Added a chart') {
  const board = api.board();
  if (!board || !board.items.includes(table)) return null;
  const it = newItem('chart', { table: table.id, ...props });
  syncChart(it, table);
  place(board, [it], { after: table });
  if (api.mode() === 'space') arrange([it], it.x, it.y, board.items); else it.auto = true;
  api.change();
  api.rerender();
  api.openBoard(board.id, { reveal: it.id });
  undoToast(done);
  return it;
}

/** A sensible chart without AI. */
function makeChart(table) {
  const cfg = defaultConfig(readTable(table));
  if (cfg.error) { toast(cfg.error); return null; }
  return addChart(table, cfg);
}

// ---------- AI: suggest a chart ----------

const SAMPLE_ROWS = 40;
const SAMPLE_COLS = 40;

/** Headers and a sample of rows. Columns go by short names (c1, c2...), so an answer can only point at real ones. */
function sampleText(src, cols) {
  const step = Math.max(1, Math.floor(src.rows.length / SAMPLE_ROWS));
  const rows = src.rows.filter((_, i) => i % step === 0).slice(0, SAMPLE_ROWS);
  return JSON.stringify({
    columns: cols.map((k, i) => ({
      id: `c${i + 1}`, name: k.name.slice(0, 80), holds: k.time ? 'dates or periods' : k.numeric ? 'numbers' : k.kind === 'check' ? 'checkboxes' : 'text', different_values: k.distinct,
    })),
    total_rows: src.rows.length,
    sample_rows: rows.map((r) => cols.map((k) => String(r[k.i] ?? '').slice(0, 60))),
  });
}

async function suggestChart(table) {
  const src = readTable(table);
  const cols = profile(src).slice(0, SAMPLE_COLS);
  if (!src.rows.length || !cols.some((k) => k.filled)) { toast('This table is empty. Fill in some rows first.'); return; }
  const held = holdItems([table]);
  const result = await runAi('chart', {
    text: sampleText(src, cols), options: { cols: cols.map((_, i) => `c${i + 1}`) }, label: 'Choosing a chart',
  });
  if (!result) return;
  const now = held();
  if (!now) return;
  const t = now.items[0];
  const ids = (t.cols || []).map((k) => k.id);
  const real = (alias) => { const k = cols[Number(String(alias).slice(1)) - 1]; return k ? k.id : null; };
  const picks = [];
  for (const s of result.charts) {
    const cfg = validConfig({ kind: s.kind, labelCol: real(s.x), ys: s.values.map(real), group: real(s.group), agg: s.agg }, ids);
    if (!cfg) continue;
    const it = newItem('chart', { table: t.id, ...cfg, ...(s.title ? { title: s.title } : {}) });
    syncChart(it, t);
    if (buildModel(it).error) continue; // e.g. a pie of negative numbers
    picks.push(it);
  }
  if (!picks.length) {
    toast('None of the suggestions fit this table.', 6000, { label: 'Make a chart', onClick: () => makeChart(t) });
    return;
  }
  pickSuggestion(picks, (it) => {
    const again = held();
    if (!again) return;
    const { id, x, y, w, type, table: _t, data, ...props } = it;
    addChart(again.items[0], props);
  });
}

/** Shows the suggested charts side by side; a click adds one. */
function pickSuggestion(items, onPick) {
  const close = () => { document.removeEventListener('keydown', key, true); back.remove(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const cards = items.map((it) => h('button', { class: 'ch-pick', onclick: () => { close(); onPick(it); } }, drawChart(it, { width: 300, height: 220 }).svg));
  const pop = h('div', { class: 'popover ch-suggest', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Suggested charts' },
    h('div', { class: 'ch-set-head' }, h('span', { class: 'pop-title' }, items.length > 1 ? 'Pick a chart' : 'Suggested chart'), iconBtn('x', 'Close', close)),
    h('div', { class: 'ch-picks' }, cards),
    h('div', { class: 'pop-hint' }, 'Click a chart to add it. AI picked the type and columns; the numbers come from your table.'));
  const back = h('div', { class: 'ch-back' }, pop);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', key, true);
  document.body.append(back);
  cards[0].focus();
}

// ---------- setup ----------

export function setup() {
  on('board:changed', (board) => { syncBoard(board); live.forEach((fn) => fn()); });
  on('view:rendered', () => closeSettings());

  const oneTable = (items) => items.length === 1 && items[0].type === 'table';
  registerItemActions((items) => (oneTable(items) ? [
    { heading: 'Chart' },
    { label: 'Make a chart', icon: 'chart-column', onClick: () => makeChart(items[0]) },
  ] : []));
  registerAiAction({
    key: 'chart', label: 'Suggest a chart', icon: 'chart-spline', order: 35, parts: false,
    when: oneTable, run: (items) => suggestChart(items[0]),
  });
}
