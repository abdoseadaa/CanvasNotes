// Formulas in table cells. No DOM, so search (main process) and the node test
// (tools/test-formulas.mjs) can use it too.
//
// A cell whose text starts with "=" is a formula. It is stored as typed, with
// references by position (A1, or [Column name]). When rows or columns are added,
// removed, moved or sorted, table-model.js rewrites the references with
// remapFormula(), so a formula keeps pointing at the same cells, and a copied
// table (which gets new row ids) still works.
//
// A value is { v, f, s } or { err: { code, msg } }:
//   v  number | string | boolean; dates are day numbers (since 1970-01-01)
//   f  how to show a number: { cur, curAfter, pct, date, group, dec }
//   s  the text it came from, when it was read from a cell

const MAX_LEN = 20000;
const MAX_DEPTH = 60;

export class FormulaError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}
const fail = (code, msg) => { throw new FormulaError(code, msg); };

/** "=" on its own, "==" and "=>" are plain text. */
export const isFormula = (v) => typeof v === 'string' && /^=\s*[^\s=>]/.test(v);

// ---------- numbers and dates ----------

const localeDecimal = (() => {
  try {
    const p = new Intl.NumberFormat(undefined, { numberingSystem: 'latn' }).formatToParts(1.5).find((x) => x.type === 'decimal');
    return p && p.value === ',' ? ',' : '.';
  } catch { return '.'; }
})();

const CODES = 'USD|EUR|GBP|EGP|SAR|AED|QAR|KWD|JPY|CNY|INR|CAD|AUD|CHF';
const NUMBER = new RegExp(`^([-+−]?)\\s*(\\p{Sc}|(?:${CODES})(?=[\\s\\d]))?\\s*([-+−]?)(\\d[\\d.,'’\\u00a0\\u202f ]*|[.,]\\d+)\\s*(%|\\p{Sc}|(?:${CODES}))?$`, 'u');
const SHAPES = {
  '.': /^(\d{1,3}(?:([,'’\u00a0\u202f])\d{3})(?:\2\d{3})*|\d*)(?:\.(\d*))?$/,
  ',': /^(\d{1,3}(?:([.'’\u00a0\u202f ])\d{3})(?:\2\d{3})*|\d*)(?:,(\d*))?$/,
};

/** Reads "$1,234.50", "12%", "-3" or "1 200 €" as { v, f }, or null. "12%" is 0.12. */
export function parseNumber(text, dec = localeDecimal) {
  const t = String(text ?? '').trim();
  const m = t.length > 60 ? null : NUMBER.exec(t);
  if (!m || (m[1] && m[3])) return null;
  const digits = m[4].trim();
  const shape = SHAPES[dec].exec(digits) || (dec === ',' ? SHAPES['.'].exec(digits) : null);
  if (!shape || (!shape[1] && !shape[3])) return null;
  let v = parseFloat(`${shape[1].replace(/\D/g, '') || '0'}.${shape[3] || '0'}`);
  if (!Number.isFinite(v)) return null;
  if (/[-−]/.test(m[1] + m[3])) v = -v;
  const f = {};
  if (shape[2]) f.group = true;
  if (shape[3]) f.dec = shape[3].length;
  if (m[5] === '%') { v = +(v / 100).toPrecision(15); f.pct = true; } else if (m[2] || m[5]) { f.cur = m[2] || m[5]; if (!m[2]) f.curAfter = true; }
  return { v, f };
}

const DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');
export const dayNumber = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY);
export const isoDate = (day) => new Date(day * DAY).toISOString().slice(0, 10);
export const localISO = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function parseDate(text) {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(text);
  if (!m) return null;
  const n = dayNumber(+m[1], +m[2], +m[3]);
  return Number.isFinite(n) && isoDate(n) === m[0].trim() ? n : null;
}

const formats = new Map();
function nf(opts) {
  const k = JSON.stringify(opts);
  if (!formats.has(k)) formats.set(k, new Intl.NumberFormat(undefined, { numberingSystem: 'latn', ...opts }));
  return formats.get(k);
}
let dateFormat = null;

/** A number as text, in the user's locale. */
export function formatNumber(v, f = {}) {
  if (f.date) {
    if (Math.abs(v) > 3e6) return '#NUM';
    if (!dateFormat) dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC', numberingSystem: 'latn', calendar: 'gregory' });
    return dateFormat.format(new Date(Math.floor(v) * DAY));
  }
  if (Math.abs(v) >= 1e15) return v.toExponential(4);
  if (f.pct) return `${nf({ maximumFractionDigits: 2, useGrouping: !!f.group }).format(+(v * 100).toPrecision(12))}%`;
  if (f.cur) {
    const whole = !f.dec && Math.abs(v - Math.round(v)) < 0.005;
    const n = nf({ minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(Math.abs(v));
    const gap = f.curAfter || f.cur.length > 1 ? '\u00a0' : '';
    const neg = v < 0 && /[1-9]/.test(n) ? '-' : '';
    return neg + (f.curAfter ? n + gap + f.cur : f.cur + gap + n);
  }
  const n = nf({ maximumFractionDigits: Math.abs(v) < 0.001 ? 9 : 6, useGrouping: !!f.group }).format(+v.toPrecision(14));
  return n === '-0' ? '0' : n;
}

/** The value of plain cell content. */
export function literalValue(raw) {
  if (typeof raw === 'boolean') return { v: raw };
  const s = String(raw ?? '');
  if (!s.trim()) return { v: '' };
  const n = parseNumber(s);
  if (n) return { v: n.v, f: n.f, s };
  const d = parseDate(s);
  if (d != null) return { v: d, f: { date: true }, s };
  return { v: s, s };
}

/** A value as text. */
export function valueText(x) {
  if (x.err) return x.err.code;
  if (x.s != null) return x.s;
  if (typeof x.v === 'boolean') return x.v ? 'Yes' : 'No';
  return typeof x.v === 'number' ? formatNumber(x.v, x.f) : x.v;
}

// ---------- tokens ----------

export function colLetters(c) {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const colIndex = (letters) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
export const cellName = (r, c) => `${colLetters(c)}${r + 1}`;
const refText = (t, r, c) => `${t.ca ? '$' : ''}${colLetters(c)}${t.ra ? '$' : ''}${r + 1}`;

/** How a column name is written in a formula: [Price], with "]" doubled. */
export const nameRef = (name) => `[${String(name).replace(/\s+/g, ' ').trim().replace(/\]/g, ']]')}]`;
const normName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

const RE = {
  ws: /\s+/y,
  num: /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y,
  str: /"((?:[^"]|"")*)"/y,
  name: /\[((?:[^\]]|\]\])*)\]/y,
  err: /#(REF|DIV\/0|CYCLE|NAME|VALUE|NUM|ERROR)!?/iy,
  ref: /(\$?)([A-Za-z]{1,2})(\$?)([1-9]\d{0,4})(?![\p{L}\p{N}_]|\s*\()/uy,
  id: /[\p{L}_][\p{L}\p{N}_.]*/uy,
  op: /<=|>=|<>|!=|==|[-+*/^&=<>%×÷−]/y,
  punct: /[(),;:]/y,
};
const SAME_OP = { '×': '*', '÷': '/', '−': '-', '==': '=', '!=': '<>' };

/** Splits formula text (with its "=") into tokens { t, i, j }. Never fails: what it can't read is a 'bad' token. */
export function tokenize(text) {
  const out = [];
  let i = 1;
  const eat = (re) => { re.lastIndex = i; return re.exec(text); };
  while (i < text.length) {
    let m = eat(RE.ws);
    if (m) { i += m[0].length; continue; }
    let tok;
    if ((m = eat(RE.num))) tok = { t: 'num', v: parseFloat(m[0]) };
    else if ((m = eat(RE.str))) tok = { t: 'str', v: m[1].replace(/""/g, '"') };
    else if ((m = eat(RE.name))) tok = { t: 'name', v: m[1].replace(/\]\]/g, ']') };
    else if ((m = eat(RE.err))) tok = { t: 'err', v: `#${m[1].toUpperCase()}` };
    else if ((m = eat(RE.ref))) tok = { t: 'ref', c: colIndex(m[2]), r: +m[4] - 1, ca: !!m[1], ra: !!m[3] };
    else if ((m = eat(RE.id))) tok = { t: 'id', v: m[0] };
    else if ((m = eat(RE.op))) tok = { t: 'op', v: SAME_OP[m[0]] || m[0] };
    else if ((m = eat(RE.punct))) tok = { t: m[0] === ';' ? ',' : m[0] };
    else { m = [String.fromCodePoint(text.codePointAt(i))]; tok = { t: 'bad', v: m[0] }; }
    tok.i = i;
    i += m[0].length;
    tok.j = i;
    out.push(tok);
  }
  return out;
}

// ---------- parser ----------

const AGGREGATES = new Set(['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'CONCAT', 'AND', 'OR']);
const ARGS = { ROUND: [1, 2], ABS: [1, 1], IF: [2, 3], TODAY: [0, 0], NOT: [1, 1] };
const ALIAS = { AVG: 'AVERAGE', CONCATENATE: 'CONCAT' };

/** What the formula help lists: [example, what it does]. */
export const FORMULA_HELP = [
  ['=B2*C2', 'Other cells, with + - * / ^ and parentheses'],
  ['=[Price]*[Qty]', 'Columns by name, in the same row'],
  ['=SUM([Price])', 'A whole column, or cells such as B2:B8'],
  ['AVERAGE, MIN, MAX', 'Of a column or cells'],
  ['COUNT, COUNTA', 'How many numbers, how many filled cells'],
  ['=IF([Qty]>5, "Many", "Few")', 'One result or the other'],
  ['=ROUND(B2, 1)', 'Round to a number of decimals. ABS drops the sign'],
  ['=CONCAT(A2, " ", B2)', 'Join text'],
  ['=TODAY()+7', 'Dates count in days'],
];

function parse(text) {
  if (text.length > MAX_LEN) fail('#ERROR', 'This formula is too long.');
  const toks = tokenize(text);
  let p = 0;
  let depth = 0;
  const peek = () => toks[p] || { t: 'end' };
  const isOp = (...ops) => peek().t === 'op' && ops.includes(peek().v);
  const expect = (t, msg) => { if (peek().t !== t) fail('#ERROR', msg); p++; };

  function binary(next, ...ops) {
    let a = next();
    while (isOp(...ops)) { const op = toks[p++].v; a = { k: 'bin', op, a, b: next() }; }
    return a;
  }
  function expr() {
    if (++depth > MAX_DEPTH) fail('#ERROR', 'This formula has too many nested parts.');
    const n = binary(joined, '=', '<>', '<', '<=', '>', '>=');
    depth--;
    return n;
  }
  const joined = () => binary(sum, '&');
  const sum = () => binary(product, '+', '-');
  const product = () => binary(power, '*', '/');
  const power = () => binary(unary, '^');
  function unary() { // binds tighter than ^, as in spreadsheets: -2^2 is 4
    let neg = false;
    while (isOp('-', '+')) neg = (toks[p++].v === '-') !== neg;
    let n = primary();
    while (isOp('%')) { p++; n = { k: 'pct', a: n }; }
    return neg ? { k: 'neg', a: n } : n;
  }
  function primary() {
    const t = peek();
    p++;
    switch (t.t) {
      case 'num': return { k: 'num', v: t.v };
      case 'str': return { k: 'str', v: t.v };
      case 'name': return { k: 'col', name: t.v };
      case 'err': return { k: 'err', code: t.v };
      case 'ref': {
        if (peek().t !== ':') return { k: 'ref', r: t.r, c: t.c };
        p++;
        const e = peek();
        if (e.t === 'err') { p++; return { k: 'err', code: e.v }; }
        expect('ref', 'A range needs two cells, such as A1:B5.');
        return { k: 'range', r1: Math.min(t.r, e.r), c1: Math.min(t.c, e.c), r2: Math.max(t.r, e.r), c2: Math.max(t.c, e.c) };
      }
      case '(': {
        const n = expr();
        expect(')', 'A closing parenthesis is missing.');
        if (n.k === 'range') fail('#ERROR', 'A range can\'t be in parentheses of its own.');
        return n;
      }
      case 'id': return named(t);
      case 'bad':
        if (t.v === '"') fail('#ERROR', 'A closing quote is missing.');
        if (t.v === '[') fail('#ERROR', 'A closing ] is missing.');
        return fail('#ERROR', `"${t.v}" can't be used in a formula.`);
      case 'end': return fail('#ERROR', 'This formula isn\'t finished.');
      default: return fail('#ERROR', `Something is missing before "${text.slice(t.i, t.j)}".`);
    }
  }
  function named(t) {
    const up = t.v.toUpperCase();
    if (peek().t !== '(') {
      if (up === 'TRUE' || up === 'FALSE') return { k: 'bool', v: up === 'TRUE' };
      if (AGGREGATES.has(ALIAS[up] || up) || ARGS[up]) fail('#ERROR', `${up} needs parentheses, such as ${up}(A1).`);
      return fail('#NAME', `"${t.v}" isn't a cell or a function. Put text in quotes and column names in [ ].`);
    }
    p++;
    const name = ALIAS[up] || up;
    if (!AGGREGATES.has(name) && !ARGS[name]) fail('#NAME', `There is no function called ${up}.`);
    const args = [];
    if (peek().t !== ')') {
      for (;;) {
        args.push(expr());
        if (peek().t !== ',') break;
        p++;
      }
    }
    expect(')', 'A closing parenthesis is missing.');
    const [min, max] = ARGS[name] || [1, Infinity];
    if (args.length < min || args.length > max) {
      fail('#ERROR', max === 0 ? `${name} takes nothing between its parentheses.` : `${name} needs ${min === max ? min : `${min}${max === Infinity ? ' or more' : ` or ${max}`}`} value${max === 1 ? '' : 's'}.`);
    }
    return { k: 'fn', name, args };
  }

  const n = expr();
  if (peek().t !== 'end') {
    const t = peek();
    fail('#ERROR', t.t === 'bad' ? `"${t.v}" can't be used in a formula.` : `"${text.slice(t.i, t.j)}" wasn't expected here.`);
  }
  return n;
}

const parsed = new Map(); // text -> { ast } | { err }
function parseCached(text) {
  let e = parsed.get(text);
  if (!e) {
    try { e = { ast: parse(text) }; } catch (err) {
      if (!(err instanceof FormulaError)) throw err;
      e = { err };
    }
    if (parsed.size > 20000) parsed.clear();
    parsed.set(text, e);
  }
  if (e.err) throw e.err;
  return e.ast;
}

/** Uses a [column] row by row, not counting ones inside another aggregate. */
function usesRow(n) {
  if (n.usesRow == null) {
    n.usesRow = n.k === 'col' || (n.k === 'bin' && (usesRow(n.a) || usesRow(n.b)))
      || ((n.k === 'neg' || n.k === 'pct') && usesRow(n.a))
      || (n.k === 'fn' && !AGGREGATES.has(n.name) && n.args.some(usesRow));
  }
  return n.usesRow;
}

// ---------- evaluating ----------

const MAX_CIRCLE = 200;
const TOO_COMPLEX = { code: '#ERROR', msg: 'This formula is too complex.' };
const CYCLE = 'This formula depends on its own cell.';
const isNum = (x) => typeof x.v === 'number';
const compareText = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const YES = /^(yes|true|y|✓)$/i;
const NO = /^(no|false|n|)$/i;

function num(x) {
  if (typeof x.v === 'number') return x.v;
  if (typeof x.v === 'boolean') return x.v ? 1 : 0;
  if (!x.v.trim()) return 0;
  const n = literalValue(x.v);
  if (typeof n.v === 'number') return n.v;
  return fail('#VALUE', `"${x.v.length > 40 ? `${x.v.slice(0, 40)}…` : x.v}" is text, not a number.`);
}

function truthy(x) {
  if (typeof x.v !== 'string') return !!x.v;
  const s = x.v.trim();
  if (YES.test(s)) return true;
  if (NO.test(s)) return false;
  return num(x) !== 0;
}

function compare(a, b) {
  if (typeof a.v === 'boolean' || typeof b.v === 'boolean') {
    const s = typeof a.v === 'string' ? a.v : typeof b.v === 'string' ? b.v : '';
    if (!s || YES.test(s.trim()) || NO.test(s.trim())) return truthy(a) - truthy(b);
  }
  const as = (x, other) => (isNum(x) ? x : typeof x.v === 'boolean' || (x.v === '' && isNum(other)) ? { v: +x.v } : literalValue(x.v));
  const x = as(a, b);
  const y = as(b, a);
  if (isNum(x) && isNum(y)) return Math.abs(x.v - y.v) <= 1e-12 * Math.max(1, Math.abs(x.v)) ? 0 : x.v - y.v;
  return compareText.compare(valueText(a).trim(), valueText(b).trim());
}

/** How to show a result, from the numbers it came from. */
const mergeF = (a, b) => {
  if (!a || !b) return a || b;
  return { ...b, ...a, group: a.group || b.group, dec: Math.max(a.dec || 0, b.dec || 0) };
};
function arithF(op, a, b) {
  const x = a.f || {};
  const y = b.f || {};
  if (x.date || y.date) {
    if (op === '-' && x.date && y.date) return {};
    return (op === '+' || op === '-') && !(op === '-' && y.date) ? { date: true } : {};
  }
  const f = { group: x.group || y.group, dec: Math.max(x.dec || 0, y.dec || 0) };
  if (op === '+' || op === '-') return mergeF(a.f, b.f) || {};
  const cur = x.cur ? x : y.cur ? y : null;
  if (cur && !(op === '/' && y.cur)) return { ...f, cur: cur.cur, curAfter: cur.curAfter };
  if (x.pct && (op === '*' ? y.pct : !y.pct)) return { ...f, pct: true };
  return f;
}

function roundTo(v, digits) {
  const d = Math.max(-15, Math.min(15, Math.trunc(digits)));
  const shift = (x, n) => { const [m, e] = String(x).split('e'); return +`${m}e${(+e || 0) + n}`; };
  const r = shift(Math.round(shift(Math.abs(v), d)), -d);
  return v < 0 ? -r : r;
}

/**
 * Values of a table's cells, worked out when asked for.
 * g: { rows, cols, header, raw(r, c), name(c) }. Header cells are always text.
 * Returns { value(r, c), hasFormulas, isFormulaAt(r, c) }.
 */
export function evaluateGrid(g) {
  const first = g.header ? 1 : 0;
  const cache = new Map();
  const busy = new Set();
  const totals = new Map(); // aggregate node -> value; an aggregate never depends on the row it's in
  const key = (r, c) => r * g.cols + c;
  const isFx = (r, c) => r >= first && isFormula(g.raw(r, c));
  const fxRows = []; // per column, the rows with a formula
  let hasFormulas = false;
  for (let c = 0; c < g.cols; c++) {
    fxRows[c] = [];
    for (let r = first; r < g.rows; r++) if (isFx(r, c)) { fxRows[c].push(r); hasFormulas = true; }
  }

  let names = null;
  const found = new Map();
  function column(name) {
    if (found.has(name)) return found.get(name);
    if (!g.header) fail('#NAME', 'Turn on the header row to use column names, or write a cell such as B2.');
    if (!names) {
      names = new Map();
      for (let c = 0; c < g.cols; c++) {
        const n = normName(g.name(c));
        if (n) names.set(n, names.has(n) ? -1 : c);
      }
    }
    const c = names.get(normName(name));
    if (c == null) fail('#NAME', `There is no column called "${name}".`);
    if (c < 0) fail('#NAME', `More than one column is called "${name}".`);
    found.set(name, c);
    return c;
  }

  /** A cell's value; an error in it becomes this formula's error. */
  function read(r, c) {
    if (r >= g.rows || c >= g.cols) fail('#REF', `${cellName(r, c)} is outside the table.`);
    const x = value(r, c);
    if (x.err) {
      const e = new FormulaError(x.err.code, x.err.from || x.err.code === '#CYCLE' ? x.err.msg : `In ${cellName(r, c)}: ${x.err.msg}`);
      e.from = true;
      throw e;
    }
    return x;
  }

  function ev(n, r) {
    switch (n.k) {
      case 'num': case 'str': case 'bool': return { v: n.v };
      case 'err': return fail(n.code, n.code === '#REF' ? 'This formula used a cell that was deleted.' : 'This formula contains an error.');
      case 'ref': return read(n.r, n.c);
      case 'range': return fail('#VALUE', 'A range works inside a function such as SUM or AVERAGE.');
      case 'col': return read(r, column(n.name));
      case 'neg': { const x = ev(n.a, r); return { v: -num(x), f: x.f }; }
      case 'pct': return { v: num(ev(n.a, r)) / 100, f: { pct: true } };
      case 'bin': return bin(n, ev(n.a, r), ev(n.b, r));
      default: return n.k === 'fn' ? fn(n, r) : fail('#ERROR', 'This formula can\'t be read.');
    }
  }

  function bin(n, a, b) {
    switch (n.op) {
      case '&': return { v: valueText(a) + valueText(b) };
      case '=': return { v: compare(a, b) === 0 };
      case '<>': return { v: compare(a, b) !== 0 };
      case '<': return { v: compare(a, b) < 0 };
      case '<=': return { v: compare(a, b) <= 0 };
      case '>': return { v: compare(a, b) > 0 };
      case '>=': return { v: compare(a, b) >= 0 };
      default:
    }
    const x = num(a);
    const y = num(b);
    let v;
    if (n.op === '+') v = x + y;
    else if (n.op === '-') v = x - y;
    else if (n.op === '*') v = x * y;
    else if (n.op === '/') { if (y === 0) fail('#DIV/0', 'This divides by zero or by an empty cell.'); v = x / y; } else v = x ** y;
    if (!Number.isFinite(v)) fail('#NUM', 'The result is too large, or isn\'t a real number.');
    return { v, f: arithF(n.op, a, b) };
  }

  /** The values an aggregate works on. `own` marks ones written in the formula rather than read from cells. */
  function collect(args, r) {
    const out = [];
    for (const n of args) {
      if (n.k === 'range') {
        if (n.r1 >= g.rows || n.c1 >= g.cols) fail('#REF', `${cellName(n.r1, n.c1)}:${cellName(n.r2, n.c2)} is outside the table.`);
        for (let i = n.r1; i <= Math.min(n.r2, g.rows - 1); i++) for (let c = n.c1; c <= Math.min(n.c2, g.cols - 1); c++) out.push(read(i, c));
      } else if (usesRow(n)) { // [Price] is the whole column, [Price]*[Qty] is worked out for each row
        for (let i = first; i < g.rows; i++) out.push(ev(n, i));
      } else if (n.k === 'ref') out.push(ev(n, r));
      else out.push({ ...ev(n, r), own: true });
    }
    return out;
  }

  function fn(n, r) {
    if (AGGREGATES.has(n.name)) {
      if (!totals.has(n)) totals.set(n, aggregate(n.name, collect(n.args, r)));
      return totals.get(n);
    }
    switch (n.name) {
      case 'IF': return truthy(ev(n.args[0], r)) ? ev(n.args[1], r) : n.args[2] ? ev(n.args[2], r) : { v: '' };
      case 'NOT': return { v: !truthy(ev(n.args[0], r)) };
      case 'ABS': { const x = ev(n.args[0], r); return { v: Math.abs(num(x)), f: x.f }; }
      case 'ROUND': {
        const x = ev(n.args[0], r);
        const v = roundTo(num(x), n.args[1] ? num(ev(n.args[1], r)) : 0);
        return { v, f: x.f && { ...x.f, dec: 0 } };
      }
      default: { // TODAY
        const d = new Date();
        return { v: dayNumber(d.getFullYear(), d.getMonth() + 1, d.getDate()), f: { date: true } };
      }
    }
  }

  function aggregate(name, vals) {
    if (name === 'CONCAT') return { v: vals.map(valueText).join('') };
    if (name === 'AND') return { v: vals.every(truthy) };
    if (name === 'OR') return { v: vals.some(truthy) };
    if (name === 'COUNTA') return { v: vals.filter((x) => (typeof x.v === 'string' ? x.v.trim() : x.v !== false)).length };
    if (name === 'COUNT') return { v: vals.filter(isNum).length };
    return numbers(name, vals);
  }

  function value(r, c) {
    const k = key(r, c);
    const hit = cache.get(k);
    if (hit) return hit;
    let x;
    if (!isFx(r, c)) x = literalValue(g.raw(r, c));
    else {
      // Cells are worked out in order (see deps), so only a circle gets here with many cells waiting.
      if (busy.has(k) || busy.size > MAX_CIRCLE) fail('#CYCLE', CYCLE);
      busy.add(k);
      try {
        const y = ev(parseCached(g.raw(r, c)), r);
        // A plain =A1 or =[Name] copies the cell as it is.
        x = { v: y.v, f: y.f, s: typeof y.v === 'boolean' ? undefined : y.s };
      } catch (e) {
        x = { err: e instanceof FormulaError ? { code: e.code, msg: e.message, from: !!e.from } : TOO_COMPLEX };
      } finally { busy.delete(k); }
    }
    cache.set(k, x);
    return x;
  }

  /** Formula cells a formula reads, to work them out first (long chains would overflow the stack otherwise). */
  function deps(n, r, whole, out) {
    if (n.k === 'ref') { if (n.r < g.rows && n.c < g.cols && isFx(n.r, n.c)) out.push([n.r, n.c]); } else if (n.k === 'range') {
      for (let c = n.c1; c <= Math.min(n.c2, g.cols - 1); c++) for (const i of fxRows[c]) if (i >= n.r1 && i <= n.r2) out.push([i, c]);
    } else if (n.k === 'col') {
      let c;
      try { c = column(n.name); } catch { return; }
      if (whole) for (const i of fxRows[c]) out.push([i, c]);
      else if (isFx(r, c)) out.push([r, c]);
    } else if (n.k === 'bin') { deps(n.a, r, whole, out); deps(n.b, r, whole, out); } else if (n.k === 'neg' || n.k === 'pct') deps(n.a, r, whole, out);
    else if (n.k === 'fn') n.args.forEach((a) => deps(a, r, whole || AGGREGATES.has(n.name), out));
  }

  return {
    hasFormulas,
    isFormulaAt: isFx,
    value(r, c) {
      if (!isFx(r, c)) return value(r, c);
      const stack = [[r, c]];
      const seen = new Set();
      while (stack.length) {
        const [i, j] = stack[stack.length - 1];
        const k = key(i, j);
        if (cache.has(k)) { stack.pop(); continue; }
        if (seen.has(k)) {
          try { value(i, j); } catch { busy.clear(); cache.set(k, { err: TOO_COMPLEX }); }
          stack.pop();
          continue;
        }
        seen.add(k);
        const next = [];
        try { deps(parseCached(g.raw(i, j)), i, false, next); } catch { /* value() reports it */ }
        for (const d of next) { const dk = key(d[0], d[1]); if (!cache.has(dk) && !seen.has(dk)) stack.push(d); }
      }
      return cache.get(key(r, c));
    },
  };
}

/** SUM, AVERAGE, MIN or MAX of values. Text and empty cells don't count; ticked boxes count as 1 in SUM and AVERAGE. */
export function numbers(name, vals) {
  const bools = name === 'SUM' || name === 'AVERAGE';
  const list = [];
  for (const x of vals) {
    if (isNum(x)) list.push(x);
    else if (typeof x.v === 'boolean') { if (bools || x.own) list.push({ v: +x.v }); } else if (x.own && x.v !== '') list.push({ v: num(x) });
  }
  // Adding up dates means nothing.
  const used = bools && !list.every((x) => x.f && x.f.date) ? list.filter((x) => !(x.f && x.f.date)) : list;
  if (bools && used.length && used[0].f && used[0].f.date && name === 'SUM') fail('#VALUE', 'Dates can\'t be added up.');
  if (!used.length) return name === 'AVERAGE' ? fail('#DIV/0', 'There are no numbers to average.') : { v: 0 };
  let v = name === 'MIN' ? Infinity : name === 'MAX' ? -Infinity : 0;
  let f = null;
  for (const x of used) {
    v = name === 'MIN' ? Math.min(v, x.v) : name === 'MAX' ? Math.max(v, x.v) : v + x.v;
    if (x.f && x.f !== f && !(f && !x.f.cur && !x.f.pct && !x.f.date && (!x.f.group || f.group) && (x.f.dec || 0) <= (f.dec || 0))) f = mergeF(f, x.f);
  }
  if (name === 'AVERAGE') v /= used.length;
  if (!Number.isFinite(v)) fail('#NUM', 'The result is too large.');
  return { v, f: f || {} };
}

// ---------- rewriting references ----------

/** Replaces tokens: edits are [from, to, text], in order. */
function splice(text, edits) {
  let out = '';
  let at = 0;
  for (const [i, j, s] of edits) { out += text.slice(at, i) + s; at = j; }
  return out + text.slice(at);
}

/** A map from old to new positions, given arrays of the same row (or column) objects. */
export function positions(before, after) {
  const at = new Map(after.map((x, i) => [x, i]));
  const known = new Set(before);
  const n = before.length;
  const m = after.length;
  return {
    /** New position, or -1 when it was removed. Positions past the end stay past the end. */
    one: (i) => (i >= n ? m + i - n : at.has(before[i]) ? at.get(before[i]) : -1),
    /** The new positions of a..b as runs [from, to]. Rows added in the middle join in. */
    runs(a, b) {
      const inside = new Set();
      for (let i = a; i <= Math.min(b, n - 1); i++) if (at.has(before[i])) inside.add(at.get(before[i]));
      const past = b >= n; // the range reaches past the end of the table, and keeps doing so
      const out = [];
      let run = null;
      if (inside.size) {
        const last = past ? m - 1 : Math.max(...inside);
        for (let i = Math.min(...inside); i <= last; i++) {
          if (inside.has(i)) { if (run) run[1] = i; else out.push(run = [i, i]); } else if (known.has(after[i])) run = null;
        }
      }
      if (past) { if (run) run[1] = m + b - n; else out.push([a >= n ? m + a - n : m, m + b - n]); }
      return out;
    },
  };
}

/**
 * Formula text with its cell references moved. rows and cols come from
 * positions(), or null when they didn't change. A deleted cell becomes #REF.
 * A range whose rows were scattered (by sorting) becomes several.
 */
export function remapFormula(text, rows, cols) {
  if (!isFormula(text)) return text;
  const toks = tokenize(text);
  const same = { one: (i) => i, runs: (a, b) => [[a, b]] };
  const R = rows || same;
  const C = cols || same;
  const edits = [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t !== 'ref') continue;
    const e = toks[k + 1] && toks[k + 1].t === ':' && toks[k + 2] && toks[k + 2].t === 'ref' ? toks[k + 2] : null;
    if (!e) {
      const r = R.one(t.r);
      const c = C.one(t.c);
      if (r < 0 || c < 0) edits.push([t.i, t.j, '#REF']);
      else if (r !== t.r || c !== t.c) edits.push([t.i, t.j, refText(t, r, c)]);
      continue;
    }
    k += 2;
    const box = [Math.min(t.r, e.r), Math.max(t.r, e.r), Math.min(t.c, e.c), Math.max(t.c, e.c)];
    const rr = R.runs(box[0], box[1]);
    const cc = C.runs(box[2], box[3]);
    if (rr.length === 1 && cc.length === 1 && [...rr[0], ...cc[0]].every((v, i) => v === box[i])) continue;
    const parts = rr.flatMap(([r1, r2]) => cc.map(([c1, c2]) => {
      const a = refText(t, r1, c1);
      const b = refText(e, r2, c2);
      return r1 === r2 && c1 === c2 ? a : `${a}:${b}`;
    }));
    edits.push([t.i, e.j, parts.length ? parts.join(', ') : '#REF']);
  }
  return edits.length ? splice(text, edits) : text;
}

/** Formula text as it would be `dr` rows down and `dc` columns right. $ keeps a row or column fixed. */
export function shiftFormula(text, dr, dc = 0) {
  if (!isFormula(text)) return text;
  const edits = [];
  for (const t of tokenize(text)) {
    if (t.t !== 'ref') continue;
    const r = t.ra ? t.r : t.r + dr;
    const c = t.ca ? t.c : t.c + dc;
    edits.push([t.i, t.j, r < 0 || c < 0 ? '#REF' : refText(t, r, c)]);
  }
  return splice(text, edits);
}

/** Formula text with [from] written as [to]. */
export function renameInFormula(text, from, to) {
  if (!isFormula(text)) return text;
  const n = normName(from);
  return splice(text, tokenize(text).filter((t) => t.t === 'name' && normName(t.v) === n).map((t) => [t.i, t.j, nameRef(to)]));
}

export const sameName = (a, b) => normName(a) === normName(b);

/** The cells a formula mentions, as boxes { r1, r2, c1, c2 } and column names { name }, to highlight while it's edited. */
export function formulaRefs(text) {
  if (!isFormula(text)) return [];
  const toks = tokenize(text);
  const out = [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === 'name') out.push({ name: t.v });
    if (t.t !== 'ref') continue;
    let e = t;
    if (toks[k + 1] && toks[k + 1].t === ':' && toks[k + 2] && toks[k + 2].t === 'ref') { e = toks[k + 2]; k += 2; }
    out.push({ r1: Math.min(t.r, e.r), r2: Math.max(t.r, e.r), c1: Math.min(t.c, e.c), c2: Math.max(t.c, e.c) });
  }
  return out;
}
