// Rows between "New board" and the list of boards in the sidebar, such as
// Today and Ask my notes.

import { h } from './dom.js';
import { icon } from './icons.js';

let box = null;

/**
 * Adds a row. order sorts the rows; extra is an optional element at the right
 * end (e.g. a small button). Returns the row's main button.
 */
export function addSideLink({ id, label, icon: name, title, order = 50, onclick, extra = null }) {
  const list = document.getElementById('board-list');
  if (!list) return null;
  if (!box) { box = h('div', { class: 'side-links' }); list.before(box); }
  const btn = h('button', { class: 'side-link', id, title, onclick }, icon(name, 16), h('span', {}, label));
  const row = h('div', { class: 'side-link-row', 'data-order': order }, btn, extra);
  const next = [...box.children].find((r) => +r.dataset.order > order);
  if (next) next.before(row); else box.append(row);
  return btn;
}
