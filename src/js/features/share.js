// Sharing a board: the Share dialog (people, invitations, the web link), its
// button in the top bar and in a board's menu, leaving someone else's board,
// and offering invitations that came in. The server decides who may do what;
// features/sync.js keeps what it last said in the library (shared-boards.js).

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerBoardMenu, registerCommand } from '../api.js';
import { flush } from '../store.js';
import { closeMenu, openMenu, toast } from '../ui.js';
import { addSideLink } from '../side-links.js';
import { isForeign, sharedOf } from '../shared-boards.js';
import { editBoard } from '../other-board.js';
import { copyForWeb } from './export.js';
import { answers, call, problem, setState, syncState, watchers } from './sync.js';
import { openSettings } from './settings.js';

/** Pages imported before 2.12 hold the path they came from on this PC. That isn't for others. */
async function withoutPaths(id) {
  const has = (it) => !!it && it.type === 'site' && it.from !== undefined;
  await editBoard(id, (b) => { if (!b.items.some(has)) return false; for (const it of b.items) if (has(it)) delete it.from; });
}

const metaOf = (id) => api.library().boards.find((m) => m.id === id) || null;
const nameOf = (id) => { const m = metaOf(id); return (m && m.title) || 'Untitled'; };
const CAN = { view: 'Can view', edit: 'Can edit' };
const signedIn = () => { const st = syncState(); return st.state !== 'off' && st.state !== 'signed-out' && st.state !== 'setup'; };

const PAGE_WHY = {
  'page-too-big': 'This board is too big for a web page, so the page wasn\'t updated.',
  offline: 'The server can\'t be reached, so the page isn\'t up to date yet.',
};

// ---------- the dialog ----------

let shut = null;

export function openShare(id) {
  const meta = metaOf(id);
  if (!meta) return;
  closeMenu();
  if (shut) shut();
  const mine = !isForeign(id);
  const body = h('div', { class: 'sh-body' });
  const box = h('div', { class: 'lock-dialog sh-dialog' },
    h('div', { class: 'sh-head' }, h('div', { class: 'lock-dialog-title', dir: 'auto' }, mine ? `Share "${nameOf(id)}"` : nameOf(id)), iconBtn('x', 'Close', () => shut())),
    body);
  const el = h('div', { class: 'lock-backdrop modal sh-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Share board', onpointerdown: (e) => { if (e.target === el) shut(); } }, box);
  el.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the board behind has its own shortcuts
    if (e.key === 'Escape') { e.preventDefault(); shut(); }
  });
  const focus = document.activeElement;
  const offs = [];
  const app = document.getElementById('app');
  shut = () => {
    shut = null;
    offs.forEach((off) => off());
    el.remove();
    app.removeAttribute('inert');
    if (focus && focus.isConnected) focus.focus({ preventScroll: true });
  };
  app.setAttribute('inert', '');
  document.body.append(el);
  offs.push(on('board:locked', ({ id: x }) => { if (x === id && shut) shut(); }));

  if (!signedIn()) {
    body.append(h('p', { class: 'lock-note' }, 'To share a board, sign in first. Then it\'s kept on the server, where the people you invite can get it.'),
      h('div', { class: 'lock-dialog-foot' }, h('button', { class: 'btn primary', onclick: () => { shut(); openSettings('account'); } }, 'Sign in')));
  } else if (meta.locked) {
    body.append(h('p', { class: 'lock-note' }, 'A board with a password stays on this PC, so it can\'t be shared. Remove the password first.'));
  } else {
    const p = peopleCard(id, mine);
    body.append(p.el);
    if (mine) {
      const w = webCard(id);
      body.append(w.el);
      watchers.add(w.paint);
      offs.push(() => watchers.delete(w.paint));
    }
  }
  const first = body.querySelector('input:not([type="checkbox"]), button');
  (first || box.querySelector('button')).focus();
}

function peopleCard(id, mine) {
  const list = h('div', { class: 'sh-list' }, h('p', { class: 'ai-hint' }, 'Loading…'));
  const err = h('div', { class: 'pop-err', role: 'alert' });
  let all = [];
  const fail = (r) => { err.textContent = problem(r); };

  function roleButton(p) {
    const b = h('button', {
      class: 'sh-role', 'aria-haspopup': 'menu', onclick: () => {
        const r = b.getBoundingClientRect();
        const set = (role) => async () => {
          if (role === p.role) return;
          err.textContent = '';
          const x = await call('person-role', id, p.id, role);
          if (!x.ok) fail(x);
          load();
        };
        openMenu({ x: r.right - 200, y: r.bottom + 4, flipY: r.top }, [
          { label: CAN.edit, icon: 'pencil', active: p.role === 'edit', onClick: set('edit') },
          { label: CAN.view, icon: 'eye', active: p.role === 'view', onClick: set('view') },
          'sep',
          { label: p.invited ? 'Take back the invitation' : 'Remove', icon: 'user-minus', danger: true, onClick: () => remove(p) },
        ]);
      },
    }, CAN[p.role], icon('chevron-down', 14));
    return b;
  }
  async function remove(p) {
    if (!p.invited && !window.confirm(`Remove ${p.email}?\n\nThe board goes to the trash on their PCs. They may still have copies of what they saw.`)) return;
    err.textContent = '';
    const x = await call('person-remove', id, p.id);
    if (!x.ok) fail(x);
    load();
  }
  const row = (email, hint, end) => h('div', { class: 'sh-row' }, h('span', { class: 'sh-face', 'aria-hidden': 'true' }, (email[0] || '?').toUpperCase()),
    h('span', { class: 'set-text' }, h('span', { class: 'set-label', title: email }, email), hint ? h('span', { class: 'set-hint' }, hint) : null), end);

  function paint(owner) {
    const me = syncState().email;
    const same = (a) => String(a).toLowerCase() === String(me).toLowerCase();
    list.replaceChildren(
      row(mine ? me : owner, mine ? 'You' : null, h('span', { class: 'sh-fixed' }, 'Owner')),
      ...all.map((p) => row(p.email, p.invited ? 'Invited, not joined yet' : same(p.email) ? 'You' : null, mine ? roleButton(p) : h('span', { class: 'sh-fixed' }, CAN[p.role]))));
  }
  async function load() {
    const r = await call('people', id);
    if (!list.isConnected) return;
    if (!r.ok) { list.replaceChildren(h('p', { class: 'ai-hint' }, problem(r))); return; }
    all = r.value.people;
    paint(r.value.owner);
  }
  flush().then(load);

  if (!mine) {
    const { role } = sharedOf(id);
    return { el: h('div', {},
      h('p', { class: 'lock-note' }, role === 'edit' ? 'You can edit this board. What you change shows for everyone on it.' : 'You can view this board. Changes others make show up here on their own.'),
      list, err,
      h('div', { class: 'lock-dialog-foot' }, h('button', { class: 'btn', onclick: () => { shut(); copyBoard(id); } }, 'Make my own copy'), h('button', { class: 'btn sy-danger', onclick: () => { shut(); leave(id); } }, 'Leave board'))) };
  }

  let role = 'edit';
  const mail = h('input', { class: 'pop-input', type: 'email', placeholder: 'Email', 'aria-label': 'Email', autocomplete: 'off', spellcheck: 'false', maxlength: '200' });
  const pick = h('select', { class: 'ai-select', 'aria-label': 'What they can do', onchange: () => { role = pick.value; } }, h('option', { value: 'edit' }, CAN.edit), h('option', { value: 'view' }, CAN.view));
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Invite');
  const form = h('form', {
    class: 'sh-invite', novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      const to = mail.value.trim();
      if (go.disabled) return;
      if (!to) { err.textContent = 'Type an email first.'; mail.focus(); return; }
      err.textContent = '';
      go.disabled = true;
      await withoutPaths(id);
      const r = await call('invite', id, to, role);
      go.disabled = false;
      if (!r.ok) { fail(r); mail.select(); return; }
      mail.value = '';
      toast(r.value.mailed ? `Invited ${to}` : `Invited ${to}, but the email couldn't be sent. Tell them to sign in with that email.`, r.value.mailed ? 3000 : 9000);
      load();
      mail.focus();
    },
  }, mail, pick, go);
  return { el: h('div', {}, form, err, list, h('p', { class: 'ai-hint sh-note' }, 'They need CanvasNotes on their PC. The invitation is in the email, and in the app once they sign in.')) };
}

function webCard(id) {
  const el = h('div', { class: 'sh-web' });
  let was = null;
  let busy = false;
  const err = h('div', { class: 'pop-err', role: 'alert' });
  const change = async (name) => {
    if (busy) return;
    busy = true;
    err.textContent = '';
    paint();
    const r = await call(name, id);
    busy = false;
    if (r.ok) setState(r.value); else err.textContent = problem(r);
    paint();
  };
  function paint() {
    const st = syncState();
    const s = (st.shares || {})[id] || {};
    const why = (st.pages || {})[id];
    const key = JSON.stringify([s.link, s.shown, why, busy, err.textContent]);
    if (key === was) return;
    was = key;
    const url = s.link ? `${st.site}/s/${s.link}/` : '';
    const box = h('input', {
      type: 'checkbox', class: 'sh-switch', role: 'switch', checked: !!s.link || null, disabled: busy || null, 'aria-label': 'Web link',
      onclick: (e) => {
        e.preventDefault();
        if (s.link && !window.confirm('Turn off the web link?\n\nThe page is deleted, and this address never works again.')) return;
        change(s.link ? 'link-off' : 'link-on');
      },
    });
    el.replaceChildren(...[
      h('label', { class: 'sh-row' }, h('span', { class: 'sh-face' }, icon('globe', 16)),
        h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Web link'), h('span', { class: 'set-hint' }, s.link ? 'Anyone with the link can read this board' : 'Off')), box),
      s.link ? h('div', { class: 'sh-link' },
        h('input', { class: 'pop-input', readonly: true, value: url, 'aria-label': 'Address of the page', onfocus: (e) => e.target.select() }),
        h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(url); toast('Link copied', 1600); } catch { toast('Couldn\'t copy the link.'); } } }, 'Copy'),
        h('button', { class: 'btn', disabled: !s.shown || null, onclick: () => window.cn.openExternal(url) }, 'Open')) : null,
      s.link ? h('p', { class: 'ai-hint sh-note' }, why ? PAGE_WHY[why] || 'The page couldn\'t be updated. It tries again on its own.'
        : !s.shown ? 'Getting the page ready…' : 'It shows the board as a page to read, from top to bottom. It\'s updated a little after each change, while CanvasNotes is open on one of your PCs. Notes from other boards are left out.') : null,
      err].filter(Boolean));
  }
  paint();
  return { el, paint };
}

// ---------- someone else's board ----------

/** A board of their own with the same content. */
async function copyBoard(id) {
  await flush();
  const b = await window.cn.loadBoard(id);
  if (!b || !Array.isArray(b.items)) { toast('That board couldn\'t be copied.'); return; }
  const extra = b.extra ? { ...b.extra } : undefined;
  if (extra) delete extra.daily;
  await api.createBoard({ title: `${b.title || 'Untitled'} copy`, items: b.items, extra, mode: b.mode });
}

export function leave(id) {
  const s = sharedOf(id);
  if (!s || s.role === 'owner') return;
  if (!window.confirm(`Leave "${nameOf(id)}"?\n\nIt goes to your trash and is no longer updated. To come back, you need a new invitation from ${s.owner || 'its owner'}.`)) return;
  api.deleteBoard(id);
}

// ---------- invitations ----------

let row = null;
const offered = new Set();

async function accept(inv, open = true) {
  const r = await call('accept', inv.id);
  if (!r.ok) { toast(problem(r)); return false; }
  if (!open) return true;
  if (metaOf(r.value)) await api.openBoard(r.value);
  else toast('You\'re in. The board shows up here in a moment.', 4000);
  return true;
}

export function invitesCard(done) {
  const { invites = [] } = syncState();
  return h('section', { class: 'ai-card st-card' }, h('div', { class: 'st-head' }, h('h2', {}, 'Invitations')),
    invites.map((inv) => {
      const act = (fn) => async (e) => {
        const btns = e.currentTarget.parentElement.querySelectorAll('button');
        btns.forEach((b) => { b.disabled = true; });
        await fn();
        btns.forEach((b) => { b.disabled = false; });
        done();
      };
      return h('div', { class: 'set-row dim sy-pc' }, icon('mail', 18),
        h('span', { class: 'set-text' }, h('span', { class: 'set-label', dir: 'auto' }, inv.title || 'Untitled'), h('span', { class: 'set-hint' }, `From ${inv.by}. You ${inv.role === 'edit' ? 'can edit it' : 'can view it'}.`)),
        h('span', { class: 'sh-acts' },
          h('button', { class: 'btn', onclick: act(async () => { const r = await call('decline', inv.id); if (!r.ok) toast(problem(r)); }) }, 'Decline'),
          h('button', { class: 'btn primary', onclick: act(() => accept(inv)) }, 'Accept')));
    }));
}

let offer = null; // the message about an invitation: { id, close }
function showInvites() {
  const { invites = [] } = syncState();
  if (offer && !invites.some((i) => i.id === offer.id)) { offer.close(); offer = null; }
  if (!row && invites.length) row = addSideLink({ id: 'invites-link', label: '', icon: 'mail', title: 'Boards others want to share with you', order: 5, onclick: () => openSettings('account') });
  if (!row) return;
  row.parentElement.style.display = invites.length ? '' : 'none';
  row.querySelector('span').textContent = invites.length === 1 ? '1 invitation' : `${invites.length} invitations`;
  const fresh = invites.filter((i) => !offered.has(i.id));
  invites.forEach((i) => offered.add(i.id));
  if (fresh.length === 1) offer = { id: fresh[0].id, close: toast(`${fresh[0].by} shares "${fresh[0].title || 'Untitled'}" with you`, 12_000, { label: 'Accept', onClick: () => accept(fresh[0]) }) };
}

// ---------- setup ----------

export function setup() {
  const tools = document.querySelector('#topbar-tools');
  const btn = iconBtn('user-plus', 'Share', () => { const id = api.openId(); if (id) openShare(id); });
  btn.id = 'share-btn';
  const look = () => {
    const id = api.openId();
    const s = id && sharedOf(id);
    const others = !!s && (s.role !== 'owner' || s.people > 0 || !!s.link);
    btn.replaceChildren(icon(others ? 'users' : 'user-plus', 16));
    btn.title = !others ? 'Share' : s.role === 'view' ? `Shared by ${s.owner}. You can only view it.` : s.role === 'edit' ? `Shared by ${s.owner}` : 'Shared by you';
    btn.classList.toggle('on', others);
  };
  if (tools) tools.append(btn);
  on('board:opened', look);
  on('sharing:changed', look);
  registerBoardMenu((meta) => (meta.locked ? [] : [{ label: isForeign(meta.id) ? 'Sharing…' : 'Share…', icon: 'user-plus', onClick: () => openShare(meta.id) }]));
  registerCommand({ id: 'board.share', label: 'Share this board', icon: 'user-plus', run: () => { const id = api.openId(); if (id) openShare(id); } });
  watchers.add(showInvites);
  // The board as the page behind its web link shows it: only what is on this board.
  answers.page = async (id) => {
    if (isForeign(id) || !metaOf(id) || metaOf(id).locked) return null;
    await flush();
    const b = await window.cn.loadBoard(id);
    return b && !b.locked && Array.isArray(b.items) ? copyForWeb(b) : null;
  };
}
