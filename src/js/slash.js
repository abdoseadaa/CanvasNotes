import { h } from './dom.js';
import { icon } from './icons.js';
import { getInserts } from './api.js';

export const SLASH_ITEMS = [
  { key: 'p', label: 'Text', icon: 'type', kw: 'text paragraph plain' },
  { key: 'h1', label: 'Heading 1', icon: 'heading-1', kw: 'title big h1 #' },
  { key: 'h2', label: 'Heading 2', icon: 'heading-2', kw: 'subtitle h2 ##' },
  { key: 'bullet', label: 'Bulleted list', icon: 'list', kw: 'bullet list ul -' },
  { key: 'quote', label: 'Quote', icon: 'quote', kw: 'quote blockquote >' },
  { key: 'checklist', label: 'Checklist', icon: 'list-checks', kw: 'todo task check box []' },
  { key: 'table', label: 'Table', icon: 'table', kw: 'grid spreadsheet rows columns cells' },
  { key: 'sticky', label: 'Sticky note', icon: 'sticky-note', kw: 'note callout post it' },
  { key: 'image', label: 'Image', icon: 'image', kw: 'picture photo upload file' },
  { key: 'video', label: 'Video link', icon: 'clapperboard', kw: 'youtube vimeo embed link movie' },
  { key: 'audio', label: 'Voice note', icon: 'mic', kw: 'record audio voice sound microphone' },
  { key: 'drawing', label: 'Drawing', icon: 'pencil', kw: 'sketch draw pen diagram flowchart shapes whiteboard excalidraw' },
  { key: 'divider', label: 'Divider', icon: 'minus', kw: 'line separator hr' },
  { key: 'boardlink', label: 'Link to board', icon: 'link-2', kw: 'board page mention link @' },
];

// Built-in entries plus the ones features register (keys 'x:<id>').
const allItems = () => [...SLASH_ITEMS, ...getInserts('slash').map((x) => ({ key: `x:${x.id}`, label: x.label, icon: x.icon, kw: x.kw || '' }))];

// Best matches first: the entry's own keyword ("/ai"), then a word that starts
// with what was typed, then anything that contains it.
function rank(s, query) {
  if ((s.kw || '').toLowerCase().split(' ')[0] === query) return 0;
  return ` ${s.label} ${s.kw}`.toLowerCase().includes(` ${query}`) ? 1 : 2;
}

/** The "/" insert menu. Keyboard is driven by the caller through handleKey. */
export function openSlash(anchorEl, onPick, onClose) {
  const m = h('div', { class: 'menu slash', role: 'listbox', 'aria-label': 'Insert' });
  let items = allItems();
  let idx = 0;
  let open = true;

  function draw() {
    m.replaceChildren(...(items.length
      ? items.map((s, i) => h('button', {
        class: `menu-item${i === idx ? ' on' : ''}`,
        role: 'option',
        onpointerdown: (e) => { e.preventDefault(); onPick(s.key); },
        onmousemove: () => { if (idx !== i) { idx = i; mark(); } },
      }, icon(s.icon, 16), h('span', {}, s.label)))
      : [h('div', { class: 'menu-empty' }, 'No matches')]));
  }
  function mark() {
    [...m.children].forEach((ch, i) => ch.classList.toggle('on', i === idx));
    const cur = m.children[idx];
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }
  function place() {
    const r = anchorEl.getBoundingClientRect();
    const mh = m.offsetHeight;
    let y = r.bottom + 4;
    if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 4);
    m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
    m.style.top = `${y}px`;
  }

  document.body.append(m);
  draw();
  place();

  const api = {
    isOpen: () => open,
    update(q) {
      const query = (q || '').trim().toLowerCase();
      items = allItems().filter((s) => !query || `${s.label} ${s.kw}`.toLowerCase().includes(query));
      if (query) items = items.map((s) => [s, rank(s, query)]).sort((a, b) => a[1] - b[1]).map(([s]) => s);
      idx = 0;
      draw();
      place();
    },
    handleKey(e) {
      if (e.key === 'ArrowDown') { idx = (idx + 1) % Math.max(1, items.length); mark(); return true; }
      if (e.key === 'ArrowUp') { idx = (idx - 1 + items.length) % Math.max(1, items.length); mark(); return true; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (items[idx]) { onPick(items[idx].key); return true; }
        return false;
      }
      if (e.key === 'Escape') { api.close(); return true; }
      return false;
    },
    close() {
      if (!open) return;
      open = false;
      m.remove();
      onClose && onClose();
    },
  };
  return api;
}
