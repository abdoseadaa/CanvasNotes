// Shows an "Update ready" button in the top bar when a new version has
// downloaded, and adds a "Check for updates" command.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { registerCommand } from '../api.js';
import { flush } from '../store.js';
import { toast } from '../ui.js';

let btn = null;
let manualCheck = false;

function render(state) {
  if (!btn) {
    btn = h('button', { class: 'update-pill', title: 'Restart to update', onclick: install });
    document.querySelector('#topbar-tools').prepend(btn);
  }
  const ready = state && state.status === 'ready';
  btn.style.display = ready ? '' : 'none';
  if (ready) btn.replaceChildren(icon('download', 14), h('span', {}, `Update to ${state.version}`));

  if (manualCheck && state) {
    if (state.status === 'latest') { toast(`You're on the latest version (${state.current}).`); manualCheck = false; }
    else if (state.status === 'downloading') { toast(`Downloading version ${state.version}…`); manualCheck = false; }
    else if (state.status === 'ready') { manualCheck = false; }
    else if (state.status === 'error') { toast('Couldn\'t check for updates. Check your internet connection.'); manualCheck = false; }
  }
}

async function install() {
  btn.disabled = true;
  btn.replaceChildren(icon('loader', 14), h('span', {}, 'Restarting…'));
  await flush();
  const ok = await window.cn.invoke('x:update:install');
  if (!ok) { btn.disabled = false; toast('The update isn\'t ready yet.'); }
}

export async function setup() {
  window.cn.on('x:update:state', render);
  render(await window.cn.invoke('x:update:state'));

  registerCommand({
    id: 'app.update',
    label: 'Check for updates',
    icon: 'refresh-cw',
    run: async () => {
      const s = await window.cn.invoke('x:update:state');
      if (!s.enabled) { toast(`Updates only work in the installed app. This is version ${s.current}.`); return; }
      manualCheck = true;
      render(await window.cn.invoke('x:update:check'));
    },
  });
}
