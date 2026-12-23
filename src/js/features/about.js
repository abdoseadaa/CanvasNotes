// Settings > About: who made CanvasNotes, with links.

import { h, svgEl } from '../dom.js';
import { icon } from '../icons.js';
import { registerSettingsTab } from '../api.js';

const NAME = 'Abdelrahman Seada';

// Lucide has no brand logos, so these two are drawn here.
const LINKS = [
  {
    label: 'LinkedIn', shown: 'linkedin.com/in/abdoseadaa', url: 'https://www.linkedin.com/in/abdoseadaa/',
    logo: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
  },
  {
    label: 'X', shown: '@abdoseadaa', url: 'https://x.com/abdoseadaa',
    logo: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z',
  },
];

function logo(d) {
  const s = svgEl('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'currentColor', 'aria-hidden': 'true' });
  s.append(svgEl('path', { d }));
  return s;
}

function mount(body) {
  body.append(h('section', { class: 'ai-card st-card' },
    h('div', { class: 'abt-who' },
      h('img', { class: 'abt-face', src: 'about.jpg', alt: NAME, width: '72', height: '72', draggable: 'false' }),
      h('div', {}, h('h2', { class: 'abt-name' }, NAME), h('p', { class: 'ai-hint' }, 'Creator of CanvasNotes'))),
    LINKS.map((l) => h('button', { class: 'st-hit abt-link', role: 'link', title: 'Open in browser', onclick: () => window.cn.openExternal(l.url) },
      h('span', { class: 'abt-logo' }, logo(l.logo)),
      h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, l.label), h('span', { class: 'set-hint' }, l.shown)),
      icon('external-link', 15)))));
}

export function setup() {
  registerSettingsTab('about', {
    mount,
    find: () => [
      { label: NAME, hint: 'Creator of CanvasNotes', kw: 'author developer made by contact' },
      ...LINKS.map((l) => ({ label: l.label, hint: l.shown, kw: `${NAME} contact social twitter` })),
    ],
  });
}
