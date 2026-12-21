// A small popover that asks for a web address, used by the web clipper and embeds.

import { h } from './dom.js';
import { closeMenu } from './ui.js';

/**
 * Opens next to `rect`. parse(text) returns { error } to stay open, or the
 * value to resolve with. `extra` is an element shown under the address.
 * Resolves with the value, or null when closed.
 */
export function askWeb(rect, { side = 'below', title, value = '', button, hint, extra = null, parse }) {
  return new Promise((resolve) => {
    closeMenu();
    const input = h('input', { class: 'pop-input', type: 'text', inputmode: 'url', placeholder: 'https://…', spellcheck: 'false', 'aria-label': title, value });
    const err = h('div', { class: 'pop-err', role: 'alert' });
    const btn = h('button', { class: 'btn primary' }, button);
    const pop = h('div', { class: 'popover', role: 'dialog', 'aria-label': title },
      h('div', { class: 'pop-title' }, title), h('div', { class: 'pop-row' }, input, btn), err, extra, hint ? h('div', { class: 'pop-hint' }, hint) : null);
    document.body.append(pop);
    const p = pop.getBoundingClientRect();
    const x = side === 'right' ? rect.right + 10 : rect.left;
    let y = side === 'right' ? rect.top : rect.bottom + 6;
    if (side !== 'right' && y + p.height > innerHeight - 8) y = rect.top - p.height - 6;
    pop.style.left = `${Math.round(Math.max(8, Math.min(x, innerWidth - p.width - 8)))}px`;
    pop.style.top = `${Math.round(Math.max(8, Math.min(y, innerHeight - p.height - 8)))}px`;

    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key, true);
      pop.remove();
      resolve(v);
    };
    const submit = () => {
      const v = parse(input.value);
      if (v && v.error) { err.textContent = v.error; input.focus(); return; }
      finish(v);
    };
    btn.addEventListener('click', submit);
    input.addEventListener('input', () => { err.textContent = ''; });
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      if (e.key === 'Enter' && e.target === input) { e.preventDefault(); e.stopPropagation(); submit(); }
    };
    const away = (e) => { if (!pop.contains(e.target)) finish(null); };
    document.addEventListener('keydown', key, true);
    setTimeout(() => { if (!done) document.addEventListener('pointerdown', away, true); });
    input.focus();
    if (value) input.select();
  });
}

/** Where to open it from a command: near the middle of the board. */
export function boardRect() {
  const el = document.getElementById('view');
  const r = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  return { left: x - 200, right: x + 200, top: y - 180, bottom: y - 140, center: { x, y } };
}
