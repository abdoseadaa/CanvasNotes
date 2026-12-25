// The settings of what is selected in a drawing, or of what the chosen tool
// will draw. Every type shows only the settings it has.

import { h, svgEl } from './dom.js';
import { icon } from './icons.js';
import { STROKES, FILLS, NOTES, SIZES, SHAPES, LINEAR, HEADS, colorOf } from './draw-core.js';

const HAS_BG = new Set(['rect', 'diamond', 'ellipse', 'line', 'pen']);

/** Small line pictures for the buttons. */
function pic(...parts) {
  const s = svgEl('svg', { width: 20, height: 20, viewBox: '0 0 20 20', class: 'ic', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  for (const p of parts) s.append(typeof p === 'string' ? svgEl('path', { d: p }) : svgEl('path', p));
  return s;
}
const P = {
  thin: () => pic({ d: 'M4 10h12', 'stroke-width': 1.3 }),
  mid: () => pic({ d: 'M4 10h12', 'stroke-width': 2.6 }),
  thick: () => pic({ d: 'M4 10h12', 'stroke-width': 4.2 }),
  solid: () => pic('M3 10h14'),
  dash: () => pic({ d: 'M3 10h14', 'stroke-dasharray': '3.5 3.4' }),
  dot: () => pic({ d: 'M3 10h14', 'stroke-width': 2, 'stroke-dasharray': '0.1 3.4' }),
  ro0: () => pic('M3 13C7 5 12 17 17 7'),
  ro1: () => pic('M3 13C7 4 12 18 17 7', 'M3.5 11.5C8 5.5 11 16 16.5 8.5'),
  ro2: () => pic('M3 14C6 3 12 19 17 6', 'M3 11C9 4 10 18 17 9.5', 'M4 12.5C7 7 13 14 16 8'),
  sharp: () => pic('M4 16V4h12'),
  round: () => pic('M4 16v-5a7 7 0 0 1 7-7h5'),
  fsolid: () => pic({ d: 'M4 6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', fill: 'currentColor' }),
  hachure: () => pic('M4 6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', { d: 'M4 10l6-6M4.6 15.4L15.4 4.6M10 16l6-6', 'stroke-width': 1.1 }),
  cross: () => pic('M4 6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', { d: 'M4 10l6-6M4.6 15.4L15.4 4.6M10 16l6-6M10 4l6 6M4.6 4.6l10.8 10.8M4 10l6 6', 'stroke-width': 1 }),
  kSharp: () => pic('M3 15L9 5l8 8'),
  kCurve: () => pic('M3 15C5 3 13 3 17 13'),
  kElbow: () => pic('M3 15h7V5h7'),
  top: () => pic('M3 4h14', 'M7 8h6v4H7z'),
  middle: () => pic('M3 10h3M14 10h3', 'M7 8h6v4H7z'),
  bottom: () => pic('M3 16h14', 'M7 8h6v4H7z'),
  penEven: () => pic({ d: 'M3 14C7 4 12 17 17 6', 'stroke-width': 2.4 }),
  penVar: () => pic({ d: 'M3 14.5C6.5 4.5 11 18 17 6 12 15.5 7 3.5 3 14.5z', fill: 'currentColor', 'stroke-width': 0.8 }),
  penMark: () => pic({ d: 'M4 10h12', 'stroke-width': 8, 'stroke-opacity': 0.45, 'stroke-linecap': 'butt' }),
};
/** An arrow head at the right end (or left, for the start). */
function headPic(kind, start) {
  const D = {
    none: 'M3 10h14', arrow: 'M3 10h14M12.5 5.5L17 10l-4.5 4.5', triangle: 'M3 10h7', dot: 'M3 10h8', bar: 'M3 10h14M17 5v10', diamond: 'M3 10h5',
  };
  const X = { triangle: 'M10 5.5L17 10l-7 4.5z', dot: 'M11 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0z', diamond: 'M8 10l4.5-4L17 10l-4.5 4z' }[kind];
  const s = X ? pic(D[kind], { d: X, fill: 'currentColor' }) : pic(D[kind] || D.none);
  if (start) s.style.transform = 'scaleX(-1)';
  return s;
}
const HEAD_NAMES = { none: 'None', arrow: 'Arrow', triangle: 'Triangle', dot: 'Dot', bar: 'Bar', diamond: 'Diamond' };

/**
 * ed: { targets() elements, chosen() whether they are on the page (not just the
 * tool's), get(prop), set(prop, value, { live }), acts: { name: fn } }
 */
export function panelBody(ed) {
  const els = ed.targets();
  if (!els.length) return null;
  const types = new Set(els.map((el) => el.t));
  const some = (fn) => els.some(fn);
  const out = [];
  const section = (label, ...kids) => out.push(h('div', { class: 'dw-sec' }, h('div', { class: 'dw-sec-t' }, label), h('div', { class: 'dw-row' }, kids)));
  const btn = (on, label, pict, run) => h('button', { class: `dw-opt${on ? ' on' : ''}`, type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(!!on), onclick: run }, pict);
  const choose = (label, prop, opts) => {
    const now = ed.get(prop);
    section(label, opts.map(([v, name, pict]) => btn(now === v, name, pict(), () => ed.set(prop, v))));
  };
  const colors = (label, prop, list, kind) => {
    const now = ed.get(prop);
    const custom = /^#/.test(String(now || ''));
    const pick = h('input', { type: 'color', class: 'dw-color-in', 'aria-label': `${label}: custom color`, value: custom ? now : '#2f6fde' });
    pick.addEventListener('input', () => ed.set(prop, pick.value, { live: true }));
    pick.addEventListener('change', () => ed.set(prop, pick.value));
    section(label, h('div', { class: 'dw-colors' },
      list.map(([v, name]) => h('button', {
        class: `dw-sw${now === v ? ' on' : ''}${v === 'none' ? ' none' : ''}`, type: 'button', title: name, 'aria-label': name, 'aria-pressed': String(now === v),
        style: v === 'none' ? null : { background: colorOf(v, kind) }, onclick: () => ed.set(prop, v),
      })),
      h('label', { class: `dw-sw custom${custom ? ' on' : ''}`, title: 'Custom color', style: custom ? { background: now } : null }, custom ? null : icon('pipette', 12), pick)));
  };

  const onlyImages = types.size === 1 && types.has('image');
  if (!onlyImages) colors(types.size === 1 && types.has('note') ? 'Text' : 'Stroke', 's', STROKES, 's');
  if (some((el) => HAS_BG.has(el.t) && !el.hl)) colors('Background', 'bg', FILLS, 'bg');
  if (types.has('note')) colors('Note', 'nbg', NOTES, 'note');
  if (some((el) => (SHAPES.has(el.t) || el.t === 'line') && el.bg && el.bg !== 'none')) choose('Fill', 'fill', [['hachure', 'Lines', P.hachure], ['cross', 'Crossed lines', P.cross], ['solid', 'Solid', P.fsolid]]);
  if (types.has('pen')) choose('Pen', 'pen', [['even', 'Even line', P.penEven], ['var', 'Thicker and thinner', P.penVar], ['mark', 'Highlighter', P.penMark]]);
  const lined = some((el) => SHAPES.has(el.t) || LINEAR.has(el.t));
  if (lined || types.has('pen')) choose('Stroke width', 'sw', [[1, 'Thin', P.thin], [2, 'Medium', P.mid], [4, 'Thick', P.thick]]);
  if (lined) choose('Stroke style', 'ss', [['solid', 'Solid', P.solid], ['dash', 'Dashed', P.dash], ['dot', 'Dotted', P.dot]]);
  if (lined || types.has('note')) choose('Sloppiness', 'ro', [[0, 'Clean', P.ro0], [1, 'Hand-drawn', P.ro1], [2, 'Sketchy', P.ro2]]);
  if (some((el) => el.t === 'rect' || el.t === 'diamond' || el.t === 'note')) choose('Edges', 'ed', [['sharp', 'Sharp', P.sharp], ['round', 'Round', P.round]]);
  if (some((el) => LINEAR.has(el.t))) {
    choose(types.has('arrow') ? 'Arrow type' : 'Line type', 'kind', [['sharp', 'Straight', P.kSharp], ['curve', 'Curved', P.kCurve], ...(types.has('arrow') ? [['elbow', 'Right angles', P.kElbow]] : [])]);
  }
  if (types.has('arrow')) {
    const head = (prop, label, start) => btn(false, `${label}: ${HEAD_NAMES[ed.get(prop)] || 'Mixed'}`, h('span', { class: 'dw-head' }, headPic(ed.get(prop), start), icon('chevron-down', 12)), (e) => {
      ed.menu(e.currentTarget, HEADS.map((k) => ({ label: HEAD_NAMES[k], picture: headPic(k, start), active: ed.get(prop) === k, onClick: () => ed.set(prop, k) })));
    });
    section('Arrowheads', head('a0', 'Start', true), head('a1', 'End', false));
  }
  if (some((el) => el.t === 'text' || el.t === 'note' || el.text)) {
    choose('Font', 'font', [['hand', 'Hand-drawn', () => h('span', { class: 'dw-f hand' }, 'Aa')], ['sans', 'Normal', () => h('span', { class: 'dw-f' }, 'Aa')], ['code', 'Code', () => h('span', { class: 'dw-f code' }, '<>')]]);
    choose('Font size', 'fs', SIZES.map(([n, v]) => [v, { S: 'Small', M: 'Medium', L: 'Large', XL: 'Very large' }[n], () => h('span', { class: 'dw-f' }, n)]));
    if (some((el) => el.t !== 'arrow')) {
      const ta = ed.get('ta');
      const va = ed.get('va');
      const box = some((el) => SHAPES.has(el.t) || el.t === 'note');
      section('Text align',
        [['left', 'Left', 'text-align-start'], ['center', 'Center', 'text-align-center'], ['right', 'Right', 'text-align-end']].map(([v, n, i]) => btn(ta === v, n, icon(i, 16), () => ed.set('ta', v))),
        box ? h('span', { class: 'dw-gap' }) : null,
        box ? [['top', 'Top', P.top], ['middle', 'Middle', P.middle], ['bottom', 'Bottom', P.bottom]].map(([v, n, p]) => btn(va === v, n, p(), () => ed.set('va', v))) : null);
    }
  }
  const op = ed.get('op') ?? 100;
  const num = h('span', { class: 'dw-op-n' }, String(op));
  const range = h('input', { type: 'range', min: 5, max: 100, step: 5, value: op, class: 'dw-range', 'aria-label': 'Opacity' });
  range.addEventListener('input', () => { num.textContent = range.value; ed.set('op', +range.value, { live: true }); });
  range.addEventListener('change', () => ed.set('op', +range.value));
  section('Opacity', range, num);

  if (ed.chosen()) {
    const act = (name, label, ic) => btn(false, label, icon(ic, 16), () => ed.acts[name]());
    section('Layers', act('back', 'Send to back (Ctrl+Shift+[)', 'arrow-down-to-line'), act('backward', 'Send backward (Ctrl+[)', 'arrow-down'), act('forward', 'Bring forward (Ctrl+])', 'arrow-up'), act('front', 'Bring to front (Ctrl+Shift+])', 'arrow-up-to-line'));
    if (els.length > 1) {
      section('Align', act('alignL', 'Align left', 'align-start-vertical'), act('alignC', 'Center horizontally', 'align-center-vertical'), act('alignR', 'Align right', 'align-end-vertical'),
        act('alignT', 'Align top', 'align-start-horizontal'), act('alignM', 'Center vertically', 'align-center-horizontal'), act('alignB', 'Align bottom', 'align-end-horizontal'),
        els.length > 2 ? [act('spreadH', 'Space out horizontally', 'align-horizontal-distribute-center'), act('spreadV', 'Space out vertically', 'align-vertical-distribute-center')] : null);
    }
    const grouped = els.length > 1 && els.every((el) => el.g && el.g === els[0].g);
    section('Actions', act('duplicate', 'Duplicate (Ctrl+D)', 'copy'), act('remove', 'Delete', 'trash-2'),
      els.length > 1 && !grouped ? act('group', 'Group (Ctrl+G)', 'group') : null, some((el) => el.g) ? act('ungroup', 'Ungroup (Ctrl+Shift+G)', 'ungroup') : null,
      act('lock', 'Lock (Ctrl+Shift+L)', 'lock'));
  }
  return out;
}
