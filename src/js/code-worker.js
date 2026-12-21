// Colors code off the page's thread, so typing never waits for it.
//
// in:  { id, text, lang, prev }   lang '' detects the language; prev is the last one detected
// out: { id, lang, lines }        lines: one [length, class, length, class...] list per line

import hljs from '/vendor/hljs-core.js';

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

// Telltale signs come first: highlight.js guesses from keywords, which is weak on short code.
const SIGNS = [
  ['php', /^\s*<\?php/],
  ['bash', /^#!.*\b(ba|z)?sh\b/],
  ['python', /^#!.*\bpython/],
  ['javascript', /^#!.*\bnode/],
  ['xml', /^\s*<(\?xml|!doctype|html|svg|div|head|body|p|ul|table|section|a|span|script|style)\b/i],
  ['diff', /^(diff --git |--- a?\/|@@ -\d+)/m],
  ['dockerfile', /^FROM \S+[\s\S]*^(RUN|CMD|COPY|WORKDIR|ENTRYPOINT) /m],
  ['sql', /^\s*(select\s[\s\S]*\sfrom\s|insert into\s|create (table|index|view)\s|update \S+ set\s|alter table\s|delete from\s)/i],
  ['csharp', /^\s*(using System\b|namespace [\w.]+\s*[;{])/m],
  ['cpp', /^\s*#include\s*<(iostream|vector|string|map|memory|algorithm)>|\bstd::/m],
  ['c', /^\s*#include\s*[<"][\w/]+\.h[>"]/m],
  ['java', /\bpublic (static|class|interface|enum|final)\b[\s\S]*[{;]|^import java/m],
  ['swift', /\bguard let\b|\bfunc \w+\([^)]*\)\s*->|\b(let|var) \w+\s*:\s*\[?(Int|String|Double|Bool)\b/],
  ['go', /^package \w+\s*$|^func (\(\w+ \*?\w+\) )?\w+\(/m],
  ['rust', /\bfn \w+(<[^>]*>)?\([^)]*\)[^;{]*\{|\blet mut \w|^use \w+(::\w+)+/m],
  ['kotlin', /\bfun \w+\([^)]*\)[^{=]*[{=]/],
  ['python', /^\s*(def \w+\(.*\).*:|class \w+.*:|from [\w.]+ import |import \w+(\.\w+)*( as \w+)?\s*$|elif .*:|if __name__)/m],
  ['ruby', /^\s*(def \w+[^:{]*|require ['"].*)$[\s\S]*^\s*end\b/m],
  ['powershell', /^\s*(Get|Set|New|Remove|Write|Invoke|Import|Start|Stop)-[A-Z]\w+|^\s*\$\w+\s*=\s*(Get|New|\[)/m],
  ['typescript', /^\s*(export )?(interface \w+[^;]*\{|type \w+(<.*>)?\s*=)|\b(const|let|function) [^=\n]*:\s*(string|number|boolean|void|any)\b/m],
  ['javascript', /\b(const|let|var) [\w{[][^=\n]*=|=>\s*[{(\w]|\bfunction\s*\w*\s*\(|\bconsole\.\w+\(|\brequire\(|^import .* from ['"]/m],
  ['python', /\bfor \w+ in [^{\n]*[:\]]|^print\(.*\)\s*$/m],
  ['css', /^\s*([.#:@]?[\w-]+[^{};\n]*)\{\s*[\w-]+\s*:[^{}]*;?\s*\}/m],
  ['bash', /^\s*(\$ |sudo |npm |npx |git |cd |echo |apt(-get)? |curl |pip3? |docker |brew |export \w+=)/m],
];

function bySigns(s) {
  if (/^\s*[[{]/.test(s) && /[\]}]\s*$/.test(s)) { try { JSON.parse(s); return 'json'; } catch { /* not JSON */ } }
  for (const [id, re] of SIGNS) if (re.test(s)) return id;
  const lines = s.split('\n').filter((l) => l.trim() && !/^\s*#/.test(l));
  if (lines.length > 1 && lines.every((l) => /^\s*(- |[\w."'/-]+:(\s|$))/.test(l))) return 'yaml';
  if (lines.length > 1 && lines.every((l) => /^\s*(\[[^\]]+\]\s*$|[\w.-]+\s*=)/.test(l)) && lines.some((l) => /^\s*\[/.test(l))) return 'ini';
  return '';
}

async function detect(text, prev) {
  const s = text.slice(0, SAMPLE);
  if (!s.trim()) return '';
  const sure = bySigns(s);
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

// highlight.js scopes, reduced to the colors in css/code.css.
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

self.onmessage = async (e) => {
  const { id, text, lang, prev } = e.data;
  try {
    const found = lang || await detect(text, prev);
    if (!found || !(await load(found))) { self.postMessage({ id, lang: found, lines: null }); return; }
    const res = hljs.highlight(text, { language: found, ignoreIllegals: true });
    self.postMessage({ id, lang: found, lines: toLines(res.value) });
  } catch (err) {
    console.error(err);
    self.postMessage({ id, lang: '', lines: null });
  }
};
