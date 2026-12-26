// A question before something that others on a shared board could have set up:
// sending a token somewhere new, or a request nobody can see from here. Only a
// press of the button is a yes, and Cancel has the focus, so an Enter meant for
// something else says no.

import { h } from './dom.js';
import { dialog } from './features/table-tools.js';

/** lines: what is asked, one paragraph each (text or nodes). Resolves with true or false. */
export async function askFirst(title, lines, yes) {
  const answer = await dialog(title, 'ask', (close) => {
    const no = h('button', { class: 'btn', onclick: () => close() }, 'Cancel');
    return {
      nodes: [
        ...lines.map((l) => h('div', { style: { fontSize: '13.5px', lineHeight: '1.5', overflowWrap: 'anywhere' }, dir: 'auto' }, l)),
        h('div', { class: 'tt-foot' }, h('span', { class: 'tt-gap' }), no, h('button', { class: 'btn primary', onclick: (e) => { if (e.isTrusted) close(true); } }, yes)),
      ],
      focus: no,
    };
  });
  return answer === true;
}
