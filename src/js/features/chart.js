// Charts: the card both views show, its quick settings, "Make a chart" on tables
// and databases, and the AI action that suggests one. The builder, with every
// type and the chart's own numbers, is in chart-builder.js.
//
// chart-data.js computes the numbers; chart-draw.js draws them. chart-source.js
// finds the table or database a chart follows. AI only ever picks the type,
// columns and title.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand, registerInsert, registerItemActions } from '../api.js';
import { toast } from '../ui.js';
import { newItem } from '../model.js';
import { registerAiAction, runAi, holdItems, place, undoToast } from '../ai-core.js';
import { heightGrip } from '../height-grip.js';
import { arrange } from '../arrange.js';
import { profile, defaultConfig, validConfig, syncChart, buildModel, dataOf, forgetData } from '../chart-data.js';
import { drawChart } from '../chart-draw.js';
import { chartType } from '../chart-types.js';
import { chartFields, patchChart, repaint } from '../chart-fields.js';
import { follow, followList, isSource, readSource, loadSource, sourceOf } from '../chart-source.js';
import { dbHooks } from '../db.js';
import { applyParts, chartFrom, openBuilder } from './chart-builder.js';
import { again } from './request-data.js';

const MIN_H = 180;
const heightOf = (it) => Math.max(MIN_H, Math.min(1400, Math.round(typeof it.height === 'number' ? it.height : 0) || 320)); // others may write on a shared board, so it can be anything

// ---------- following the source ----------

const live = new Set(); // refresh functions of the chart cards on screen

/** Brings every chart's copy of its data up to date. Runs inside the change that caused it, so both save and undo together. */
function syncBoard(board) {
  if (!board || !Array.isArray(board.items)) return;
  for (const it of board.items) if (it.type === 'chart' && it.table) { try { follow(it, board); } catch (err) { console.error(err); } }
}

/** Charts of live lists, whose rows are on other boards. */
let listTimer = null;
function syncLists() {
  clearTimeout(listTimer);
  listTimer = setTimeout(async () => {
    const board = api.board();
    if (!board) return;
    const got = await Promise.all(board.items.filter((it) => it.type === 'chart' && it.table).map((it) => followList(it, board).catch((err) => { console.error(err); return false; })));
    if (got.some(Boolean)) live.forEach((fn) => fn());
  }, 250);
}

// ---------- the card ----------

export function chartWidget(it, c) {
  follow(it);
  if ((sourceOf(it) || {}).type === 'dblist') syncLists();
  const stage = h('div', { class: 'ch-stage', tabindex: '0' });
  const tip = h('div', { class: 'ch-tip', hidden: true });
  const gone = h('div', { class: 'ch-gone', hidden: true }, icon('unlink', 13), h('span', {}, 'What this chart followed is gone from this board. Showing its last numbers.'));
  const edit = () => { closeSettings(); editChart(it, c, refresh); };
  const setBtn = iconBtn('sliders-horizontal', 'Chart settings', () => openSettings(it, c, box, setBtn, refresh, edit));
  const box = h('div', { class: 'card chart' }, stage, gone, h('div', { class: 'ch-tools' }, ...((sourceOf(it) || {}).type === 'request' ? [iconBtn('refresh-cw', 'Send the request again', () => { const t = sourceOf(it); if (t) again(t); }, 'rq-again')] : []), iconBtn('chart-pie', 'Type and numbers', edit), setBtn), tip);

  let drawn = null;
  let key = '';
  let shown = -1;

  const size = () => ({ width: stage.clientWidth, height: stage.clientHeight });
  function refresh(force = false) {
    box.style.height = `${heightOf(it)}px`;
    const orphan = !!api.board() && !!it.table && !sourceOf(it);
    gone.hidden = !orphan;
    const s = size();
    if (!s.width || !s.height) return;
    const k = JSON.stringify([s, it.kind, it.labelCol, it.ys, it.group, it.agg, it.title, it.palette, it.colors, it.plain, it.by, it.sort, it.goal, it.bins, it.nameCol, dataOf(it)]);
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
  box.addEventListener('dblclick', (e) => { if (!e.target.closest('.ch-tools, .h-grip')) edit(); });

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

/** The builder for a chart that's on the board. */
async function editChart(it, c, refresh) {
  const made = await openBuilder(it);
  if (!made) return;
  applyParts(it, made);
  c.change();
  refresh(true);
}

function openSettings(it, c, box, anchor, refresh, edit) {
  if (settingsPop) { const same = settingsFor === box; closeSettings(); if (same) return; }
  const pop = h('div', { class: 'popover ch-set', role: 'dialog', 'aria-label': 'Chart settings' });
  settingsPop = pop;
  settingsFor = box;

  const apply = (patch, redraw = true) => {
    patchChart(it, patch);
    follow(it);
    if (far) syncChart(it, far, { away: true });
    c.change();
    refresh();
    if (redraw) paint();
  };
  // A live list's columns have to be fetched. Until then the ones in use are offered.
  let far = null;
  const t0 = sourceOf(it);
  if (t0 && t0.type === 'dblist') loadSource(t0, it.view).then((src) => { far = src; if (pop.isConnected) paint(); });

  function paint() {
    const t = sourceOf(it);
    const src = far || (t && readSource(t, it.view)) || dataOf(it) || { cols: [], rows: [] };
    const type = chartType(it.kind);
    repaint(pop, [
      h('div', { class: 'ch-set-head' }, h('span', { class: 'pop-title' }, 'Chart'), iconBtn('x', 'Close', closeSettings)),
      h('button', { class: 'ch-type', onclick: edit, 'aria-label': 'Change the type or the numbers' }, icon(type.icon, 17), h('span', {}, h('b', {}, type.label), h('small', {}, t ? 'Change type' : 'Change type or numbers')), icon('chevron-right', 15)),
      ...chartFields(it, { src, apply }),
    ]);
    // Other types have more to set, so the panel may have grown past the window's edge.
    if (pop.isConnected) pop.style.top = `${Math.round(Math.max(8, Math.min(pop.offsetTop, innerHeight - pop.offsetHeight - 8)))}px`;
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

/** Puts a chart after what it was made from. */
function put(source, it, done = 'Added a chart') {
  const board = api.board();
  if (!board || !board.items.includes(source)) return null;
  place(board, [it], { after: source });
  if (api.mode() === 'space') arrange([it], it.x, it.y, board.items); else it.auto = true;
  api.change();
  api.rerender();
  api.openBoard(board.id, { reveal: it.id });
  undoToast(done);
  return it;
}

function addChart(table, props) {
  const it = newItem('chart', { table: table.id, ...props });
  follow(it);
  return put(table, it);
}

/** Opens the builder on a table, database, live list or request. */
export async function makeChart(source, view = null) {
  const src = await loadSource(source, view);
  if (!src) { toast('Send the request first, so there are numbers to draw.', 5000); return; }
  const cfg = defaultConfig(src);
  if (cfg.error && source.type === 'table') { toast(cfg.error); return; }
  const made = await openBuilder(null, { source, view, config: cfg.error ? null : cfg });
  if (made) put(source, chartFrom(made));
}

/** A chart with its own numbers. */
const newChart = async () => { const made = await openBuilder(); return made ? chartFrom(made) : null; };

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
  const src = readSource(table);
  const cols = profile(src).slice(0, SAMPLE_COLS);
  if (!src.rows.length || !cols.some((k) => k.filled)) { toast('There are no rows yet. Fill in some rows first.'); return; }
  const held = holdItems([table]);
  const result = await runAi('chart', {
    text: sampleText(src, cols), options: { cols: cols.map((_, i) => `c${i + 1}`) }, label: 'Choosing a chart',
  });
  if (!result) return;
  const now = held();
  if (!now) return;
  const t = now.items[0];
  const ids = readSource(t).cols.map((k) => k.id);
  const real = (alias) => { const k = cols[Number(String(alias).slice(1)) - 1]; return k ? k.id : null; };
  const picks = [];
  for (const s of result.charts) {
    const cfg = validConfig({ kind: s.kind, labelCol: real(s.x), ys: s.values.map(real), group: real(s.group), agg: s.agg }, ids);
    if (!cfg) continue;
    const it = newItem('chart', { table: t.id, ...cfg, ...(s.title ? { title: s.title } : {}) });
    follow(it);
    if (buildModel(it).error) continue; // e.g. a pie of negative numbers
    picks.push(it);
  }
  if (!picks.length) {
    toast('None of the suggestions fit this data.', 6000, { label: 'Make a chart', onClick: () => makeChart(t) });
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
    h('div', { class: 'pop-hint' }, 'Click a chart to add it. AI picked the type and columns; the numbers come from your rows.'));
  const back = h('div', { class: 'ch-back' }, pop);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', key, true);
  document.body.append(back);
  cards[0].focus();
}

// ---------- setup ----------

export function setup() {
  on('board:changed', (board) => { syncBoard(board); live.forEach((fn) => fn()); if (board && board.items.some((it) => it.type === 'chart' && (sourceOf(it, board) || {}).type === 'dblist')) syncLists(); });
  on('db:edited', syncLists);
  window.cn.on('x:db:changed', syncLists);
  on('board:locked', () => forgetData());
  on('view:rendered', () => closeSettings());

  const oneTable = (items) => items.length === 1 && (items[0].type === 'table' || items[0].type === 'db');
  registerItemActions((items) => (items.length === 1 && isSource(items[0]) ? [
    { heading: 'Chart' },
    { label: 'Make a chart', icon: 'chart-column', onClick: () => makeChart(items[0]) },
  ] : []));
  dbHooks.chart = (it, view) => makeChart(it, view && (view.filters || []).length ? view.id : null);
  registerInsert({
    id: 'chart', label: 'Chart', icon: 'chart-column', kw: 'chart graph plot diagram bar column line pie donut area scatter funnel gauge timeline gantt treemap heatmap radar statistics numbers',
    run: async () => { const it = await newChart(); return it ? [it] : null; },
  });
  registerCommand({ id: 'chart.new', label: 'Add a chart', icon: 'chart-column', run: async () => { if (!api.board()) return; const it = await newChart(); if (it) api.insertItems([it]); } });
  registerAiAction({
    key: 'chart', label: 'Suggest a chart', icon: 'chart-spline', order: 35, parts: false,
    when: oneTable, run: (items) => suggestChart(items[0]),
  });
}
