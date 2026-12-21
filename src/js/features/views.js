// Kanban and Calendar around the views themselves: commands, "Add to Kanban"
// in block menus, and pasting copied blocks into them.

import { api, registerCommand, registerItemActions } from '../api.js';
import { toast } from '../ui.js';
import { addToKanban, inKanban } from '../kanban.js';
import { pastedBlocks } from '../tidy-select.js';

export function setup() {
  registerCommand({ id: 'view.kanban', label: 'Switch to Kanban view', icon: 'square-kanban', keys: 'Ctrl+3', run: () => api.setMode('kanban') });
  registerCommand({ id: 'view.calendar', label: 'Switch to Calendar view', icon: 'calendar-days', keys: 'Ctrl+4', run: () => api.setMode('calendar') });

  registerItemActions((items, { board }) => {
    if (!board || !items.length || !items.every((it) => (it.type === 'text' || it.type === 'sticky') && String(it.text || '').trim())) return [];
    if (items.every(inKanban)) return [];
    return [{
      label: 'Add to Kanban', icon: 'square-kanban', task: true,
      onClick: () => {
        addToKanban(board, items);
        api.change();
        toast('Added to Kanban', 5000, { label: 'Show', onClick: () => api.setMode('kanban') });
      },
    }];
  });

  // Blocks copied in Tidy (tidy-select.js) paste as blocks here too.
  window.addEventListener('paste', (e) => {
    if (e.defaultPrevented || !['kanban', 'calendar'].includes(api.mode())) return;
    const ae = document.activeElement;
    if (ae && (ae.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))) return;
    if (document.querySelector('.popover, .modal, .palette, .ai-page, .up-page')) return;
    const items = pastedBlocks(e.clipboardData);
    if (!items || !items.length) return;
    e.preventDefault();
    e.stopPropagation();
    api.insertItems(items);
  }, true);
}
