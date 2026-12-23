// Checks the colors of every theme: contrast ratios, and variables that light
// and dark define but a theme leaves alone.
//   node tools/check-themes.mjs          problems and a summary
//   node tools/check-themes.mjs --all    every ratio
// Exits with 1 when a color theme falls short. Plain light and dark are only
// reported, since they came before these rules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const files = ['styles.css', ...fs.readdirSync(path.join(src, 'css')).filter((n) => n.endsWith('.css') && n !== 'themes.css').sort().map((n) => `css/${n}`), 'css/themes.css'];
const all = process.argv.includes('--all');

// ---------- CSS ----------

const rules = []; // { file, selectors, decls: Map }
for (const file of files) {
  const css = fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = new Map();
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
    rules.push({ file, selectors: m[1].split(',').map((s) => s.trim()), decls });
  }
}

/** Specificity of a :root selector for this theme, or 0 when it doesn't match. */
function matches(sel, theme, palette) {
  if (!/^:root(\[[^\]]+\])*$/.test(sel)) return 0;
  let n = 1;
  for (const [, name, , value] of sel.matchAll(/\[([\w-]+)(="([^"]*)")?\]/g)) {
    const has = { 'data-theme': theme, 'data-palette': palette }[name];
    if (has == null || (value !== undefined && has !== value)) return 0;
    n++;
  }
  return n;
}

function varsOf(theme, palette) {
  const out = new Map(); // name -> { value, rank, own }
  for (const r of rules) {
    let rank = 0;
    let own = false;
    for (const s of r.selectors) {
      const n = matches(s, theme, palette);
      if (n) { rank = Math.max(rank, n); own ||= s.includes('data-palette'); }
    }
    if (!rank) continue;
    for (const [k, v] of r.decls) {
      if (!k.startsWith('--')) continue;
      const prev = out.get(k);
      if (!prev || rank >= prev.rank) out.set(k, { value: v, rank, own });
    }
  }
  return out;
}

// ---------- color ----------

function splitArgs(s) {
  const out = [''];
  let depth = 0;
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && !depth) out.push(''); else out[out.length - 1] += c;
  }
  return out.map((x) => x.trim());
}

/** A CSS color as [r, g, b, a], or null when it isn't one. */
function parse(value, vars, seen = 0) {
  const v = String(value).trim();
  let m;
  if (seen > 12) return null;
  if (v === 'transparent') return [0, 0, 0, 0];
  if ((m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v))) {
    const x = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)).concat(1);
  }
  if ((m = /^rgba?\(([^)]+)\)$/.exec(v))) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  }
  if ((m = /^var\((--[\w-]+)\)$/.exec(v))) return vars.has(m[1]) ? parse(vars.get(m[1]).value, vars, seen + 1) : null;
  if ((m = /^color-mix\((.*)\)$/.exec(v))) {
    const [space, a, b] = splitArgs(m[1]);
    if (space !== 'in srgb') return null;
    const pct = /^(.*?)\s+([\d.]+)%$/.exec(a.replace(/\s+var\((--[\w-]+)\)$/, (x, n) => ` ${vars.has(n) ? vars.get(n).value : ''}`));
    const ca = parse(pct ? pct[1] : a, vars, seen + 1);
    const cb = parse(b, vars, seen + 1);
    if (!ca || !cb) return null;
    const p = pct ? pct[2] / 100 : 0.5;
    const al = ca[3] * p + cb[3] * (1 - p);
    return [0, 1, 2].map((i) => (al ? (ca[i] * ca[3] * p + cb[i] * cb[3] * (1 - p)) / al : 0)).concat(al);
  }
  return null;
}

const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.map((x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// ---------- the pairs ----------

const PAGES = ['--bg', '--bg-side', '--bg-canvas', '--card', '--popover'];
const STICKY = ['yellow', 'pink', 'blue', 'green', 'purple'];
const PENS = ['ink', 'red', 'blue', 'green', 'orange'];
const RICH = ['gray', 'red', 'orange', 'green', 'blue', 'purple'];
const LINES = ['ink', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];
const FILLS = ['white', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];
const tints = STICKY.map((c) => `--st-${c}`);
// [text, background layers from the bottom up, smallest ratio]
const pairs = [];
const add = (fg, bgs, min) => { for (const b of bgs) pairs.push([fg, Array.isArray(b) ? b : [b], min]); };
add('--text', [...PAGES, ...PAGES.map((p) => [p, '--hover']), ...PAGES.map((p) => [p, '--active']), ...tints, ...FILLS.map((c) => `--so-fill-${c}`)], 7);
add('--text', [['--bg', '--rt-mark'], ['--card', '--rt-mark'], ['--bg', '--accent-bg'], ['--popover', '--accent-bg']], 7);
add('--text-2', [...PAGES, ...PAGES.map((p) => [p, '--hover']), ...tints], 4.5);
add('--text-3', PAGES, 4.5);
add('--accent', [...PAGES, ...PAGES.map((p) => [p, '--accent-bg']), ['--popover', '--hover'], ...tints], 4.5);
add('--on-accent', ['--accent'], 4.5);
add('--danger', ['--bg', '--bg-side', '--card', '--popover', ['--popover', '--hover']], 4.5);
add('--on-danger', ['--danger'], 4.5);
add('--bg', ['--text'], 7); // main buttons and toasts
for (const c of STICKY) add(`--st-${c}-t`, [`--st-${c}`], 7);
for (const c of RICH) add(`--rt-${c}`, ['--bg', '--card', '--bg-canvas'], 4.5);
add('--rt-code-text', [['--bg', '--rt-code-bg'], ['--card', '--rt-code-bg'], ['--bg-canvas', '--rt-code-bg']], 4.5);
for (const c of PENS) add(`--pen-${c}`, ['--bg-canvas', '--card', '--bg'], 3);
for (const c of LINES) add(`--so-line-${c}`, ['--bg-canvas'], 3);

// Code: VS Code's colors, leaning toward the text color in a color theme (css/code-colors.css).
const colorsCss = fs.readFileSync(new URL('../src/css/code-colors.css', import.meta.url), 'utf8');
for (const n of new Set(colorsCss.match(/--v[b\d]\d*(?=:)/g))) add(`color-mix(in srgb, var(${n}) var(--code-mix), var(--text))`, ['--code-bg'], 4.5);

// ---------- report ----------

const themes = [['light', null], ['dark', null]];
const themeCss = rules.filter((r) => r.file === 'css/themes.css');
const { PALETTES } = await import(new URL('../src/js/palettes.js', import.meta.url));
for (const p of PALETTES) themes.push([p.theme, p.id]);
let bad = 0;

const base = { light: varsOf('light', null), dark: varsOf('dark', null) };
const perTheme = [...base.dark.keys()].filter((k) => base.light.has(k) && base.light.get(k).value !== base.dark.get(k).value);

for (const [theme, palette] of themes) {
  const vars = varsOf(theme, palette);
  const low = [];
  let worst = { r: 99 };
  for (const [fg, bgs, min] of pairs) {
    const layers = bgs.map((b) => parse(`var(${b})`, vars));
    const f = parse(fg.startsWith('--') ? `var(${fg})` : fg, vars);
    const label = `${fg} on ${bgs.join(' + ')}`;
    if (!f || layers.some((l) => !l)) { low.push(`${label}: not a color this script can read`); continue; }
    const under = layers.reduce((a, b) => over(b, a), [255, 255, 255, 1]);
    const r = ratio(over(f, under), under);
    if (r / min < (worst.r / (worst.min || 1))) worst = { r, min, label };
    if (r < min) low.push(`${label}: ${r.toFixed(2)} (needs ${min})`);
    if (all) console.log(`${(palette || theme).padEnd(9)} ${r.toFixed(2).padStart(5)} / ${min}  ${label}`);
  }
  const p = (n, on) => { const b = parse(`var(${on})`, vars); return ratio(over(parse(`var(${n})`, vars), b), b).toFixed(1); };
  console.log(`\n${palette || `plain ${theme}`} (${theme}): text ${p('--text', '--bg')}, secondary ${p('--text-2', '--bg')}, hints ${p('--text-3', '--bg')}, accent ${p('--accent', '--bg')}, on accent ${p('--on-accent', '--accent')}`);
  if (palette) {
    if (!themeCss.some((r) => r.selectors.includes(`:root[data-palette="${palette}"]`))) low.push('no colors in css/themes.css');
    const left = perTheme.filter((k) => !vars.get(k).own);
    if (left.length) console.log(`  from plain ${theme}: ${left.join(', ')}`);
    bad += low.length;
  }
  if (low.length) console.log(low.map((l) => `  ${palette ? 'LOW' : 'low'} ${l}`).join('\n'));
  else console.log(`  all ${pairs.length} pairs pass; tightest is ${worst.label} at ${worst.r.toFixed(2)} (needs ${worst.min})`);
}

// White text on the accent only reads on plain light; use --on-accent.
for (const r of rules) {
  const bg = r.decls.get('background') || r.decls.get('background-color') || '';
  const fixed = /^(#fff(fff)?|white)$/i.test(r.decls.get('color') || '');
  const on = /^var\(--(accent|danger)\)$/.exec(bg);
  if (fixed && on) { bad++; console.log(`\nFIXED COLOR ${r.file}: ${r.selectors.join(', ')} has white text on --${on[1]}; use var(--on-${on[1]})`); }
}
console.log(bad ? `\n${bad} to fix` : '\nEvery color theme passes');
process.exit(bad ? 1 : 0);
