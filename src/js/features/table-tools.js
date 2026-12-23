// Tools that fill tables: sample data (offline) and AI fill for a column.
// Both are in the column menu of a table; sample data is also in the "/" menu,
// the Space "More" menu and the command palette.

import { h, iconBtn, clamp } from '../dom.js';
import { icon } from '../icons.js';
import { api, registerCommand, registerInsert } from '../api.js';
import { toast } from '../ui.js';
import { newItem } from '../model.js';
import { tableColumnMenus } from '../table.js';
import {
  newCol, newRow, tableWidth, PAD_W, COL_W, KINDS, isHeader, toBool, cellStr, calcTable, shownRows, activeFilters,
} from '../table-model.js';
import { colLetters, sameName } from '../formula.js';
import { SAMPLE_COLUMNS, sampleRows, sampleParagraphs } from '../sample-data.js';
import { registerAiAction, runAi, ensureAi, aiEntries, holdItems, undoToast } from '../ai-core.js';

const MAX_ROWS = 200;
const PREVIEW = 6;

/** A dialog over the app. body(close) => { nodes, focus }. Resolves with what close(value) is given, or null. */
export function dialog(label, cls, body) {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const box = h('div', { class: `popover tt-dialog ${cls}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
    const back = h('div', { class: 'modal tt-back' }, box);
    let open = true;
    const close = (value = null) => {
      if (!open) return;
      open = false;
      document.removeEventListener('keydown', key, true);
      back.remove();
      if (value == null && before && before.isConnected) before.focus({ preventScroll: true });
      resolve(value);
    };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') { // stay inside
        const f = [...box.querySelectorAll('button, input, select, textarea')].filter((x) => !x.disabled && x.offsetParent);
        const at = f.indexOf(document.activeElement);
        const to = e.shiftKey ? (at <= 0 ? f.length - 1 : -1) : (at < 0 || at === f.length - 1 ? 0 : -1);
        if (to >= 0 && f[to]) { e.preventDefault(); f[to].focus(); }
      }
    };
    back.addEventListener('keydown', (e) => e.stopPropagation()); // the views' shortcuts stay off
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    const { nodes, focus } = body(close);
    box.append(h('div', { class: 'tt-head' }, h('div', { class: 'pop-title' }, label), iconBtn('x', 'Close', () => close())), ...nodes);
    document.body.append(back);
    document.addEventListener('keydown', key, true);
    if (focus) focus.focus();
  });
}

const checkRow = (label, checked, onChange) => {
  const input = h('input', { type: 'checkbox' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'tt-check' }, input, label);
};

function segmented(options, value, onChange) {
  const btns = options.map(([v, l]) => h('button', { class: v === value ? 'on' : null, 'aria-pressed': String(v === value) }, l));
  btns.forEach((b, i) => b.addEventListener('click', () => {
    btns.forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    onChange(options[i][0]);
  }));
  return h('div', { class: 'tt-seg' }, btns);
}

// ---------- sample data ----------

let last = { keys: ['name', 'email', 'phone', 'city'], count: 10, paragraphs: 2, tab: 'table' }; // as the dialog was left, this session
const newSeed = () => Math.random().toString(36).slice(2);

function sampleTable(keys, count, seed) {
  const defs = keys.map((k) => SAMPLE_COLUMNS.find((c) => c.key === k));
  const cols = defs.map((d) => newCol(d.w || COL_W, d.kind || 'text'));
  const rows = [newRow(cols, defs.map((d) => d.label)), ...sampleRows(keys, count, seed).map((vals) => newRow(cols, vals))];
  return newItem('table', { cols, rows, header: true, w: tableWidth({ cols }) + PAD_W });
}

function previewTable(labels, rows, total) {
  return [
    h('div', { class: 'tt-prev', tabindex: '-1' }, h('table', {},
      h('thead', {}, h('tr', {}, labels.map((l) => h('th', {}, l)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((v) => h('td', {}, typeof v === 'boolean' ? (v ? icon('square-check', 14) : icon('square', 14)) : v))))))),
    h('div', { class: 'tt-note' }, total > rows.length ? `First ${rows.length} of ${total} rows` : `${total} ${total === 1 ? 'row' : 'rows'}`),
  ];
}

/** Opens the dialog. Resolves with new items, or null. */
async function sampleDialog(mode) {
  const st = { ...last, keys: [...last.keys] };
  let seed = newSeed();
  return dialog('Sample data', 'tt-sample', (close) => {
    const insert = h('button', { class: 'btn primary' }, 'Insert');
    const pane = h('div', { class: 'tt-pane' });
    const preview = h('div', { class: 'tt-preview' });

    const valid = () => Number.isInteger(st.count) && st.count >= 1 && st.count <= MAX_ROWS;
    function drawPreview() {
      if (st.tab === 'text') {
        insert.disabled = false;
        preview.replaceChildren(h('div', { class: 'tt-text' }, sampleParagraphs(st.paragraphs, seed).map((p) => h('p', {}, p))));
        return;
      }
      insert.disabled = !st.keys.length || !valid();
      if (!st.keys.length) { preview.replaceChildren(h('div', { class: 'tt-empty' }, 'Pick at least one column.')); return; }
      if (!valid()) { preview.replaceChildren(h('div', { class: 'tt-empty' }, `Choose 1 to ${MAX_ROWS} rows.`)); return; }
      preview.replaceChildren(...previewTable(st.keys.map((k) => SAMPLE_COLUMNS.find((c) => c.key === k).label), sampleRows(st.keys, Math.min(PREVIEW, st.count), seed), st.count));
    }

    function drawPane() {
      if (st.tab === 'text') {
        pane.replaceChildren(h('div', { class: 'tt-line' }, h('span', {}, 'Paragraphs'),
          segmented([1, 2, 3, 4, 5].map((n) => [n, String(n)]), st.paragraphs, (n) => { st.paragraphs = n; drawPreview(); })));
      } else {
        const count = h('input', { class: 'pop-input tt-count', type: 'number', min: '1', max: String(MAX_ROWS), value: String(st.count), 'aria-label': 'Rows' });
        count.addEventListener('input', () => { st.count = count.value === '' ? NaN : Number(count.value); drawPreview(); });
        pane.replaceChildren(
          h('div', { class: 'tt-cols', role: 'group', 'aria-label': 'Columns' }, SAMPLE_COLUMNS.map((c) => {
            const b = h('button', { class: `tt-col${st.keys.includes(c.key) ? ' on' : ''}`, 'aria-pressed': String(st.keys.includes(c.key)) }, c.label);
            b.addEventListener('click', () => {
              const on = !st.keys.includes(c.key);
              st.keys = on ? [...st.keys, c.key] : st.keys.filter((k) => k !== c.key);
              b.classList.toggle('on', on);
              b.setAttribute('aria-pressed', String(on));
              drawPreview();
            });
            return b;
          })),
          h('div', { class: 'tt-line' }, h('span', {}, 'Rows'), count, h('span', { class: 'tt-note' }, `1 to ${MAX_ROWS}. Columns go in the order you pick them.`)));
      }
      drawPreview();
    }

    const submit = () => {
      if (insert.disabled) return;
      last = { ...st };
      if (st.tab === 'table') { close([sampleTable(st.keys, st.count, seed)]); return; }
      const paras = sampleParagraphs(st.paragraphs, seed);
      // On the canvas, separate blocks would land on top of each other.
      close(mode === 'space' ? [newItem('text', { text: paras.join('\n\n'), w: 480 })] : paras.map((text) => newItem('text', { text })));
    };
    insert.addEventListener('click', submit);
    drawPane();
    return {
      nodes: [
        segmented([['table', 'Table'], ['text', 'Placeholder text']], st.tab, (v) => { st.tab = v; drawPane(); }),
        pane, preview,
        h('div', { class: 'tt-foot' },
          h('button', { class: 'btn', onclick: () => { seed = newSeed(); drawPreview(); } }, icon('shuffle', 15), 'Shuffle'),
          h('span', { class: 'tt-gap' }), h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), insert),
      ],
      focus: insert,
    };
  });
}

// ---------- helpers for an existing column ----------

/** The live table and column, or null if they're gone (after an undo, say). */
function liveColumn(itId, colId) {
  const board = api.board();
  const it = board && board.items.find((x) => x.id === itId && x.type === 'table');
  const col = it && it.cols.find((c) => c.id === colId);
  return col ? { it, col } : null;
}
const bodyOf = (it) => it.rows.filter((_r, i) => !isHeader(it, i));
const columnName = (it, col) => (it.header && cellStr(it.rows[0].cells[col.id]).trim()) || `Column ${colLetters(it.cols.indexOf(col))}`;
/** Nothing in this cell yet. A checkbox counts as empty while it isn't ticked. */
const isBlank = (calc, r, col) => (col.kind === 'check' ? !toBool(r.cells[col.id]) : !cellStr(r.cells[col.id]).trim() && !calc.text(r, col).trim());

/** Names already in a table's rows, so emails can match them. */
function knownNames(it, skip) {
  const calc = calcTable(it);
  const find = (re) => it.cols.find((c) => c !== skip && c.kind === 'text' && re.test(columnName(it, c)));
  const first = find(/^(first|given)[ _-]?name$/i);
  const lastC = find(/^(last|family)[ _-]?name$|^surname$/i);
  const full = find(/^((full|contact|customer|client|employee)[ _-]?)?name$|^(person|contact|customer|client|employee)$/i);
  if (!first && !lastC && !full) return () => null;
  return (r) => {
    let f = first ? calc.text(r, first).trim() : '';
    let l = lastC ? calc.text(r, lastC).trim() : '';
    if (!f && !l && full) { const w = calc.text(r, full).trim().split(/\s+/); f = w[0] || ''; l = w.length > 1 ? w[w.length - 1] : ''; }
    return f || l ? { first: f, last: l } : null;
  };
}

/** Writes sample data into a column of a table. */
async function sampleColumn(itId, colId) {
  const live = liveColumn(itId, colId);
  if (!live) return;
  const { it, col } = live;
  const rows = shownRows(it).filter((r) => r !== it.rows[0] || !it.header);
  const calc = calcTable(it);
  const blanks = rows.filter((r) => isBlank(calc, r, col));
  if (!rows.length) { toast('There are no rows to fill.'); return; }
  const names = knownNames(it, col);
  let seed = newSeed();
  const guess = SAMPLE_COLUMNS.find((c) => sameName(c.label, columnName(it, col))) || SAMPLE_COLUMNS.find((c) => (c.kind || 'text') === col.kind) || SAMPLE_COLUMNS[0];
  const st = { key: guess.key, replace: !blanks.length };
  const target = () => (st.replace ? rows : blanks);
  const make = (n) => sampleRows([st.key], n, seed, (i) => names(target()[i])).map((r) => r[0]);
  const ok = await dialog(`Fill ${columnName(it, col)}`, 'tt-fill', (close) => {
    const go = h('button', { class: 'btn primary', onclick: () => close(true) }, 'Fill');
    const preview = h('div', { class: 'tt-preview' });
    const draw = () => {
      const n = target().length;
      go.disabled = !n;
      preview.replaceChildren(...(n ? previewTable([columnName(it, col)], make(Math.min(PREVIEW, n)).map((v) => [v]), n)
        : [h('div', { class: 'tt-empty' }, 'Every row already has a value.')]));
    };
    const sel = h('select', { class: 'tt-select', 'aria-label': 'Kind of data' }, SAMPLE_COLUMNS.map((c) => h('option', { value: c.key }, c.label)));
    sel.value = st.key;
    sel.addEventListener('change', () => { st.key = sel.value; draw(); });
    draw();
    return {
      nodes: [h('div', { class: 'tt-line' }, h('span', {}, 'Fill with'), sel),
        checkRow('Replace existing values', st.replace, (v) => { st.replace = v; draw(); }), preview,
        h('div', { class: 'tt-foot' }, h('button', { class: 'btn', onclick: () => { seed = newSeed(); draw(); } }, icon('shuffle', 15), 'Shuffle'),
          h('span', { class: 'tt-gap' }), h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), go)],
      focus: sel,
    };
  });
  if (!ok || !liveColumn(itId, colId)) return;
  const values = make(target().length);
  target().forEach((r, i) => { r.cells[col.id] = toCell(col, values[i]); });
  api.change();
  api.rerender();
  undoToast(`Filled ${values.length} ${values.length === 1 ? 'row' : 'rows'}`);
}

const toCell = (col, v) => (col.kind === 'check' ? toBool(v) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v);

// ---------- AI fill ----------

const BATCH_ROWS = 40;
const BATCH_CHARS = 14000;
const MAX_CELL = 600;

/** A short column name from what the user asked for. */
function nameFrom(prompt) {
  const t = prompt.replace(/\s+/g, ' ').trim();
  const m = /^[^?.:;(]{2,40}\??/.exec(t);
  const s = (m ? m[0] : t.slice(0, 40)).trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'New column';
}

function aiFillDialog(it, colId) {
  const calc = calcTable(it);
  const body = bodyOf(it);
  const shown = new Set(shownRows(it, calc));
  const filtered = activeFilters(it).length > 0 && body.some((r) => !shown.has(r));
  const st = { col: colId || '', name: '', kind: 'text', prompt: '', replace: false, onlyShown: filtered };
  return dialog('Fill a column with AI', 'tt-ai', (close) => {
    const prompt = h('textarea', { class: 'tt-prompt', rows: 3, maxlength: 1000, placeholder: 'Category, or: Is this urgent? yes or no', 'aria-label': 'What to fill in' });
    const name = h('input', { class: 'pop-input', type: 'text', maxlength: 100, placeholder: 'From the description', 'aria-label': 'Column name' });
    const kind = h('select', { class: 'tt-select', 'aria-label': 'Column type' }, [['text', 'Text'], ['number', 'Number'], ['check', 'Checkbox']].map(([v, l]) => h('option', { value: v }, l)));
    const col = h('select', { class: 'tt-select', 'aria-label': 'Column' }, h('option', { value: '' }, 'New column'),
      it.cols.map((c) => h('option', { value: c.id }, columnName(it, c))));
    col.value = st.col;
    const go = h('button', { class: 'btn primary' }, icon('sparkles', 15), 'Fill');
    const info = h('div', { class: 'tt-note' });
    const newOnly = [
      h('div', { class: 'tt-line' }, h('span', {}, 'Name'), name),
      h('div', { class: 'tt-line' }, h('span', {}, 'Type'), kind),
    ];
    const replace = checkRow('Replace existing values', false, (v) => { st.replace = v; draw(); });
    if (!it.header) newOnly[0].hidden = true;

    const rows = () => {
      const target = it.cols.find((c) => c.id === st.col);
      return body.filter((r) => (!st.onlyShown || shown.has(r)) && (!target || st.replace || isBlank(calc, r, target)))
        .filter((r) => it.cols.some((c) => c !== target && c.kind !== 'check' && calc.text(r, c).trim()));
    };
    const draw = () => {
      const n = rows().length;
      newOnly.forEach((x, i) => { x.hidden = !!st.col || (i === 0 && !it.header); });
      replace.hidden = !st.col;
      go.disabled = !n || !(st.prompt.trim() || st.col);
      info.textContent = n ? `${n} ${n === 1 ? 'row' : 'rows'} to fill, from the other cells in each row.`
        : st.col && !st.replace ? 'Every row already has a value.' : 'There are no rows with anything to go on.';
    };
    col.addEventListener('change', () => { st.col = col.value; draw(); });
    kind.addEventListener('change', () => { st.kind = kind.value; });
    name.addEventListener('input', () => { st.name = name.value; });
    prompt.addEventListener('input', () => { st.prompt = prompt.value; draw(); });
    const submit = () => { if (!go.disabled) close({ ...st, rows: rows().map((r) => r.id) }); };
    go.addEventListener('click', submit);
    for (const el of [prompt, name]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    draw();
    return {
      nodes: [prompt, h('div', { class: 'tt-line' }, h('span', {}, 'Column'), col), ...newOnly, replace,
        filtered ? checkRow('Only the rows in view', true, (v) => { st.onlyShown = v; draw(); }) : null, info,
        h('div', { class: 'tt-foot' }, h('span', { class: 'tt-gap' }), h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), go)].filter(Boolean),
      focus: prompt,
    };
  });
}

/** The busy pill with progress and a way to stop. */
function progressPill(onStop) {
  const text = h('span', {}, 'Filling column…');
  const el = h('div', { class: 'ai-busy', role: 'status' }, h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), text,
    h('button', { class: 'tt-stop', onclick: () => { text.textContent = 'Stopping…'; onStop(); } }, 'Stop'));
  document.body.append(el);
  return { set: (t) => { text.textContent = t; }, close: () => el.remove() };
}

/** Rows as the task wants them, in batches small enough for one answer. */
function batches(it, rowIds, targetId) {
  const calc = calcTable(it);
  const others = it.cols.filter((c) => c.id !== targetId);
  const names = new Map();
  for (const c of others) {
    let n = columnName(it, c);
    if ([...names.values()].includes(n)) n = `${n} (${colLetters(it.cols.indexOf(c))})`;
    names.set(c, n);
  }
  const wanted = new Set(rowIds);
  const out = [];
  let size = 0;
  for (const r of it.rows) {
    if (!wanted.has(r.id)) continue;
    const cells = {};
    for (const c of others) {
      const v = c.kind === 'check' ? (toBool(r.cells[c.id]) ? 'yes' : 'no') : calc.text(r, c).trim().slice(0, MAX_CELL);
      if (v) cells[names.get(c)] = v;
    }
    const len = JSON.stringify(cells).length;
    if (!out.length || out[out.length - 1].length >= BATCH_ROWS || size + len > BATCH_CHARS) { out.push([]); size = 0; }
    out[out.length - 1].push({ rowId: r.id, cells });
    size += len;
  }
  return out;
}

async function aiFill(item, colId = null) {
  if (!(await ensureAi())) return;
  const live = api.board() && api.board().items.find((x) => x.id === item.id);
  if (!live) return;
  const want = await aiFillDialog(live, colId);
  if (!want || !want.rows.length) return;
  const held = holdItems([live]);
  const target = live.cols.find((c) => c.id === want.col) || null;
  const kind = target ? target.kind : KINDS.includes(want.kind) ? want.kind : 'text';
  const name = target ? columnName(live, target) : (want.name.trim() || nameFrom(want.prompt));
  const values = new Map(); // row id -> value
  const seen = new Set();
  if (target && kind === 'text') { const calc = calcTable(live); bodyOf(live).forEach((r) => { const t = calc.text(r, target).trim(); if (t && t.length <= 40) seen.add(t); }); }
  let stopped = false;
  let failed = false;
  const pill = progressPill(() => { stopped = true; });

  /** Asks for one batch; ids are short numbers, matched back to rows here. */
  const ask = async (rows) => {
    const res = await runAi('fillcolumn', {
      text: JSON.stringify(rows.map((r, i) => ({ id: String(i + 1), cells: r.cells }))),
      options: { name, prompt: want.prompt.trim() || name, kind, seen: kind === 'text' ? [...seen].slice(0, 30) : [] }, quiet: true,
    });
    if (!res) return false;
    for (const { id, value } of res.rows) {
      values.set(rows[Number(id) - 1].rowId, value);
      if (value && value.length <= 40 && seen.size < 30) seen.add(value);
    }
    return true;
  };

  try {
    let done = 0;
    for (const rows of batches(live, want.rows, want.col)) {
      if (stopped || failed) break;
      if (want.rows.length > BATCH_ROWS) pill.set(`Filling column… ${done} of ${want.rows.length} rows`);
      failed = !(await ask(rows));
      const missing = rows.filter((r) => !values.has(r.rowId));
      // Rows the model left out get one more try.
      if (!failed && missing.length && !stopped) failed = !(await ask(missing));
      done += rows.length;
    }
  } finally { pill.close(); }

  const got = [...values].filter(([, v]) => v);
  if (!got.length) { if (!failed) toast(stopped ? 'Stopped. Nothing was filled.' : 'AI found nothing to fill in.'); return; }
  const now = held();
  if (!now) return;
  const it = now.items[0];
  let col = target && it.cols.find((c) => c.id === target.id);
  if (target && !col) { toast('That column is gone, so the result was not added.'); return; }
  if (!col) {
    col = newCol(clamp(Math.round(Math.max(name.length, ...got.map(([, v]) => v.length)) * 7.4 + 24), 96, 260), kind);
    it.cols.push(col); // at the end, so no reference moves
    it.rows.forEach((r, i) => { r.cells[col.id] = isHeader(it, i) ? name : kind === 'check' ? false : ''; });
  }
  const calc = calcTable(it);
  let n = 0;
  const byId = new Map(got);
  bodyOf(it).forEach((r) => {
    if (!byId.has(r.id)) return;
    if (target && !want.replace && !isBlank(calc, r, col)) return; // filled in by hand meanwhile
    // An answer is text: it must not turn into a formula.
    r.cells[col.id] = toCell(col, byId.get(r.id).replace(/^[=\s]+/, ''));
    n++;
  });
  if (!n) { toast('Those rows are gone or already filled, so nothing was added.'); return; }
  api.change();
  api.rerender();
  const left = want.rows.length - n;
  undoToast(left > 0 ? `Filled ${n} of ${want.rows.length} rows. ${left} left empty` : `Filled ${n} ${n === 1 ? 'row' : 'rows'}`);
}

// ---------- setup ----------

export function setup() {
  registerInsert({ id: 'sample', label: 'Sample data', icon: 'dices', kw: 'random fake dummy test lorem ipsum placeholder text names emails table', run: ({ mode }) => sampleDialog(mode) });
  registerCommand({
    id: 'table.sample', label: 'Sample data', icon: 'dices',
    run: async () => {
      if (!api.board()) return;
      const items = await sampleDialog(api.mode());
      if (items) api.insertItems(items);
    },
  });
  registerAiAction({
    key: 'fillcolumn', label: 'Fill a column…', icon: 'table-properties', order: 14, parts: false,
    when: (items) => items.length === 1 && items[0].type === 'table',
    run: (items) => aiFill(items[0]),
  });
  tableColumnMenus.push(({ it, col, mode }) => {
    // Shown only when AI and this action are on; without a key it opens AI settings.
    const ai = aiEntries([it], { mode, board: api.board() }).some((e) => e.label === 'Fill a column…' || e.label === 'Set up AI…');
    return [
      ...(ai ? [{ label: 'Fill with AI…', icon: 'sparkles', onClick: () => aiFill(it, col.id) }] : []),
      { label: 'Fill with sample data…', icon: 'dices', onClick: () => sampleColumn(it.id, col.id) },
    ];
  });
}
