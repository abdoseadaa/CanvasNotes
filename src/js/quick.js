// The quick-note window (Ctrl+Alt+N). It only talks to the main process,
// which hands the note to the main window's page (or writes it itself).

const form = document.getElementById('quick');
const ta = document.getElementById('q-text');
const sel = document.getElementById('q-board');
const msg = document.getElementById('q-msg');
const saveBtn = document.getElementById('q-save');
const dark = window.matchMedia('(prefers-color-scheme: dark)');
let busy = false;

function applyTheme() { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; }
applyTheme();
dark.addEventListener('change', applyTheme);

function option(value, label) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  return o;
}

async function loadBoards() {
  let data = { inbox: null, boards: [] };
  try { data = await window.cn.invoke('x:quick:boards'); } catch (err) { console.error(err); }
  const opts = [option('inbox', 'Inbox')];
  for (const b of data.boards) if (b.id !== data.inbox) opts.push(option(b.id, b.title || 'Untitled'));
  sel.replaceChildren(...opts);
  sel.value = 'inbox'; // Each quick note starts out going to the Inbox.
}

function shown() {
  msg.textContent = '';
  msg.classList.remove('error');
  loadBoards();
  ta.focus();
  ta.select();
}

async function save() {
  if (busy) return;
  const text = ta.value;
  if (!text.trim()) { msg.textContent = 'Write something first.'; msg.classList.add('error'); ta.focus(); return; }
  busy = true;
  saveBtn.disabled = true;
  msg.textContent = 'Saving…';
  msg.classList.remove('error');
  try {
    const res = await window.cn.invoke('x:quick:save', text, sel.value === 'inbox' ? null : sel.value);
    if (res && res.ok) {
      ta.value = '';
      msg.textContent = '';
    } else {
      msg.textContent = (res && res.error) || 'Couldn\'t save the note.';
      msg.classList.add('error');
    }
  } catch (err) {
    console.error(err);
    msg.textContent = 'Couldn\'t save the note.';
    msg.classList.add('error');
  } finally {
    busy = false;
    saveBtn.disabled = false;
  }
}

form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
ta.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); window.cn.invoke('x:quick:close'); }
  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
});
ta.addEventListener('input', () => { if (msg.classList.contains('error')) { msg.textContent = ''; msg.classList.remove('error'); } });
window.cn.on('x:quick:shown', shown);
shown();
