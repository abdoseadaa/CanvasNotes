// The request block: write an HTTP request, send it and read the answer.
//
// request-core.js has the data (and cURL), main/features/request.js sends it.
// Nothing is sent until Send is pressed. Answers stay in memory, by item id, so
// a redraw or another view keeps them; "Add to page" puts one on the board as a
// code block. Tokens never go in the board: a header or `auth` holds the id of
// a value the main process keeps encrypted, for the origin it was entered for:
// others may write on a shared board and change the address under it.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerInsert, registerCommand, registerItemActions, registerLineShortcut } from '../api.js';
import { newItem } from '../model.js';
import { openMenu, toast } from '../ui.js';
import { highlight, cached } from '../code-highlight.js';
import { PLAIN } from '../code-langs.js';
import { dataIn, live, readText, stateOf, typeOf } from '../request-live.js';
import { codeWidget, codeLayer } from './code.js';
import { addNear, commit } from './ai-write-place.js';
import { answered, useMenu } from './request-data.js';
import { askFirst } from '../ask-first.js';
import { othersWrite } from '../shared-boards.js';
import {
  METHODS, fullUrl, getParams, setParams, sendable, requestHttp, parseCurl, toCurl, looksLikeCurl, isSecretName, requestLine, prettyJson, fmtMs, fmtSize,
} from '../request-core.js';

const TO_PAGE = 200000; // characters

const exporting = () => document.body.classList.contains('xp');
const arr = (v) => (Array.isArray(v) ? v : []);

/** Can others write on the open board? */
const shared = () => othersWrite(api.openId());

const keep = (value, url) => window.cn.invoke('x:request:keep', value, fullUrl(url));

const secretIds = (s) => [...s.headers.map((r) => r.secret), s.auth && s.auth.secret].filter(Boolean);

/**
 * Tokens that were saved for another address (r is the main process's answer):
 * asks, and ties them to this one after a yes. what: 'send' | 'copy' | 'show'.
 */
async function allowOrigin(r, url, what) {
  if (!r.to) { toast('Add an address first.'); return false; }
  const from = r.from.filter(Boolean);
  const many = r.ids.length > 1;
  const it = many ? 'them' : 'it';
  const was = from.length
    ? `${many ? 'The tokens in this request were' : 'This token was'} saved for ${from.join(' and ')}.`
    : `${many ? 'The tokens in this request have' : 'This token has'} no address yet.`;
  const ask = { send: [`Send ${it} to ${r.to}?`, 'Send'], copy: [`Copy ${it} in a command for ${r.to}?`, 'Copy'], show: [`Show ${it} in a request to ${r.to}?`, 'Show'] }[what];
  const ok = await askFirst(from.length ? 'A different address' : 'A new address', [was, ask[0], ...(shared() ? ['Others can change this board, so check that the address is right.'] : [])], ask[1]);
  if (ok) await window.cn.invoke('x:request:bind', r.ids, url);
  return ok;
}

/** Tokens in plain text, for a request to `url`: { id: value }, or null when the person said no. */
async function reveal(ids, url, what) {
  const opts = { shared: shared() };
  for (let asked = false; ; asked = true) {
    const r = await window.cn.invoke('x:request:reveal', ids, url, opts);
    if (r.values) return r.values;
    if (asked || !(await allowOrigin(r, url, what))) return null;
  }
}

/** The secrets of a request from parseCurl() go to the main process; only their ids stay. */
async function putAway(req) {
  for (const r of [...req.headers, req.auth]) {
    if (!r.secret) continue;
    r.secret = await keep(r.secret.v, req.url);
    if (r !== req.auth) r.hide = true;
  }
  return req;
}

/** A cURL command as the parts of an item, or null after saying why not. */
async function fromCurl(text) {
  const r = parseCurl(text);
  if (r.error) { toast(r.error, 6000); return null; }
  try { await putAway(r.req); } catch (err) { console.error(err); toast('The token couldn\'t be saved.'); return null; }
  if (r.warn) toast(r.warn, 7000);
  const { title, ...parts } = r.req;
  return parts;
}

async function copyCurl(it) {
  const s = sendable(it);
  if (!s.url) { toast('Add an address first.'); return; }
  const ids = secretIds(s);
  const plain = ids.length ? await reveal(ids, s.url, 'copy') : {};
  if (!plain) return;
  for (const r of [...s.headers, s.auth]) if (r && r.secret) r.v = plain[r.secret] || '';
  try { await navigator.clipboard.writeText(toCurl(s)); } catch { toast('Couldn\'t copy.'); return; }
  toast(ids.some((id) => !plain[id]) ? 'Copied, without a token that isn\'t saved on this PC' : ids.length ? 'Copied, with your token in it' : 'Copied as cURL', 3000);
}

/**
 * Sends a request, wherever its block is, and shows the answer there. Only for
 * a press of Send or a refresh button. Returns the answer, or null when it
 * wasn't sent.
 */
export async function sendRequest(it) {
  const st = stateOf(it);
  if (st.run) return null;
  const run = `${it.id}-${Date.now()}`;
  const paint = () => { if (st.paint) st.paint(); }; // perhaps in another view by now
  st.run = run;
  if (st.settle) await st.settle();
  const s = sendable(it);
  if (!s.url) {
    st.run = null;
    st.res = { ok: false, error: String(it.url || '').trim() ? 'That address isn\'t valid.' : 'Type an address first.' };
    paint();
    return null;
  }
  paint();
  let r;
  try {
    // What was asked about is what goes out, whatever happens to the board meanwhile.
    const go = () => window.cn.invoke('x:request:send', run, { ...s, follow: it.follow !== false }, { shared: shared() });
    r = await go();
    if (r.code === 'secret-origin') r = await allowOrigin(r, s.url, 'send') ? (st.run === run ? await go() : r) : { ok: false, error: 'Not sent. The token was saved for another address.' };
  } catch (err) { console.error(err); r = { ok: false, error: 'The request couldn\'t be sent.' }; }
  if (st.run !== run) return null; // the board was locked meanwhile
  st.run = null;
  st.res = r;
  st.view = 'body';
  st.tall = false;
  paint();
  try { answered(it); } catch (err) { console.error(err); }
  return r;
}

// ---------- the block ----------

export function requestWidget(it, c) {
  if (exporting()) return codeWidget({ id: `${it.id}-http`, text: requestHttp(it), lang: 'http', name: it.title || '', wrap: true, full: true }, c);
  const st = stateOf(it);
  if (st.tab === null) st.tab = it.bodyKind && it.bodyKind !== 'none' ? 'body' : '';
  let gone = false;

  // ---------- values kept outside the board ----------

  const unsaved = new Set(); // typed, not put away yet
  const saving = new Set();
  const settle = async () => { for (const f of unsaved) f(); await Promise.all(saving); };

  /** A field for a token: what's typed goes to the main process, holder.secret is its id. */
  function secretField(holder, label) {
    const hint = () => { f.placeholder = holder.secret ? '•••••••• (saved)' : label; };
    const f = h('input', { class: 'rq-in rq-secret', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': label });
    const save = () => {
      unsaved.delete(save);
      const v = f.value.trim();
      const p = (async () => {
        try {
          const id = await keep(v, it.url);
          if (id) holder.secret = id; else delete holder.secret;
          if (f.value.trim() === v) f.value = '';
          c.change();
        } catch (err) { console.error(err); toast('This PC couldn\'t save the token.'); }
        hint();
        marks();
      })();
      saving.add(p);
      p.finally(() => saving.delete(p));
    };
    f.addEventListener('input', () => unsaved.add(save));
    f.addEventListener('change', () => { if (unsaved.has(save)) save(); });
    hint();
    return f;
  }

  // ---------- rows of names and values ----------

  /** rows is edited in place; changed() runs after each edit. opts: names, off (rows can be turned off), secrets. */
  function rowsEditor(rows, changed, opts) {
    const box = h('div', { class: 'rq-rows' });
    const field = (r, key, label) => {
      const f = h('input', { class: 'rq-in', value: r[key] || '', placeholder: label, spellcheck: 'false', autocomplete: 'off', 'aria-label': label });
      f.addEventListener('input', () => { r[key] = f.value; if (!rows.includes(r)) { rows.push(r); box.append(line({ k: '', v: '' })); el(r).classList.remove('blank'); } changed(); });
      return f;
    };
    const els = new Map();
    const el = (r) => els.get(r);

    function line(r) {
      const row = h('div', { class: `rq-row${rows.includes(r) ? '' : ' blank'}${r.off ? ' off' : ''}` });
      const key = field(r, 'k', opts.names[0]);
      const val = r.hide ? secretField(r, 'Hidden value') : field(r, 'v', opts.names[1]);
      const redo = (focus) => { const n = line(r); row.replaceWith(n); if (focus) n.querySelector('.rq-val').focus(); };
      val.classList.add('rq-val');
      if (opts.secrets) {
        const hide = async (byHand) => {
          const v = r.v;
          r.hide = true;
          r.v = '';
          if (v) {
            try { r.secret = await keep(v, it.url); } catch (err) { console.error(err); r.hide = false; r.v = v; toast('This PC couldn\'t save the value.'); }
          }
          changed();
          if (!gone) redo(byHand || document.activeElement === val);
        };
        const show = async () => {
          await settle();
          if (shared() && !(await askFirst('Show this value?', ['It will be in the board as plain text, and everyone on this board can read it there.'], 'Show it'))) return;
          const got = r.secret ? await reveal([r.secret], fullUrl(it.url), 'show') : {};
          if (!got || !rows.includes(r)) return;
          if (r.secret && got[r.secret] == null && shared()) { toast('That value isn\'t saved on this PC. Whoever typed it has it.', 5000); return; }
          r.v = got[r.secret] || '';
          r.hide = false; // chosen by hand, so it stays readable
          delete r.secret;
          changed();
          redo(true);
        };
        // A name like Authorization hides its value without being asked.
        for (const f of [key, val]) f.addEventListener('change', () => { setTimeout(() => { if (r.hide === undefined && isSecretName(r.k) && rows.includes(r)) hide(false); }); });
        row.append(key, val, iconBtn(r.hide ? 'eye-off' : 'eye', r.hide ? 'Show the value and save it in the board' : 'Hide the value and keep it out of the board', () => { if (!rows.includes(r)) return; if (r.hide) show(); else hide(true); }, 'rq-eye'));
      } else row.append(key, val);
      if (opts.off) {
        const t = h('button', { class: 'rq-check', role: 'checkbox', 'aria-checked': String(!r.off), title: r.off ? 'Not sent' : 'Sent', onclick: () => { if (r.off) delete r.off; else r.off = true; changed(); redo(); } }, icon(r.off ? 'square' : 'square-check', 15));
        row.prepend(t);
      }
      row.append(iconBtn('x', 'Remove', () => { const i = rows.indexOf(r); if (i < 0) return; rows.splice(i, 1); row.remove(); changed(); }, 'rq-x'));
      els.set(r, row);
      return row;
    }
    box.append(...rows.map(line), line({ k: '', v: '' }));
    return box;
  }

  // ---------- the request ----------

  const name = h('input', { class: 'rq-name', placeholder: 'Name', value: it.title || '', maxlength: '160', dir: 'auto', 'aria-label': 'Name' });
  name.addEventListener('input', () => { it.title = name.value; c.change(); });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); url.focus(); } });
  const more = iconBtn('ellipsis', 'Request options', () => {
    const r = more.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
      { label: 'Copy as cURL', icon: 'copy', onClick: async () => { await settle(); copyCurl(it); } },
      { label: 'Paste a cURL command', icon: 'clipboard-paste', onClick: async () => {
        let t = '';
        try { t = await navigator.clipboard.readText(); } catch { /* not allowed */ }
        if (looksLikeCurl(t)) useCurl(t); else toast('Copy a cURL command first. You can also paste it in the address field.', 5000);
      } },
      'sep',
      { label: 'Follow redirects', icon: it.follow === false ? 'square' : 'square-check', onClick: () => { if (it.follow === false) delete it.follow; else it.follow = false; c.change(); } },
    ]);
  });

  const method = h('button', { class: 'rq-method', title: 'Method', 'aria-haspopup': 'menu', onclick: () => {
    const r = method.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, METHODS.map((m) => ({ label: m, active: m === it.method, onClick: () => {
      it.method = m;
      if (/^P/.test(m) && (it.bodyKind || 'none') === 'none') { it.bodyKind = 'json'; st.tab = 'body'; panel(); }
      c.change();
      marks();
    } })));
  } });
  const url = h('input', { class: 'rq-url', placeholder: 'https:// address, or paste a cURL command', value: it.url || '', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Address' });
  url.addEventListener('input', () => { it.url = url.value; if (st.tab === 'params') panel(); c.change(); marks(); });
  url.addEventListener('paste', (e) => {
    const t = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!looksLikeCurl(t)) return;
    e.preventDefault();
    useCurl(t);
  });
  url.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.ctrlKey) { e.preventDefault(); if (!st.run) go(); }
    else if (e.key === 'Backspace' && !url.value && !e.repeat && c.leave && !requestHttp(it).includes('\n') && !it.title) { e.preventDefault(); c.leave(0); }
    else if (e.key === 'Escape' && c.mode === 'tidy') url.blur();
  });
  const sendBtn = h('button', { class: 'btn rq-send', onclick: () => (st.run ? stop() : go()) });

  const TABS = [['params', 'Params'], ['headers', 'Headers'], ['auth', 'Auth'], ['body', 'Body']];
  const tabBtns = new Map(TABS.map(([id, label]) => [id, h('button', { class: 'rq-tab', 'aria-expanded': 'false', onclick: () => { st.tab = st.tab === id ? '' : id; panel(); marks(); } }, label, h('span', { class: 'rq-n' }))]));
  const area = h('div', { class: 'rq-panel nodrag' });
  const res = h('div', { class: 'rq-res nodrag' });
  const box = h('div', { class: 'card rq' },
    h('div', { class: 'rq-head' }, icon('send', 14), name, more),
    h('div', { class: 'rq-line' }, h('div', { class: 'rq-addr' }, method, url), sendBtn),
    h('div', { class: 'rq-tabs' }, [...tabBtns.values()]), area, res);

  /** The parts that follow the data: method, counts and the Send button. */
  function marks() {
    const m = METHODS.includes(it.method) ? it.method : 'GET';
    method.replaceChildren(m, icon('chevron-down', 12));
    method.dataset.m = m;
    const n = {
      params: getParams(it.url).length,
      headers: arr(it.headers).filter((r) => !r.off && r.k).length,
      auth: it.auth && it.auth.kind !== 'none' ? '•' : 0,
      body: (it.bodyKind === 'form' ? arr(it.fields).some((r) => !r.off && r.k) : it.bodyKind !== 'none' && it.body) ? '•' : 0,
    };
    for (const [id, b] of tabBtns) {
      b.lastChild.textContent = n[id] || '';
      b.classList.toggle('on', st.tab === id);
      b.setAttribute('aria-expanded', String(st.tab === id));
    }
    sendBtn.replaceChildren(st.run ? 'Stop' : 'Send');
    sendBtn.classList.toggle('primary', !st.run);
    sendBtn.title = st.run ? 'Stop waiting' : 'Send (Ctrl+Enter)';
  }

  const edited = () => { c.change(); marks(); };
  const seg = (options, value, pick, label) => h('div', { class: 'rq-seg', role: 'radiogroup', 'aria-label': label }, options.map(([id, text]) => h('button', {
    role: 'radio', 'aria-checked': String(id === value), class: id === value ? 'on' : '', onclick: () => { if (id !== value) pick(id); },
  }, text)));

  let bodyEd = null;
  let noteTimer = 0;
  function closeBody() { clearTimeout(noteTimer); if (bodyEd) bodyEd.cnDestroy(); bodyEd = null; }

  function panel() {
    closeBody();
    area.hidden = !st.tab;
    if (st.tab === 'params') {
      const rows = getParams(it.url);
      area.replaceChildren(rowsEditor(rows, () => { it.url = setParams(it.url, rows); url.value = it.url; edited(); }, { names: ['Name', 'Value'] }));
    } else if (st.tab === 'headers') {
      it.headers = arr(it.headers);
      area.replaceChildren(rowsEditor(it.headers, edited, { names: ['Header', 'Value'], off: true, secrets: true }));
    } else if (st.tab === 'auth') authPanel();
    else if (st.tab === 'body') bodyPanel();
    else area.replaceChildren();
  }

  function authPanel() {
    const a = it.auth && typeof it.auth === 'object' ? it.auth : (it.auth = { kind: 'none' });
    const fields = [];
    if (a.kind === 'basic') {
      const user = h('input', { class: 'rq-in', value: a.user || '', placeholder: 'User name', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'User name' });
      user.addEventListener('input', () => { a.user = user.value; edited(); });
      fields.push(user, secretField(a, 'Password'));
    } else if (a.kind === 'bearer') fields.push(secretField(a, 'Token'));
    area.replaceChildren(
      seg([['none', 'None'], ['bearer', 'Bearer token'], ['basic', 'Basic']], a.kind, (kind) => { it.auth = { kind }; edited(); panel(); const f = area.querySelector('.rq-in'); if (f) f.focus(); }, 'Auth'),
      ...(fields.length ? [h('div', { class: 'rq-auth' }, fields), h('div', { class: 'rq-hint' }, 'Kept encrypted on this PC, not in the board.')] : []));
  }

  function bodyPanel() {
    const kind = it.bodyKind || 'none';
    const note = h('div', { class: 'rq-hint', role: 'status' });
    const top = h('div', { class: 'rq-bodytop' }, seg([['none', 'None'], ['json', 'JSON'], ['form', 'Form'], ['text', 'Text']], kind, (k) => {
      it.bodyKind = k;
      if (k !== 'none' && it.method === 'GET') it.method = 'POST';
      edited();
      panel();
      if (bodyEd) bodyEd.cnFocus('end'); else { const f = area.querySelector('.rq-in'); if (f) f.focus(); }
    }, 'Body'));
    area.replaceChildren(top);
    if (kind === 'form') {
      it.fields = arr(it.fields);
      area.append(rowsEditor(it.fields, edited, { names: ['Field', 'Value'], off: true }));
    } else if (kind !== 'none') {
      const check = () => { note.textContent = kind === 'json' && String(it.body || '').trim() && prettyJson(it.body) === null ? 'This isn\'t valid JSON.' : ''; };
      // The code block's own editor, writing to `body`.
      const src = { id: `${it.id}-body`, lang: kind === 'json' ? 'json' : PLAIN, wrap: true, get text() { return it.body || ''; }, set text(v) { it.body = v; } };
      bodyEd = codeWidget(src, { mode: c.mode, change: () => { edited(); clearTimeout(noteTimer); noteTimer = setTimeout(check, 500); } });
      bodyEd.querySelector('.cb-ta').placeholder = kind === 'json' ? '{ }' : 'Text to send';
      bodyEd.querySelector('.cb-ta').setAttribute('aria-label', 'Body');
      if (kind === 'json') {
        top.append(h('button', { class: 'rq-link', onclick: () => {
          const p = prettyJson(it.body);
          if (p === null) { check(); if (!it.body) note.textContent = ''; return; }
          if (p !== it.body) { it.body = p; edited(); panel(); }
        } }, 'Format'));
      }
      area.append(bodyEd, note);
      check();
    }
  }

  async function useCurl(text) {
    const parts = await fromCurl(text);
    if (!parts || gone) return;
    Object.assign(it, parts);
    url.value = it.url;
    st.tab = it.bodyKind !== 'none' ? 'body' : '';
    c.change();
    panel();
    marks();
    url.focus();
  }

  // ---------- sending ----------

  st.settle = settle;
  const go = async () => { if (!st.run && !(await sendRequest(it)) && !gone) url.focus(); };
  const stop = () => window.cn.invoke('x:request:stop', st.run);

  // ---------- the answer ----------

  let layer = null;
  let blob = '';
  function closeAnswer() {
    if (layer) layer.stop();
    layer = null;
    if (blob) URL.revokeObjectURL(blob);
    blob = '';
  }

  function answer() {
    closeAnswer();
    const r = st.res;
    res.hidden = !r && !st.run;
    res.setAttribute('aria-busy', String(!!st.run));
    if (st.run) { res.replaceChildren(h('div', { class: 'rq-msg' }, 'Waiting for the answer…')); return; }
    if (!r) { res.replaceChildren(); return; }
    if (!r.ok) { res.replaceChildren(h('div', { class: 'rq-msg rq-err', role: 'alert' }, icon('circle-alert', 15), h('span', {}, r.error))); return; }
    const type = typeOf(r);
    const what = readText(r);

    const copyBtn = iconBtn('copy', st.view === 'body' ? 'Copy the answer' : 'Copy the headers', async () => {
      const t = st.view === 'body' ? r.text : r.headers.map(([k, v]) => `${k}: ${v}`).join('\n');
      try { await navigator.clipboard.writeText(t); } catch { toast('Couldn\'t copy.'); return; }
      copyBtn.replaceChildren(icon('check', 16));
      setTimeout(() => copyBtn.replaceChildren(icon('copy', 16)), 1400);
    });
    copyBtn.hidden = st.view === 'body' && !r.text;
    const addBtn = iconBtn('file-plus', 'Add to the page as code', () => toPage(r, what));
    addBtn.hidden = !r.text;
    const saveBtn = iconBtn('download', 'Save to a file', () => save(r, what, type));
    saveBtn.hidden = !r.body.length;
    const use = dataIn(r) ? h('button', { class: 'rq-use', title: 'Put the rows in a database, or draw them', 'aria-haspopup': 'menu', onclick: () => { const b = use.getBoundingClientRect(); useMenu(it, { x: b.left, y: b.bottom + 4, flipY: b.top }); } }, icon('database', 14), 'Use data', icon('chevron-down', 12)) : null;
    const via = r.hops ? `Redirected to ${r.url}` : '';
    const bar = h('div', { class: 'rq-bar' },
      h('span', { class: `rq-status s${String(r.status)[0]}` }, `${r.status}${r.statusText ? ` ${r.statusText}` : ''}`),
      h('span', { class: 'rq-meta', title: via }, [fmtMs(r.ms), fmtSize(r.size), r.hops ? 'redirected' : ''].filter(Boolean).join(' · ')),
      h('span', { class: 'rq-gap' }),
      use,
      seg([['body', 'Body'], ['headers', `Headers ${r.headers.length}`]], st.view, (v) => { st.view = v; answer(); }, 'Answer'),
      h('span', { class: 'rq-btns' }, copyBtn, addBtn, saveBtn, iconBtn('x', 'Clear the answer', () => { st.res = null; answer(); })));
    const notes = [];
    if (r.cut) notes.push(r.size >= 20e6 ? 'Only the first 20 MB was read.' : 'The connection closed before the end.');
    if (r.stopped) notes.push('Stopped before the end.');

    let view;
    if (st.view === 'headers') view = h('div', { class: 'rq-hlist' }, r.headers.map(([k, v]) => h('div', {}, h('b', {}, k), h('span', {}, v))));
    else if (what.kind === 'empty') view = h('div', { class: 'rq-msg' }, 'The answer has no body.');
    else if (what.kind === 'binary') view = h('div', { class: 'rq-msg' }, `Binary data${type ? ` (${type.split(';')[0]})` : ''}. Save it to a file to open it.`);
    else if (what.kind === 'image') {
      blob = URL.createObjectURL(new Blob([r.body], { type: what.type }));
      view = h('div', { class: 'rq-img' }, h('img', { src: blob, alt: 'The image in the answer', draggable: 'false' }));
    } else {
      layer = codeLayer();
      view = layer.el;
      view.removeAttribute('aria-hidden');
      layer.set(r.shown);
      const src = { id: `${it.id}-answer`, text: r.shown, lang: r.lang };
      const hit = cached(src);
      const mine = layer;
      if (hit) layer.color(hit.lines); else highlight(src).then((x) => { if (layer === mine) mine.color(x.lines); });
      if (r.shown.length < r.text.length) notes.push(`Showing the first part. ${r.body.length > TO_PAGE ? 'Save it to a file' : 'Copy it'} to see all of it.`);
    }
    const scroll = h('div', { class: `rq-scroll${st.tall ? ' tall' : ''}`, tabindex: '0', role: 'region', 'aria-label': 'Answer' }, view);
    const moreBtn = h('button', { class: 'rq-more', onclick: () => { st.tall = !st.tall; scroll.classList.toggle('tall', st.tall); label(); } });
    const label = () => { moreBtn.textContent = st.tall ? 'Show less' : 'Show more'; };
    label();
    // Keys and the wheel stay in the answer once you've clicked it.
    scroll.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { scroll.blur(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); getSelection().selectAllChildren(view); }
      if (e.key !== 'Enter' && (e.key.length > 1 || /^[ac]$/i.test(e.key))) e.stopPropagation();
    });
    scroll.addEventListener('wheel', (e) => {
      if (c.mode === 'space' && !e.ctrlKey && document.activeElement === scroll && scroll.scrollHeight > scroll.clientHeight) e.stopPropagation();
    }, { passive: true });
    res.replaceChildren(bar, ...notes.map((n) => h('div', { class: 'rq-hint' }, n)), scroll, moreBtn);
    const fits = () => { moreBtn.hidden = !st.tall && scroll.scrollHeight <= scroll.clientHeight + 1; };
    moreBtn.hidden = true;
    requestAnimationFrame(fits);
  }

  function toPage(r) {
    const board = api.board();
    if (!board || !board.items.includes(it)) return;
    if (r.text.length > TO_PAGE) { toast('That answer is too long for the page. Save it to a file.'); return; }
    addNear(board, [it], [newItem('code', { text: r.text, lang: r.lang, wrap: true })]);
    commit();
  }

  async function save(r, what, type) {
    const ext = { json: 'json', xml: /html/.test(type) ? 'html' : 'xml', javascript: 'js', css: 'css', yaml: 'yaml' }[r.lang]
      || (what.kind === 'image' ? { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }[what.type] || what.type.split('/')[1].replace(/^.*icon$/, 'ico') : what.kind === 'text' ? 'txt' : '');
    let file = '';
    try { file = decodeURIComponent(new URL(r.url).pathname.split('/').pop()); } catch { /* keep it empty */ }
    file = file || 'response';
    if (ext && !/\.\w{1,5}$/.test(file)) file += `.${ext}`;
    try { if (await window.cn.invoke('x:request:save', { name: file, bytes: r.body })) toast('Saved', 1800); } catch (err) { console.error(err); toast('The file couldn\'t be saved.'); }
  }

  // ---------- wiring ----------

  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    go();
  }, true);
  st.paint = () => { marks(); answer(); };
  marks();
  panel();
  answer();
  box.cnFocus = () => { url.focus({ preventScroll: true }); };
  const mine = st.paint;
  box.cnDestroy = () => { gone = true; if (st.settle === settle) st.settle = null; for (const f of unsaved) f(); closeBody(); closeAnswer(); if (st.paint === mine) st.paint = null; };
  return box;
}

// ---------- setup ----------

const isCurlBlock = (it) => it.type === 'code' && looksLikeCurl(it.text);

/** A code block with a cURL command becomes a request in the same place. */
async function codeToRequest(it) {
  const parts = await fromCurl(it.text);
  const board = api.board();
  const i = board ? board.items.indexOf(it) : -1;
  if (!parts || i < 0) return;
  const { x, y, z, free } = it;
  board.items[i] = newItem('request', { ...parts, title: it.name || '', x, y, ...(z == null ? {} : { z }), ...(free ? { free } : {}) });
  api.change();
  api.rerender();
}

export function setup() {
  registerInsert({
    id: 'request', label: 'API request', icon: 'send', kw: 'request http api rest postman curl fetch get post endpoint', focus: true,
    run: () => [newItem('request')],
  });
  registerCommand({ id: 'request.new', label: 'Add an API request', icon: 'send', run: () => api.insertItems([newItem('request')]) });
  // GET https://… and Enter on an empty line.
  registerLineShortcut((text, how) => {
    const r = how === 'enter' && requestLine(text);
    return r ? [newItem('request', { ...r, ...(/^P/.test(r.method) ? { bodyKind: 'json' } : {}) })] : null;
  });
  registerItemActions((items) => (items.length === 1 && isCurlBlock(items[0]) ? [{ label: 'Turn into a request', icon: 'send', onClick: () => codeToRequest(items[0]) }] : []));
  // Answers can hold anything, so none outlives the lock.
  on('board:locked', () => {
    for (const st of live.values()) if (st.run) { window.cn.invoke('x:request:stop', st.run); st.run = null; }
    live.clear();
  });
}

