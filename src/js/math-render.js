// KaTeX for math blocks: loads it when the first equation needs it, renders
// into an element, and turns its errors into something readable.

let katex = null;
let loading = null;

export function loadKatex() {
  if (!loading) loading = import('/vendor/katex.mjs').then((m) => { katex = m.default; return katex; }).catch((err) => { loading = null; throw err; });
  return loading;
}

export const MAX_TEX = 10000;
// trust: false blocks \href, \includegraphics and \html…; the limits stop
// macros that expand forever and absurd sizes.
const OPTIONS = { displayMode: true, throwOnError: true, trust: false, maxExpand: 500, maxSize: 30, strict: 'ignore' };

/** Renders tex into el. Returns '' or a message about what's wrong. KaTeX must be loaded. */
export function renderTex(el, tex, opts = {}) {
  if (tex.length > MAX_TEX) return 'This equation is too long.';
  try {
    katex.render(tex, el, { ...OPTIONS, ...opts });
    return '';
  } catch (err) {
    return explain(err, tex);
  }
}

/** The equation as a MathML element, or null (not loaded yet, or not valid). */
export function mathML(tex) {
  if (!katex || !tex) return null;
  const el = document.createElement('span');
  return renderTex(el, tex, { output: 'mathml' }) ? null : el.querySelector('math');
}

function explain(err, tex) {
  const msg = String(err && err.message ? err.message : err).replace(/^KaTeX parse error:\s*/, '');
  let m;
  if ((m = /^Undefined control sequence: (\\\S+)/.exec(msg))) return `Unknown command ${m[1]}`;
  if (err instanceof RangeError) return 'This equation is nested too deep.';
  if (/Too many expansions/.test(msg)) return 'This equation expands too many times.';
  if (/^Expected '\}'|Unexpected end of input in a macro argument|expected '\}'/.test(msg)) return 'A closing } is missing.';
  if (/^Extra \}|got '\}'/.test(msg)) return 'There is a } too many, or something is missing before it.';
  if ((m = /Expected group (?:after|as (?:superscript|subscript|argument to)) '([^']+)'/.exec(msg))) return `Something is missing after ${m[1]}`;
  if (/Double superscript/.test(msg)) return 'Two ^ in a row. Put braces around one part, like {x^2}^3.';
  if (/Double subscript/.test(msg)) return 'Two _ in a row. Put braces around one part, like {x_1}_2.';
  if (/Expected '\\right'/.test(msg)) return '\\left needs a matching \\right.';
  if ((m = /No such environment: (\S+)/.exec(msg))) return `Unknown environment ${m[1]}`;
  if (/Expected '\\end'|Expected & or|Mismatch: \\begin/.test(msg)) return 'A \\begin is missing its \\end.';
  if (/Can't use function '\$'|Unexpected character: '\$'/.test(msg)) return 'Leave out the $ signs.';
  if (/Expected 'EOF', got '&'/.test(msg)) return '& only works inside a matrix or aligned block. For the character, type \\&.';
  if (/Expected 'EOF', got '#'/.test(msg)) return 'For the # character, type \\#.';
  const pos = err && Number.isInteger(err.position) ? err.position : -1;
  if (pos >= 0 && pos < tex.length) return `This part isn't valid LaTeX: ${tex.slice(pos, pos + 20)}`;
  return `This isn't valid LaTeX: ${msg.replace(/ at (position|end of input).*$/s, '')}`;
}
