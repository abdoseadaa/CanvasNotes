// Themes: plain light and dark, ten color themes (palettes.js, css/themes.css)
// and the picker.
//
// lib.theme stays 'system' | 'light' | 'dark', which older versions read too.
// lib.palettes = { light, dark } holds the color theme used with each, or ''
// for plain. So Paper is theme 'light' with palettes.light 'paper', and
// "Follow Windows" is theme 'system' with one choice for each.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, registerCommand, registerSettings } from '../api.js';
import { closeMenu } from '../ui.js';
import { PALETTES, validPalette } from '../palettes.js';

const root = document.documentElement;
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const CHOICES = {
  light: [{ id: '', label: 'Light', theme: 'light' }, ...PALETTES.filter((p) => p.theme === 'light')],
  dark: [{ id: '', label: 'Dark', theme: 'dark' }, ...PALETTES.filter((p) => p.theme === 'dark')],
};
let picker = null; // { close }

function chosen() {
  const lib = api.library();
  const p = lib.palettes && typeof lib.palettes === 'object' ? lib.palettes : {};
  return {
    theme: lib.theme === 'light' || lib.theme === 'dark' ? lib.theme : 'system',
    light: validPalette(p.light, 'light'),
    dark: validPalette(p.dark, 'dark'),
  };
}

const effective = (c) => (c.theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : c.theme);

function paint(theme, id) {
  root.dataset.theme = theme;
  if (id) root.dataset.palette = id;
  else delete root.dataset.palette;
}

function paintChosen() {
  const c = chosen();
  const theme = effective(c);
  paint(theme, c[theme]);
}

/** Shows the saved theme everywhere: the page, its button, and the window. */
export function applyTheme() {
  const c = chosen();
  paintChosen();
  const btn = document.getElementById('theme-btn');
  const label = c.theme === 'system' ? 'System' : CHOICES[c.theme].find((x) => x.id === c[c.theme]).label;
  btn.replaceChildren(icon({ system: 'monitor', light: 'sun', dark: 'moon' }[c.theme], 16), h('span', {}, `Theme: ${label}`));
  try { localStorage.setItem('cn-theme', JSON.stringify(c)); } catch (err) { console.error(err); } // read by theme-boot.js
  window.cn.setTheme(c.theme);
  window.cn.invoke('x:themes:set', c).catch((err) => console.error(err));
}

function save(change) {
  const lib = api.library();
  const { theme, light, dark } = { ...chosen(), ...change };
  lib.theme = theme;
  lib.palettes = { light, dark };
  applyTheme();
  api.saveLibrary();
}

// ---------- picker ----------

/** A tiny page in the theme's own colors. */
function mini(c) {
  const el = h('span', { class: 'tp-mini', 'data-theme': c.theme, 'aria-hidden': 'true' },
    h('span', { class: 'tp-side' }, h('i'), h('i'), h('i')),
    h('span', { class: 'tp-page' },
      h('b'), h('i'), h('i', { class: 'short' }),
      h('span', { class: 'tp-dots' }, h('u', { class: 'a' }), h('u', { class: 'y' }), h('u', { class: 'p' }), h('u', { class: 'g' }))));
  if (c.id) el.dataset.palette = c.id;
  return el;
}

/** The theme swatches and Follow Windows. onPick runs after a choice that needs no second one. */
function themeChooser(onPick) {
  const follow = h('input', { type: 'checkbox', class: 'switch-input', role: 'switch' });
  const groups = h('div', { class: 'tp-groups' });
  const row = h('label', { class: 'set-row tp-follow' },
    h('span', { class: 'set-text' },
      h('span', { class: 'set-label' }, 'Follow Windows'),
      h('span', { class: 'set-hint' }, 'One theme for light, one for dark')),
    follow, h('span', { class: 'switch', 'aria-hidden': 'true' }));

  const cols = () => getComputedStyle(groups.querySelector('.tp-grid')).gridTemplateColumns.split(' ').length;
  const swatches = () => [...groups.querySelectorAll('.tp-swatch')];
  const isOn = (c, x) => (c.theme === 'system' || c.theme === x.theme) && c[x.theme] === x.id;

  function mark() {
    const c = chosen();
    const sys = c.theme === 'system';
    follow.checked = sys;
    groups.querySelector('.tp-h-light').textContent = sys ? 'When Windows is light' : 'Light';
    groups.querySelector('.tp-h-dark').textContent = sys ? 'When Windows is dark' : 'Dark';
    for (const s of swatches()) s.setAttribute('aria-pressed', String(isOn(c, s.cnChoice)));
  }

  function current() {
    const c = chosen();
    const theme = effective(c);
    return swatches().find((s) => s.cnChoice.theme === theme && s.cnChoice.id === c[theme]);
  }

  /** One swatch is in the Tab order; the arrow keys reach the others. */
  function focusSwatch(s) {
    for (const x of swatches()) x.tabIndex = x === s ? 0 : -1;
    s.focus();
  }

  function pick(x) {
    const sys = chosen().theme === 'system';
    save({ [x.theme]: x.id, ...(sys ? {} : { theme: x.theme }) });
    // Following Windows takes two choices, so the picker stays open for the other.
    mark();
    if (!sys && onPick) onPick();
  }

  /** Back to the theme under keyboard focus, or the saved one. */
  function rest() {
    const s = document.activeElement;
    if (s && s.cnChoice && s.matches(':focus-visible')) paint(s.cnChoice.theme, s.cnChoice.id);
    else paintChosen();
  }

  for (const theme of ['light', 'dark']) {
    const head = h('div', { class: `tp-h tp-h-${theme}`, id: `tp-h-${theme}` });
    const grid = h('div', { class: 'tp-grid', role: 'group', 'aria-labelledby': `tp-h-${theme}` });
    for (const c of CHOICES[theme]) {
      const s = h('button', {
        class: 'tp-swatch',
        type: 'button',
        tabindex: '-1',
        onclick: () => pick(c),
        onfocus: () => { if (s.matches(':focus-visible')) paint(c.theme, c.id); },
        // Only a mouse that moves previews, not a swatch that opens under it.
        onpointermove: (e) => { if ((e.movementX || e.movementY) && root.dataset.palette !== c.id) paint(c.theme, c.id); },
      }, h('span', { class: 'tp-frame' }, mini(c)), h('span', { class: 'tp-name' }, h('span', {}, c.label), icon('check', 13)));
      s.cnChoice = c;
      grid.append(s);
    }
    groups.append(head, grid);
  }
  groups.addEventListener('pointerleave', rest);

  groups.addEventListener('keydown', (e) => {
    const list = swatches();
    const i = list.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols(), ArrowUp: -cols() }[e.key];
    let to = null;
    if (step) to = i + step;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = list.length - 1;
    if (to == null || i < 0) return;
    e.preventDefault();
    if (list[to]) focusSwatch(list[to]);
  });

  follow.addEventListener('change', () => {
    save({ theme: follow.checked ? 'system' : effective(chosen()) });
    mark();
  });
  follow.addEventListener('focus', paintChosen);

  mark();
  (current() || swatches()[0]).tabIndex = 0;
  return { nodes: [groups, row], focus: () => focusSwatch(current() || swatches()[0]) };
}

export function openThemePicker() {
  if (picker) { picker.close(); return; }
  closeMenu();
  const btn = document.getElementById('theme-btn');
  const back = document.activeElement;
  const c = themeChooser(() => close());
  const pop = h('div', { class: 'popover theme-pop', role: 'dialog', 'aria-label': 'Theme' }, h('div', { class: 'pop-title' }, 'Theme'), c.nodes);

  const off = (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) close(); };
  const key = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  function close() {
    if (!picker) return;
    picker = null;
    document.removeEventListener('pointerdown', off, true);
    document.removeEventListener('keydown', key, true);
    pop.remove();
    btn.setAttribute('aria-expanded', 'false');
    paintChosen();
    if (back && back.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true });
  }

  document.body.append(pop);
  const r = btn.getBoundingClientRect();
  if (r.width && r.right > 0 && getComputedStyle(btn).visibility !== 'hidden') {
    pop.style.left = `${Math.max(8, Math.round(r.left))}px`;
    pop.style.bottom = `${Math.round(innerHeight - r.top + 6)}px`;
    pop.style.maxHeight = `${Math.round(r.top - 14)}px`;
  } else {
    pop.classList.add('centered'); // the sidebar is hidden
  }
  picker = { close };
  btn.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', off, true);
  document.addEventListener('keydown', key, true);
  c.focus();
}

/** Called by app.js once the library is loaded, before the features. */
export function startThemes() {
  const btn = document.getElementById('theme-btn');
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', openThemePicker);
  darkQuery.addEventListener('change', applyTheme);
  registerCommand({ id: 'app.theme', label: 'Change theme', icon: 'palette', run: openThemePicker });
  applyTheme();
}

export function setup() {
  registerSettings({
    tab: 'look', id: 'theme', title: 'Theme', order: 10,
    find: () => [
      { label: 'Theme', hint: 'Light, dark and ten color themes', kw: `colors appearance ${PALETTES.map((p) => p.label).join(' ')}` },
      { label: 'Follow Windows', hint: 'One theme for light, one for dark', kw: 'system automatic dark light' },
    ],
    render: () => themeChooser().nodes,
  });
}
