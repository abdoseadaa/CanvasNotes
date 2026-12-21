// Small popovers for tables: the filter editor and the formula help.

import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { FILTERS, filterOps } from './table-model.js';
import { FORMULA_HELP } from './formula.js';

/** Opens `body` next to rect. Returns close(). Closes on Escape and on a click outside. */
function popover(rect, label, body, onClose = () => {}) {
  const pop = h('div', { class: 'popover tbl-pop', role: 'dialog', 'aria-label': label }, body);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    document.removeEventListener('pointerdown', off, true);
    document.removeEventListener('keydown', key, true);
    pop.remove();
    onClose();
  };
  const off = (e) => { if (!pop.contains(e.target)) close(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  document.body.append(pop);
  const r = pop.getBoundingClientRect();
  const y = rect.bottom + 6 + r.height > innerHeight - 8 ? Math.max(8, rect.top - r.height - 6) : rect.bottom + 6;
  pop.style.left = `${Math.round(Math.max(8, Math.min(rect.left, innerWidth - r.width - 8)))}px`;
  pop.style.top = `${Math.round(y)}px`;
  setTimeout(() => { if (open) document.addEventListener('pointerdown', off, true); });
  document.addEventListener('keydown', key, true);
  return close;
}

/**
 * Edits the filters of one column. filters: [{ op, value }]; onChange(list) runs
 * on every edit, so the table filters as you type.
 */
export function openFilter({ rect, name, kind, filters, onChange, onClose }) {
  const ops = filterOps(kind);
  const list = filters.length ? filters.map((f) => ({ op: f.op, value: f.value })) : [{ op: ops[0], value: '' }];
  const box = h('div', { class: 'tbl-conds' });
  const emit = () => onChange(list.map((f) => ({ ...f })));
  let close = () => {};

  function draw(focusAt = -1) {
    box.replaceChildren(...list.map((f, i) => {
      const op = h('select', { class: 'tbl-op', 'aria-label': 'Condition' }, ops.map((o) => h('option', { value: o }, FILTERS[o][0])));
      op.value = f.op;
      const val = h('input', { class: 'pop-input', type: 'text', placeholder: 'Value', 'aria-label': 'Value', spellcheck: 'false' });
      val.value = f.value;
      val.hidden = !FILTERS[f.op][1];
      op.addEventListener('change', () => { f.op = op.value; val.hidden = !FILTERS[f.op][1]; emit(); if (!val.hidden) val.focus(); });
      val.addEventListener('input', () => { f.value = val.value; emit(); });
      val.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(); } });
      const del = iconBtn('x', 'Remove condition', () => { list.splice(i, 1); emit(); if (list.length) draw(); else close(); });
      if (i === focusAt) queueMicrotask(() => (val.hidden ? op : val).focus());
      return h('div', { class: 'tbl-cond' }, op, val, del);
    }));
  }

  const body = [
    h('div', { class: 'pop-title' }, `Filter ${name}`),
    box,
    kind === 'check' ? null : h('button', { class: 'tbl-link', onclick: () => { list.push({ op: ops[0], value: '' }); draw(list.length - 1); } }, icon('plus', 14), 'Add condition'),
    h('div', { class: 'pop-hint' }, 'Rows that don\'t match are hidden, not deleted.'),
  ];
  draw(list.length - 1);
  close = popover(rect, `Filter ${name}`, body, onClose);
  if (!filters.length) emit();
  return close;
}

export function openFormulaHelp(rect) {
  return popover(rect, 'Formulas', [
    h('div', { class: 'pop-title' }, 'Formulas'),
    h('dl', { class: 'tbl-help' }, FORMULA_HELP.map(([ex, what]) => [h('dt', {}, ex), h('dd', {}, what)])),
    h('div', { class: 'pop-hint' }, 'Start a cell with =. While you type a formula, click another cell to use it.'),
  ]);
}
