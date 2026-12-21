// Card colors. Any card can carry `it.color`, a name from TINTS. Stickies
// always have one (it is their paper color); other cards get a soft
// background tint. The colors are CSS variables, so they follow the theme.

import { STICKY_COLORS } from './model.js';

export const TINTS = STICKY_COLORS;

/** Item types that can take a tint (stickies use it as their own color). */
export const TINTABLE = ['text', 'sticky', 'checklist', 'audio', 'video', 'drawing', 'soundpin'];

export const tintVar = (c) => `var(--st-${TINTS.includes(c) ? c : 'yellow'})`;
export const tintDot = (c) => `var(--st-${TINTS.includes(c) ? c : 'yellow'}-d)`;

/** Puts the tint classes of an item on its widget element (not for stickies). */
export function applyTint(el, it) {
  if (!el || !it || it.type === 'sticky') return;
  for (const c of TINTS) el.classList.remove(`tint-${c}`);
  const on = TINTABLE.includes(it.type) && TINTS.includes(it.color);
  el.classList.toggle('tint', on);
  if (on) el.classList.add(`tint-${it.color}`);
}
