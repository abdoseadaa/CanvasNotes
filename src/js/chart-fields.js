// The settings of a chart as form rows. The quick panel beside a chart and the
// chart builder show the same ones.

import { h } from './dom.js';
import { AGGS, PALETTES, PERIODS, MAX_SERIES, isPie, profile, buildModel, fitConfig } from './chart-data.js';
import { chartType } from './chart-types.js';
import { seriesColor } from './chart-draw.js';

export function select(label, options, value, onChange) {
  const s = h('select', { class: 'ai-select', 'aria-label': label }, options.map((o) => h('option', { value: o.key }, o.label)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}
export const field = (label, ...kids) => h('div', { class: 'ch-field' }, h('div', { class: 'ch-label' }, label), ...kids);

const numField = (label, value, placeholder, onChange) => {
  const i = h('input', { class: 'pop-input', type: 'number', step: 'any', 'aria-label': label, placeholder, value: value ?? '' });
  i.addEventListener('change', () => onChange(i.value.trim() === '' || !Number.isFinite(+i.value) ? undefined : +i.value));
  return i;
};
const seg = (label, options, value, onChange) => h('div', { class: 'ch-seg', role: 'radiogroup', 'aria-label': label }, options.map((o) => h('button', {
  class: o.key === value ? 'on' : null, role: 'radio', 'aria-checked': String(o.key === value), 'aria-label': `${label}: ${o.label}`, onclick: () => onChange(o.key),
}, o.label)));

/** Settings that aren't there when they're at their default. */
const OPTIONAL = ['title', 'colors', 'plain', 'palette', 'by', 'sort', 'goal', 'bins', 'nameCol', 'view'];
export function patchChart(it, patch) {
  Object.assign(it, patch);
  for (const k of OPTIONAL) if (it[k] === undefined || it[k] === null) delete it[k];
}

/** Moves a chart to another type, keeping what still fits. */
export const kindPatch = (kind, it, src) => fitConfig(kind, it, src);

/**
 * Form rows for a chart. `src` is what it can use ({ cols, rows }); apply(patch, redraw)
 * takes the changes, and asks for the form again unless redraw is false.
 */
export function chartFields(it, { src, apply }) {
  const type = chartType(it.kind);
  const cols = profile(src);
  const model = buildModel(it);
  const ys = it.ys || [];
  const agg = it.agg || 'none';
  const count = agg === 'count' && type.agg !== false && !type.roles;
  const opt = (list) => list.map((k) => ({ key: k.id, label: k.name }));
  const isDate = (k) => k.kind === 'date' || k.iso;

  const title = h('input', { class: 'pop-input', 'aria-label': 'Title', maxlength: '160', placeholder: buildModel({ ...it, title: '' }).title, value: it.title || '' });
  title.addEventListener('input', () => apply({ title: title.value.trim() ? title.value : undefined }, false));
  const out = [field('Title', title)];

  // Labels. Ones that repeat are added up, or the chart would say "Paid" five times.
  const repeats = (id) => { const k = cols.find((q) => q.id === id); return !!k && type.agg !== false && k.distinct < k.filled; };
  if (type.x !== null) {
    const must = type.needX || type.x === 'num' || type.x === 'date';
    const list = type.x === 'num' ? cols.filter((k) => k.numeric || k.time || k.id === it.labelCol) : type.x === 'date' ? cols.filter((k) => isDate(k) || k.id === it.labelCol) : cols;
    const none = type.x === 'split' ? 'No groups' : must ? 'Choose a column' : 'Row numbers';
    const name = type.xName || (isPie(type.key) ? 'Parts' : 'Labels');
    out.push(field(name, select(name, [...(must && it.labelCol ? [] : [{ key: '', label: none }]), ...opt(list)], it.labelCol || '',
      (v) => apply({ labelCol: v || null, group: it.group === v ? null : it.group, ...(count && !v && type.fam !== 'num' ? { agg: 'none' } : {}), ...(agg === 'none' && repeats(v) ? { agg: 'sum' } : {}) }))));
    const x = cols.find((k) => k.id === it.labelCol);
    if (x && x.iso && type.fam === 'cat' && type.x !== 'date') {
      out.push(field('Group dates by', select('Group dates by', [{ key: '', label: 'Every date' }, ...PERIODS], it.by || '', (v) => apply({ by: v || undefined }))));
    }
  }

  // Values: named ones, a single one, or a tick for each
  const nums = cols.filter((k) => (type.dates ? isDate(k) : k.numeric) || ys.includes(k.id));
  if (type.roles) {
    type.roles.forEach((role, i) => {
      const may = i >= type.roles.length - (type.opt || 0);
      out.push(field(role, select(role, [...(ys[i] && !may ? [] : [{ key: '', label: may ? 'None' : 'Choose a column' }]), ...opt(nums)], ys[i] || '', (v) => {
        const next = type.roles.map((_, j) => ys[j] || null);
        const other = v ? next.indexOf(v) : -1;
        if (other >= 0) next[other] = next[i]; // swap, so no column is used twice
        next[i] = v || null;
        apply({ ys: next });
      })));
    });
  } else if (!count) {
    const single = type.one || (it.group && type.group);
    const name = type.yName || (type.fam === 'dist' ? 'Values' : 'Values');
    const used = ys.filter(Boolean);
    out.push(field(name, !nums.length
      ? h('div', { class: 'ch-none' }, 'No number columns')
      : single || (type.x === 'split' && it.labelCol)
        ? select(name, [...(used.length ? [] : [{ key: '', label: 'Choose a column' }]), ...opt(nums)], used[0] || '', (v) => apply({ ys: v ? [v] : [] }))
        : h('div', { class: 'ch-ticks' }, nums.map((k) => {
          const box = h('input', { type: 'checkbox', 'aria-label': k.name });
          box.checked = used.includes(k.id);
          box.disabled = !box.checked && used.length >= MAX_SERIES;
          box.addEventListener('change', () => {
            const next = new Set(used);
            if (box.checked) next.add(k.id); else next.delete(k.id);
            apply({ ys: cols.map((q) => q.id).filter((id) => next.has(id)) });
          });
          return h('label', { class: 'ch-tick' }, box, h('span', {}, k.name));
        }))));
  }
  if (type.group) {
    const name = type.groupName || 'Split by';
    out.push(field(name, select(name, [...(type.needGroup && it.group ? [] : [{ key: '', label: type.needGroup ? 'Choose a column' : 'Nothing' }]), ...opt(cols.filter((k) => k.id !== it.labelCol && !ys.includes(k.id)))], it.group || '',
      (v) => apply({ group: v || null, ...(v && type.agg !== false && agg === 'none' ? { agg: 'sum' } : {}) }))));
  }
  if (type.fam === 'xy') {
    out.push(field('Name points by', select('Name points by', [{ key: '', label: 'No names' }, ...opt(cols.filter((k) => !k.numeric || k.id === it.nameCol))], it.nameCol || '', (v) => apply({ nameCol: v || undefined }))));
  }

  // How the numbers are put together
  if (type.agg !== false) {
    const list = AGGS.filter((a) => (a.key !== 'none' || !(it.group && type.group)) && (a.key !== 'count' || (!type.roles && (it.labelCol || type.fam === 'num'))))
      .map((a) => (a.key === 'none' ? { ...a, label: type.fam === 'num' ? 'Last value' : it.by && it.labelCol ? 'Add up (default)' : a.label } : a));
    const name = type.fam === 'num' ? 'Number shown' : 'Rows with the same label';
    out.push(field(name, select(name, list, agg, (v) => apply({ agg: v }))));
  }
  if (type.sort) out.push(field('Order', seg('Order', [{ key: '', label: 'As it is' }, { key: 'desc', label: 'Largest' }, { key: 'asc', label: 'Smallest' }], it.sort || '', (v) => apply({ sort: v || undefined }))));
  if (type.goal) out.push(field('Goal', numField('Goal', it.goal, ['gauge', 'ring', 'progress'].includes(type.key) ? `Automatic${model.goal != null && it.goal == null ? `: ${model.goal}` : ''}` : 'None', (v) => apply({ goal: v }))));
  if (type.bins) out.push(field('Number of bars', numField('Number of bars', it.bins, `Automatic${model.bins && !it.bins ? `: ${model.bins.length}` : ''}`, (v) => apply({ bins: v && v >= 2 ? Math.min(60, Math.round(v)) : undefined }))));

  // Colors
  const palette = field('Colors', seg('Colors', PALETTES, it.palette || 'theme', (v) => apply({ palette: v === 'theme' ? undefined : v })));
  const entries = model.error ? [] : type.mono || ['heat', 'calendar', 'spark', 'range', 'band', 'funnel', 'pyramid', 'hist', 'box', 'violin', 'dots'].includes(type.key)
    ? [{ key: 'value', name: 'Color', slot: 0 }] : model.slices || [...model.series, ...(type.key === 'pareto' ? [{ key: 'run', name: 'Running share', slot: 1 }] : [])];
  if ((it.palette || 'theme') === 'theme' && entries.length) palette.append(h('div', { class: 'ch-colors' }, entries.map((s) => colorRow(it, s, apply))));
  if (entries.length > 1 && !type.lines) {
    const tick = h('input', { type: 'checkbox', 'aria-label': 'Patterns' });
    tick.checked = !it.plain;
    tick.addEventListener('change', () => apply({ plain: tick.checked ? undefined : true }));
    palette.append(h('label', { class: 'ch-tick' }, tick, h('span', {}, 'Patterns, so colors aren\'t the only difference')));
  }
  out.push(palette);
  if (model.error) out.push(h('div', { class: 'pop-err', role: 'alert' }, model.error));
  return out;
}

function colorRow(it, s, apply) {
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

/** Draws the form into `box` again without losing the reader's place in it. */
export function repaint(box, nodes) {
  const a = document.activeElement;
  const label = a && box.contains(a) ? a.getAttribute('aria-label') : null;
  const scroll = box.scrollTop;
  box.replaceChildren(...nodes.filter(Boolean));
  box.scrollTop = scroll;
  if (label) { const el = [...box.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === label); if (el) el.focus({ preventScroll: true }); }
}
