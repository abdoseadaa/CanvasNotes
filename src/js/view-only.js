// A board someone else shared for viewing. Nothing typed, dragged or pasted
// gets onto it: this module stops it on the way in, css/share.css hides the
// tools, and app.js puts back whatever still gets through. The server refuses
// changes in any case, so this is about not letting someone type for nothing.

import { toast } from './ui.js';

const FIELDS = '[contenteditable="true"], textarea, input';
const CLICKABLE = 'button, a, input, textarea, select, video, audio, iframe, summary, [role="slider"], .wave, .minimap, .zoombar';
const NOTE = 'You can only view this board';

let on = false;
let told = 0;
export let touched = 0; // when this person last did something on the board
export const forget = () => { touched = 0; };

export function sayViewOnly(force = false) {
  if (Date.now() - told < (force ? 1500 : 6000)) return;
  told = Date.now();
  toast(NOTE, 2200);
}

const area = () => document.getElementById('view');
const onBoard = (t) => !!t && !!t.closest && !!t.closest('#view, #board-title, .dbr, .dw-window');
/** Also when nothing has the focus: then keys go to the board. */
const forBoard = (t) => onBoard(t) || t === document.body || t === document || t === document.documentElement;

function freeze() {
  for (const el of document.querySelectorAll(`#view :is(${FIELDS}), .dbr :is(${FIELDS})`)) {
    if (el.isContentEditable) el.setAttribute('contenteditable', 'false');
    else if (!/^(checkbox|radio|range|button|submit)$/.test(el.type) && !el.readOnly) el.readOnly = true;
  }
}
const watch = new MutationObserver(freeze);

/** Call after the open board or this person's role on it changed, before the board is drawn. */
export function setViewOnly(v) {
  on = v;
  document.getElementById('app').classList.toggle('view-only', v);
  document.getElementById('board-title').readOnly = v;
  watch.disconnect();
  if (v) { watch.observe(area(), { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] }); watch.observe(document.body, { childList: true }); freeze(); }
}

const stop = (e, tell = true) => { e.preventDefault(); e.stopImmediatePropagation(); if (tell) sayViewOnly(); };

export function setupViewOnly() {
  const listen = (type, fn) => window.addEventListener(type, (e) => { if (on) fn(e); }, true);
  listen('beforeinput', (e) => { if (onBoard(e.target)) stop(e); });
  listen('cut', (e) => { if (forBoard(e.target)) stop(e); });
  listen('paste', (e) => { if (forBoard(e.target)) stop(e); });
  listen('drop', (e) => { if (forBoard(e.target)) stop(e); });
  listen('keydown', (e) => {
    if (!forBoard(e.target)) return;
    touched = Date.now();
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (['x', 'v', 'd', 'b', 'i', 'u', 'g', 'z', 'y', 'enter', 'backspace', 'delete'].includes(k)) stop(e);
      return;
    }
    if (e.altKey) return;
    const button = e.target.closest && e.target.closest('button, a, summary, video, audio, [role="button"]');
    if (k === 'backspace' || k === 'delete') stop(e);
    else if ((k === 'enter' || k === ' ') && button) return;
    else if (k === 'enter') stop(e, false);
    // A letter picks a tool or starts a text. The space bar moves the view.
    else if (k.length === 1 && k !== ' ' && k !== '?') stop(e, onBoard(e.target) && e.target !== area());
  });
  listen('pointerdown', (e) => {
    if (e.target.closest && !e.target.closest('#sidebar, #topbar, .sh-modal')) touched = Date.now(); // also in a menu or a dialog of the board
    if (!onBoard(e.target)) return;
    if (e.button !== 0 || e.target.closest(CLICKABLE)) return;
    // In Space a drag on a card would move it. Text in it can still be selected.
    if (e.target.closest('.space .sitem, .blk-free')) e.stopPropagation();
  });
  listen('dblclick', (e) => { if (e.target.closest && e.target.closest('.space, .dw') && !e.target.closest(CLICKABLE)) e.stopPropagation(); });
}
