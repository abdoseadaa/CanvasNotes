// Screen snips: Ctrl+Alt+S anywhere (registered in main/features/snip.js), the
// command palette, the "/" menu or the Space toolbar. The snipped area becomes
// an image on the open board.

import { newItem } from '../model.js';
import { toast } from '../ui.js';

let busy = false;

/** Turns a snip result from the main process into an image item. */
export function snipItem(r) {
  if (!r || !r.file) return null;
  const dpr = r.w ? Math.round((r.iw / r.w) * 100) / 100 : 1;
  return newItem('image', { file: r.file, iw: r.iw, ih: r.ih, w: Math.max(60, Math.min(r.w || r.iw, 480)), ...(dpr > 1 ? { dpr } : {}) });
}

/** Lets you snip the screen. Resolves with an image item, or null if cancelled. */
export async function snipScreen() {
  if (busy) return null;
  busy = true;
  try {
    const r = await window.cn.invoke('x:snip:start');
    if (r && r.error) { toast(r.error); return null; }
    return snipItem(r);
  } catch (err) {
    console.error(err);
    toast('The screen couldn\'t be captured.');
    return null;
  } finally {
    busy = false;
  }
}
