// The chart builder: every type in its group on one side, the chart, its numbers
// and its settings on the other. Works on a copy, so closing it changes nothing.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { newItem } from '../model.js';
import { dialog } from './table-tools.js';
import { CHART_CATS, CHART_TYPES, chartType, sampleChart } from '../chart-types.js';
import { buildModel, defaultConfig, fitConfig, pickData, dataOf, syncChart, forgetData } from '../chart-data.js';
import { drawChart } from '../chart-draw.js';
import { boardSources, loadSource, partsOf, sourceName, sourceOf } from '../chart-source.js';
import { chartFields, patchChart, repaint, select } from '../chart-fields.js';
import { chartGrid } from '../chart-grid.js';
import { dayFirst, parseDay } from '../db-model.js';

const ICONS = { table: 'table', db: 'database', dblist: 'radio', request: 'send' };
const PARTS = ['kind', 'labelCol', 'ys', 'group', 'agg', 'nameCol', 'by', 'sort', 'goal', 'bins', 'title', 'palette', 'colors', 'plain', 'table', 'view', 'data'];
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

const thumbs = new Map(); // type key -> svg text. Colors are variables, so they follow the theme
function thumb(key) {
  if (!thumbs.has(key)) {
    let svg = '';
    try { svg = drawChart({ id: `thumb-${key}`, ...sampleChart(key), plain: true }, { width: 84, height: 54, bare: true }).svg; } catch (err) { console.error(err); }
    thumbs.set(key, svg);
  }
  const s = thumbs.get(key);
  return s ? s.cloneNode(true) : h('span');
}

/**
 * Opens the builder for a chart, or for a new one ({ source, view, config } to start from).
 * Resolves with the chart's settings, or null when it was closed.
 */
export async function openBuilder(it = null, { source = null, view = null, config = null } = {}) {
  const draft = it ? { id: `draft-${it.id}`, type: 'chart', ...Object.fromEntries(PARTS.filter((k) => k in it).map((k) => [k, copy(it[k])])) }
    : { id: `draft-${Date.now()}`, type: 'chart', ...sampleChart('bar') };
  let from = it ? sourceOf(it) : source; // the item it follows
  let fresh = !it && !source; // still the sample: another type brings its own
  let src = null; // all columns there are
  if (it && !draft.data && dataOf(it)) draft.data = copy(dataOf(it));
  // A request that wasn't sent yet has no rows here, so there's only what the chart kept.
  const load = async (t, v) => (await loadSource(t, v)) || copy(dataOf(draft)) || { cols: [], rows: [] };
  if (from) src = await load(from, it ? it.view : view);
  if (from && !it) { const c = config || defaultConfig(src); Object.assign(draft, { table: from.id, data: undefined }, c.error ? { kind: 'bar', labelCol: null, ys: [], agg: 'none', group: null } : c); if (view) draft.view = view; }
  if (from) draft.data = pickData(draft, src);
  const orphan = !!it && !!it.table && !from; // its table is gone: the last numbers become its own
  if (orphan) { draft.table = null; delete draft.view; }
  draft.data ||= { cols: [], rows: [] };

  const result = await dialog(it ? 'Edit chart' : 'New chart', 'chb', (close) => {
    let cat = 'all';
    let tab = it || source ? 'settings' : 'data';
    const own = () => !draft.table;
    const all = () => (own() ? draft.data : src);

    // ---------- the types ----------

    const find = h('input', { class: 'pop-input chb-find', type: 'search', placeholder: `Search ${CHART_TYPES.length} charts`, 'aria-label': 'Search charts' });
    const cats = h('div', { class: 'chb-cats', role: 'tablist', 'aria-label': 'Groups' });
    const list = h('div', { class: 'chb-types' });

    /** Types these numbers can't fill are dimmed. They can still be picked, and say what they need. */
    const fits = (key) => { if (fresh) return true; const c = { ...draft, ...fitConfig(key, draft, all()) }; return !buildModel(own() ? c : { ...c, data: pickData(c, src) }).error; };
    function drawTypes() {
      const q = find.value.trim().toLowerCase();
      cats.replaceChildren(...[{ key: 'all', label: 'All' }, ...CHART_CATS].map((c) => h('button', { class: c.key === cat ? 'on' : null, role: 'tab', 'aria-selected': String(c.key === cat), onclick: () => { cat = c.key; find.value = ''; drawTypes(); list.scrollTop = 0; } }, c.label)));
      const groups = CHART_CATS.filter((c) => q || cat === 'all' || c.key === cat).map((c) => {
        const types = CHART_TYPES.filter((t) => t.cat === c.key && (!q || `${t.label} ${t.desc} ${t.key} ${c.label}`.toLowerCase().includes(q)));
        if (!types.length) return null;
        return h('section', {}, h('div', { class: 'chb-g' }, icon(c.icon, 14), h('b', {}, c.label), h('span', {}, c.hint)),
          h('div', { class: 'chb-tiles' }, types.map((t) => {
            const ok = fits(t.key);
            return h('button', { class: `chb-t${t.key === draft.kind ? ' on' : ''}${ok ? '' : ' off'}`, 'data-kind': t.key, 'aria-pressed': String(t.key === draft.kind), title: ok ? t.desc : `${t.desc}. Needs other columns than these numbers have.`, onclick: () => pick(t.key) }, thumb(t.key), h('span', {}, t.label));
          })));
      }).filter(Boolean);
      list.replaceChildren(...(groups.length ? groups : [h('div', { class: 'chb-empty' }, 'No chart by that name.')]));
    }
    find.addEventListener('input', drawTypes);

    function pick(key) {
      if (fresh) {
        const { title, palette, plain } = draft;
        for (const k of PARTS) delete draft[k];
        Object.assign(draft, sampleChart(key));
        patchChart(draft, { title, palette, plain });
      } else change(fitConfig(key, draft, all(), { more: own() }), false);
      list.querySelectorAll('.chb-t').forEach((b) => { const on = b.dataset.kind === key; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      preview();
      drawPane();
    }

    // ---------- the chart ----------

    const stage = h('div', { class: 'chb-stage' });
    const about = h('div', { class: 'chb-about' });
    function preview() {
      const t = chartType(draft.kind);
      about.replaceChildren(h('b', {}, t.label), h('span', {}, t.desc));
      const { clientWidth: width, clientHeight: height } = stage;
      if (!width) return;
      try { stage.replaceChildren(drawChart(draft, { width, height }).svg); } catch (err) { console.error(err); stage.replaceChildren(h('div', { class: 'ch-fail' }, 'This chart couldn\'t be drawn.')); }
    }
    const ro = new ResizeObserver(() => preview());
    ro.observe(stage);

    function change(patch, redraw = true) {
      patchChart(draft, patch);
      if (!own()) draft.data = pickData(draft, src);
      preview();
      if (redraw) drawPane();
    }

    // ---------- numbers and settings ----------

    const pane = h('div', { class: 'chb-pane' });
    const tabs = h('div', { class: 'tt-seg', role: 'tablist' });
    let later = null;
    const typesSoon = () => { clearTimeout(later); later = setTimeout(drawTypes, 400); };

    /** Dates typed any usual way become the form the chart sorts by. */
    const tidy = (v, id) => {
      const t = chartType(draft.kind);
      const dated = t.dates ? (draft.ys || []).includes(id) : t.x === 'date' && draft.labelCol === id;
      const d = dated && v.trim() ? parseDay(v) : null;
      return d ? d.slice(0, 10) : null;
    };

    /** A pasted column of dates, all in the form the chart sorts by. */
    const tidyAll = (vals) => {
      const first = dayFirst(vals);
      const days = vals.map((v) => (v ? parseDay(v, first) : ''));
      return vals.some(Boolean) && days.every((d) => d !== null) ? days.map((d) => d.slice(0, 10)) : null;
    };

    function drawPane() {
      tabs.replaceChildren(...[['data', 'Numbers'], ['settings', 'Settings']].map(([k, l]) => h('button', { class: tab === k ? 'on' : null, role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; drawPane(); } }, l)));
      if (tab === 'settings') {
        pane.classList.remove('data');
        repaint(pane, [h('div', { class: 'chb-form' }, chartFields(draft, { src: all(), apply: change }))]);
        return;
      }
      pane.classList.add('data');
      const sources = boardSources(draft.table);
      const pickSource = select('Where the numbers come from', [{ key: '', label: 'Its own numbers' }, ...sources.map((s) => ({ key: s.id, label: sourceName(s) }))], draft.table || '', (id) => follow(sources.find((s) => s.id === id) || null));
      const parts = from && draft.table ? partsOf(from) : [];
      const answer = parts.length && from.type === 'request';
      const views = parts.length ? select('Rows', answer ? parts : [{ key: '', label: 'All rows' }, ...parts], draft.view || (answer ? parts[0].key : ''), async (v) => {
        if (v) draft.view = v; else delete draft.view;
        src = await load(from, draft.view);
        if (answer) { const c = defaultConfig(src); if (!c.error) { Object.assign(draft, { nameCol: undefined }, c); Object.assign(draft, fitConfig(chartType(draft.kind).key, draft, src)); } } // other columns
        change({});
        if (answer) drawTypes();
      }) : null;
      const head = h('div', { class: 'chb-src' }, icon(from && draft.table ? ICONS[from.type] : 'pencil', 15), pickSource, views,
        own() ? h('button', { class: 'btn', onclick: () => { fresh = false; draft.data.rows = []; draft.data.cols = [{ id: 'c1', name: 'Label', kind: 'text' }, { id: 'c2', name: 'Value', kind: 'text' }]; const { kind } = draft; Object.assign(draft, { labelCol: 'c1', ys: ['c2'], group: null }); delete draft.nameCol; if (kind) preview(); drawPane(); typesSoon(); } }, 'Start empty')
          : h('button', { class: 'btn', title: 'Copies the numbers into the chart, to change them here', onclick: () => { draft.data = copy(src); draft.data.rows.forEach((r) => r.forEach((v, i) => { if (Array.isArray(v)) r[i] = v.join(', '); })); draft.table = null; delete draft.view; from = null; change({}); } }, 'Edit a copy'));
      const grid = own()
        ? chartGrid({
          data: draft.data, tidy, tidyAll,
          onChange: (what) => {
            fresh = false;
            const ids = draft.data.cols.map((c) => c.id);
            if (draft.labelCol && !ids.includes(draft.labelCol)) draft.labelCol = null;
            draft.ys = (draft.ys || []).map((y) => (ids.includes(y) ? y : null)).filter((y, i) => y || chartType(draft.kind).roles);
            if (draft.group && !ids.includes(draft.group)) draft.group = null;
            // New columns are plotted at once where the type takes several.
            const t = chartType(draft.kind);
            if (what === 'shape' && !t.roles && !t.one && !draft.group && t.fam === 'cat') draft.ys = [...draft.ys, ...ids.filter((id) => !known.has(id) && id !== draft.labelCol && !draft.ys.includes(id))].slice(0, 8);
            else if (what === 'shape' && !buildable()) Object.assign(draft, fitConfig(draft.kind, draft, draft.data));
            ids.forEach((id) => known.add(id));
            preview();
            typesSoon();
          },
        })
        : chartGrid({ data: src, readOnly: true, max: 50 });
      const known = new Set(own() ? draft.data.cols.map((c) => c.id) : []);
      const buildable = () => !buildModel(draft).error;
      pane.replaceChildren(head, grid, h('div', { class: 'pop-hint chb-hint' }, own() ? 'Paste cells from Excel or Google Sheets into the first cell to fill it all at once.'
        : `${src.rows.length > 50 ? `The first 50 of ${src.rows.length} rows. ` : ''}${from.type === 'request' ? 'The chart follows this request. Send it again for new numbers.' : `The chart follows this ${from.type === 'table' ? 'table' : from.type === 'db' ? 'database' : 'live list'}. Change the numbers there.`}`));
    }

    async function follow(next) {
      if (!next) { draft.data = copy(all()); draft.table = null; delete draft.view; from = null; change({}); return; }
      src = await load(next);
      from = next;
      fresh = false;
      delete draft.view;
      const c = defaultConfig(src);
      Object.assign(draft, { table: next.id, nameCol: undefined }, c.error ? {} : c);
      const kept = c.error ? null : fitConfig(chartType(draft.kind).key, draft, src);
      if (kept) Object.assign(draft, kept);
      change({});
      drawTypes();
    }

    drawTypes();
    drawPane();
    requestAnimationFrame(() => { preview(); const on = list.querySelector('.chb-t.on'); if (on && draft.kind !== 'bar') list.scrollTop = on.offsetTop - list.offsetTop - 120; });

    const done = () => {
      ro.disconnect();
      clearTimeout(later);
      const out = Object.fromEntries(PARTS.map((k) => [k, draft[k]]));
      if (own()) out.data = { cols: draft.data.cols, rows: draft.data.rows.filter((r) => r.some((v) => v !== '' && v != null)) };
      close({ ...out, from });
    };
    return {
      nodes: [
        h('div', { class: 'chb-main' },
          h('div', { class: 'chb-side' }, find, cats, list),
          h('div', { class: 'chb-work' }, h('div', { class: 'chb-top' }, about, tabs), stage, pane)),
        h('div', { class: 'chb-foot' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: done }, it ? 'Save' : 'Add chart')),
      ],
      focus: find,
    };
  });
  forgetData(draft.id);
  if (!result) return null;
  const { from: src2, ...parts } = result;
  // A live list's numbers belong to other boards, so they aren't saved with this one.
  const away = src2 && src2.type === 'dblist' ? parts.data : null;
  if (away) delete parts.data;
  return { parts, away };
}

/** Puts what the builder gave into a chart. */
export function applyParts(it, { parts, away }) {
  for (const k of PARTS) if (parts[k] === undefined) delete it[k]; else it[k] = parts[k];
  if (!('table' in it)) it.table = null;
  if (away) syncChart(it, away, { away: true });
  return it;
}

export const chartFrom = (made) => applyParts(newItem('chart'), made);
