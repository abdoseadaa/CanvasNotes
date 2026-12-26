// Settings: one page over the board area, with tabs in place of the sidebar
// and a search over every setting.
//
// Sections come from registerSettings() in api.js, each shown as a card. A
// feature with a page of its own (AI, Weekly recap, About) fills a whole tab with
// registerSettingsTab(). openSettings('ai') opens at a tab.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand, getSettings, getSettingsTab } from '../api.js';
import { closeMenu } from '../ui.js';

const TABS = [
  { id: 'general', label: 'General', icon: 'settings', sub: 'How CanvasNotes runs on this PC, and its version.' },
  { id: 'account', label: 'Account', icon: 'cloud', sub: 'The same boards on all your PCs.' },
  { id: 'look', label: 'Appearance', icon: 'palette', sub: 'The theme, and what is behind your boards.' },
  { id: 'editing', label: 'Editing', icon: 'pencil-line', sub: 'How boards behave while you work on them.' },
  { id: 'planning', label: 'Planning', icon: 'calendar-check', sub: 'Reminders for due dates, and daily notes.' },
  { id: 'privacy', label: 'Privacy', icon: 'lock', sub: 'Boards you lock with a password.' },
  { id: 'ai', label: 'AI', icon: 'sparkles', sub: 'Write, summarize, tidy up and ask about your notes, read images and transcribe voice notes, with your own Anthropic or OpenAI key.' },
  { id: 'recap', label: 'Weekly recap', icon: 'calendar-range', sub: 'What changed on your boards, what moved forward, and what is still open.' },
  { id: 'about', label: 'About', icon: 'info', sub: 'The person behind CanvasNotes.' },
];

let page = null; // { el, nav, tab, off, show }

export function closeSettings() {
  if (!page) return;
  const p = page;
  page = null;
  p.off();
  p.el.remove();
  p.nav.remove();
  document.getElementById('app').classList.remove('in-settings');
  const v = document.getElementById('view');
  if (v && !document.querySelector('#main > .ai-page')) v.removeAttribute('inert');
}

// ---------- what can be found ----------

/** [{ tab, label, hint, kw, title }] for every setting. */
function index() {
  const out = [];
  for (const t of TABS) {
    const whole = getSettingsTab(t.id);
    if (whole) for (const e of whole.find()) out.push({ tab: t.id, title: '', ...e });
    for (const s of getSettings(t.id)) for (const e of s.find()) out.push({ tab: t.id, title: s.title, ...e });
  }
  return out;
}

function search(list, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const score = (e) => {
    const label = e.label.toLowerCase();
    const tab = TABS.find((t) => t.id === e.tab);
    const rest = `${e.hint || ''} ${e.kw || ''} ${e.title} ${tab.label}`.toLowerCase();
    let n = 0;
    for (const w of words) {
      if (label.startsWith(w)) n += 4; else if (label.includes(w)) n += 3; else if (rest.includes(w)) n += 1; else return 0;
    }
    return n;
  };
  return list.map((e) => [score(e), e]).filter(([n]) => n).sort((a, b) => b[0] - a[0]).map(([, e]) => e);
}

// ---------- the page ----------

/** Opens Settings at a tab. opts go to that tab; opts.find is the label of a setting to point at. */
export function openSettings(tab = 'general', opts = {}) {
  closeMenu();
  if (page) { page.show(tab, opts); return; }
  const main = document.getElementById('main');
  const side = document.getElementById('sidebar');
  if (!main || !side) return;
  const b = api.board();

  const field = h('input', { class: 'pop-input st-search', type: 'search', placeholder: 'Search settings', spellcheck: 'false', 'aria-label': 'Search settings' });
  const tabBtns = TABS.map((t) => h('button', {
    class: 'st-tab', role: 'tab', 'data-tab': t.id, onclick: () => { field.value = ''; show(t.id); },
  }, icon(t.icon, 16), h('span', {}, t.label)));
  const list = h('div', { class: 'st-tabs', role: 'tablist', 'aria-label': 'Settings', 'aria-orientation': 'vertical' }, tabBtns);
  const nav = h('div', { id: 'st-nav' }, h('div', { class: 'st-nav-title' }, 'Settings'), h('div', { class: 'st-find' }, icon('search', 15), field), list);

  const col = h('div', { class: 'ai-col' });
  const scroll = h('div', { class: 'ai-scroll', role: 'tabpanel' }, col);
  const el = h('section', { class: 'ai-page in-page st-page', 'aria-label': 'Settings' },
    h('header', { class: 'ai-page-bar' },
      h('button', { class: 'ai-back', onclick: closeSettings, title: 'Back (Esc)' }, icon('arrow-left', 16), h('span', {}, b ? `Back to ${b.title || 'Untitled'}` : 'Back'))),
    scroll);

  let leave = null; // cleanup of the tab on screen
  let turn = 0;
  const clear = () => { if (leave) { const f = leave; leave = null; f(); } turn++; };

  const head = (ic, title, sub) => h('div', { class: 'ai-page-head' },
    h('div', { class: 'ai-page-icon' }, icon(ic, 22)),
    h('div', {}, h('h1', { class: 'ai-page-title' }, title), sub ? h('p', { class: 'ai-page-sub' }, sub) : null));

  function mark(id) {
    tabBtns.forEach((t) => {
      const sel = t.dataset.tab === id;
      t.classList.toggle('on', sel);
      t.setAttribute('aria-selected', String(sel));
      t.tabIndex = sel || (!id && t === tabBtns[0]) ? 0 : -1;
    });
  }

  function show(id, o = {}) {
    const t = TABS.find((x) => x.id === id) || TABS[0];
    clear();
    mark(t.id);
    const body = h('div', { class: `ai-body in-${t.id}` });
    col.replaceChildren(head(t.icon, t.label, t.sub), body);
    scroll.scrollTop = 0;
    const whole = getSettingsTab(t.id);
    if (whole) leave = whole.mount(body, o) || null;
    for (const s of getSettings(t.id)) {
      body.append(h('section', { class: 'ai-card st-card', 'data-section': s.id },
        h('div', { class: 'st-head' }, h('h2', {}, s.title), s.hint ? h('p', { class: 'ai-hint' }, s.hint) : null),
        s.render()));
    }
    if (o.find) pointAt(body, o.find);
  }

  /** Scrolls to a setting and lights it up. Some tabs fill in a moment after they open. */
  function pointAt(body, label) {
    const mine = turn;
    const until = Date.now() + 3000;
    const look = () => {
      if (mine !== turn || !body.isConnected) return;
      const hit = [...body.querySelectorAll('.set-label, .ai-field-label, .ai-section, h2, summary')].find((x) => x.textContent.trim() === label);
      if (!hit) { if (Date.now() < until) setTimeout(look, 80); return; }
      const row = hit.closest('.set-row, .ai-field, .ai-details, .bgp-slide, .ai-limit-row, .ai-card') || hit;
      row.scrollIntoView({ block: row.offsetHeight > scroll.clientHeight * 0.8 ? 'start' : 'center' });
      row.classList.add('st-lit');
      setTimeout(() => row.classList.remove('st-lit'), 1800);
    };
    look();
  }

  // ---------- search ----------

  let all = null;
  function results() {
    const q = field.value.trim();
    if (!q) { show('general'); return; }
    clear();
    mark(null);
    all ||= index();
    const hits = search(all, q).slice(0, 40);
    const tabs = TABS.filter((t) => hits.some((x) => x.tab === t.id));
    col.replaceChildren(head('search', `Results for "${q}"`, hits.length ? null : 'No setting matches that.'),
      h('div', { class: 'ai-body' }, tabs.map((t) => h('section', { class: 'ai-card st-card' },
        h('div', { class: 'st-head' }, h('h2', {}, t.label)),
        hits.filter((x) => x.tab === t.id).map((x) => h('button', { class: 'st-hit', onclick: () => go(x) },
          h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, x.label), x.hint ? h('span', { class: 'set-hint' }, x.hint) : null),
          icon('chevron-right', 15)))))));
  }
  const go = (x) => { field.value = ''; show(x.tab, { find: x.label }); };
  field.addEventListener('focus', () => { all = null; });
  field.addEventListener('input', results);
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (field.value) { field.value = ''; show('general'); } else closeSettings();
    } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
      const first = col.querySelector('.st-hit');
      if (first) { e.preventDefault(); if (e.key === 'Enter') first.click(); else first.focus(); }
    }
  });
  col.addEventListener('keydown', (e) => {
    if (!e.target.classList.contains('st-hit') || !/^Arrow(Up|Down)$/.test(e.key)) return;
    e.preventDefault();
    const rows = [...col.querySelectorAll('.st-hit')];
    const to = rows[rows.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (to) to.focus(); else if (e.key === 'ArrowUp') field.focus();
  });
  list.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const i = tabBtns.indexOf(document.activeElement);
    if (!step || i < 0) return;
    e.preventDefault();
    const to = tabBtns[(i + step + TABS.length) % TABS.length];
    to.click();
    to.focus();
  });

  // ---------- open and close ----------

  const onTop = () => [...document.querySelectorAll('#main > .ai-page')].pop() === el;
  const key = (e) => {
    if (!onTop() || document.querySelector('.menu, .popover, .palette, .modal')) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); field.focus(); field.select(); return; }
    if (e.key !== 'Escape' || (e.target.closest && e.target.closest('input:not([type="checkbox"]):not([type="range"]), select, textarea'))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closeSettings();
  };
  document.addEventListener('keydown', key, true);
  const offs = [on('board:opened', closeSettings), on('board:locked', closeSettings), on('page:close', closeSettings)];
  main.append(el);
  side.append(nav);
  document.getElementById('app').classList.add('in-settings');
  const v = document.getElementById('view');
  if (v) v.setAttribute('inert', '');
  page = { el, nav, show, off: () => { clear(); offs.forEach((f) => f()); document.removeEventListener('keydown', key, true); } };
  show(tab, opts);
  const at = tabBtns.find((t) => t.classList.contains('on'));
  if (at) at.focus({ preventScroll: true });
}

export function setup() {
  const foot = document.querySelector('.side-foot');
  if (foot) foot.insertBefore(h('button', { class: 'side-foot-btn', id: 'settings-btn', onclick: () => openSettings() }, icon('settings', 16), h('span', {}, 'Settings')), document.getElementById('trash-btn'));
  registerCommand({ id: 'app.settings', label: 'Settings', icon: 'settings', run: () => openSettings() });
}
