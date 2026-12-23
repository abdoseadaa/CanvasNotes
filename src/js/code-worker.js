// Colors code off the page's thread, so typing never waits for it.
//
// The colors are VS Code's: its grammars, run by vendor/textmate.js (made by
// tools/make-highlighter.mjs). highlight.js recognizes the language, and takes
// over for the few it has no grammar for and for very long code.
//
// in:  { id, text, lang, prev }   lang '' detects the language; prev is the last one detected
// out: { id, lang, lines }        lines: one [length, class, length, class...] list per line

import hljs from '/vendor/hljs-core.js';
import { addGrammar, tokenize, QUIET } from './vendor/textmate.js';
import { langBySigns } from './code-signs.js';

// Languages that color parts of another one.
const NEEDS = {
  xml: ['javascript', 'css'], markdown: ['xml'], php: ['xml'], dockerfile: ['bash'], http: ['json'],
};
// Automatic detection picks from these.
const COMMON = ['bash', 'c', 'cpp', 'csharp', 'css', 'dart', 'diff', 'go', 'ini', 'java', 'javascript', 'json', 'kotlin',
  'lua', 'php', 'powershell', 'python', 'r', 'ruby', 'rust', 'sql', 'swift', 'typescript', 'xml', 'yaml'];
const SAMPLE = 12000; // characters looked at to detect

const loading = new Map();
function load(id) {
  if (!/^[\w-]{1,40}$/.test(id)) return Promise.resolve(false);
  if (!loading.has(id)) {
    loading.set(id, (async () => {
      try {
        const mod = await import(`/vendor/hljs-languages/${id}.js`);
        hljs.registerLanguage(id, mod.default);
        await Promise.all((NEEDS[id] || []).map(load));
        return true;
      } catch (err) { console.warn('No highlighting for', id, err); return false; }
    })());
  }
  return loading.get(id);
}

// ---------- detection ----------

async function detect(text, prev) {
  const s = text.slice(0, SAMPLE);
  if (!s.trim()) return '';
  const sure = langBySigns(s);
  if (sure) return sure;
  await Promise.all(COMMON.map(load));
  const subset = COMMON.filter((id) => hljs.getLanguage(id));
  const best = hljs.highlightAuto(s, subset);
  if (!best.language || best.relevance < 6) return prev || '';
  // Keep the language while you type unless another one is clearly better.
  if (prev && prev !== best.language && hljs.getLanguage(prev)) {
    if (best.relevance < hljs.highlight(s, { language: prev, ignoreIllegals: true }).relevance * 1.3 + 3) return prev;
  }
  return best.language;
}

// ---------- tokens ----------

// highlight.js scopes, reduced to the colors in css/code.css (used when there is no VS Code grammar).
const CLASS = {
  keyword: 'k', 'selector-tag': 'k', operator: '', punctuation: '',
  string: 's', regexp: 's', 'template-variable': 'v', 'template-tag': 'k', char: 's', addition: 'add', deletion: 'del',
  number: 'n', literal: 'n', bullet: 'n', link: 's',
  comment: 'c', quote: 'c', doctag: 'c',
  title: 'f', section: 'f', 'selector-id': 'f', 'selector-class': 'f',
  type: 't', built_in: 't', class: 't',
  tag: '', name: 'k', attr: 'a', attribute: 'a', property: 'a', 'selector-attr': 'a', 'selector-pseudo': 'a',
  variable: 'v', symbol: 'n', meta: 'm', code: 's', subst: '', params: '',
};
function classOf(cls, outer) {
  const names = cls.split(' ');
  const scope = names[0].replace(/^hljs-/, '');
  if (scope === 'title' && names.includes('class_')) return 't';
  return Object.prototype.hasOwnProperty.call(CLASS, scope) ? CLASS[scope] : outer;
}

const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" };

/** highlight.js output (escaped text in spans) as token lists. Nothing here is ever used as HTML. */
function toLines(html) {
  const lines = [[]];
  const stack = [''];
  const re = /<span class="([^"]*)">|<\/span>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[2] === undefined) {
      if (m[1] === undefined) stack.pop(); else stack.push(classOf(m[1], stack[stack.length - 1]));
      continue;
    }
    const cls = stack[stack.length - 1] || '';
    m[2].replace(/&(?:amp|lt|gt|quot|#x27);/g, (e) => ENT[e]).split('\n').forEach((part, i) => {
      if (i) lines.push([]);
      if (!part) return;
      const cur = lines[lines.length - 1];
      if (cur.length && cur[cur.length - 1] === cls) cur[cur.length - 2] += part.length;
      else cur.push(part.length, cls);
    });
  }
  return lines;
}

// ---------- VS Code's grammars ----------

const MAX_TEXTMATE = 120000; // characters; longer code goes to highlight.js, which is faster

// Where the grammar has another name than the language.
const GRAMMAR = {
  basic: 'vb', vbnet: 'vb', coffeescript: 'coffee', delphi: 'pascal', dockerfile: 'docker', dos: 'bat', fortran: 'fortran-free-form',
  lisp: 'common-lisp', makefile: 'make', objectivec: 'objective-c', pgsql: 'sql', protobuf: 'proto', verilog: 'system-verilog',
  vim: 'viml', x86asm: 'asm', excel: '',
};

/** The grammar for a language, which for some depends on what's in the code. */
function grammarOf(lang, s) {
  if (lang === 'typescript') return /<\/[\w.]*>|\/>/.test(s) ? 'tsx' : 'typescript';
  if (lang === 'json') return /^\s*(\/\/|\/\*)/m.test(s) ? 'jsonc' : 'json';
  if (lang === 'ini') return /^\s*\[\[|=\s*(["'[{]|true\b|false\b)/m.test(s) ? 'toml' : 'ini';
  if (lang === 'xml') {
    if (/\{#(if|each|await)\b|\bon:\w+=\{/.test(s)) return 'svelte';
    if (/^<(template|script setup)\b/m.test(s) || /\sv-(if|for|model|bind|on)\b/.test(s)) return 'vue';
    return /<!doctype html|<\/?(html|head|body|div|span|p|a|ul|ol|li|h[1-6]|table|tr|td|form|input|button|label|select|script|style|link|meta|nav|main|header|footer|section|article|img|br)\b/i.test(s) ? 'html' : 'xml';
  }
  return lang in GRAMMAR ? GRAMMAR[lang] : lang;
}

const grammars = new Map();
function loadGrammar(name) {
  if (!/^[\w-]{1,40}$/.test(name)) return Promise.resolve(false);
  if (!grammars.has(name)) {
    grammars.set(name, import(`/vendor/shiki-langs/${name}.mjs`)
      .then((mod) => { addGrammar(mod.default); return true; })
      .catch((err) => { console.warn('No VS Code grammar for', name, err); return false; }));
  }
  return grammars.get(name);
}

const OPEN = '([{';
const CLOSE = ')]}';

/** Lines as token lists, with matching brackets in VS Code's three colors. */
function toTokens(rows) {
  const depth = []; // open brackets, innermost last
  return rows.map((row) => {
    const out = [];
    const add = (n, cls) => { if (out.length && out[out.length - 1] === cls) out[out.length - 2] += n; else out.push(n, cls); };
    for (const [text, color] of row) {
      const cls = color ? `v${color}` : '';
      if (QUIET.has(color) || !/[()[\]{}]/.test(text)) { add(text.length, text.trim() ? cls : out[out.length - 1] || ''); continue; }
      for (const part of text.split(/([()[\]{}])/)) {
        if (!part) continue;
        if (part.length === 1 && OPEN.includes(part)) { add(1, `b${depth.length % 3}`); depth.push(part); continue; }
        const i = part.length === 1 ? CLOSE.indexOf(part) : -1;
        if (i >= 0 && depth[depth.length - 1] === OPEN[i]) { depth.pop(); add(1, `b${depth.length % 3}`); continue; }
        add(part.length, cls);
      }
    }
    return out;
  });
}

async function color(text, lang) {
  const name = text.length <= MAX_TEXTMATE ? grammarOf(lang, text.slice(0, SAMPLE)) : '';
  if (name && await loadGrammar(name)) {
    try { return toTokens(tokenize(text, name)); } catch (err) { console.warn('VS Code grammar failed', name, err); }
  }
  if (!(await load(lang))) return null;
  return toLines(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value);
}

self.onmessage = async (e) => {
  const { id, text, lang, prev } = e.data;
  try {
    const found = lang || await detect(text, prev);
    self.postMessage({ id, lang: found, lines: found ? await color(text, found) : null });
  } catch (err) {
    console.error(err);
    self.postMessage({ id, lang: '', lines: null });
  }
};
