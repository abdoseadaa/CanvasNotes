// Telling languages apart, and code from ordinary writing, by telltale signs.
// No imports: the page, the code worker and tools/test-code-signs.mjs load it.

// The first match wins. highlight.js guesses from keywords, which is weak on
// short code, so these come before it.
const SIGNS = [
  ['php', /^\s*<\?php/],
  ['bash', /^#!.*\b(ba|z)?sh\b/],
  ['python', /^#!.*\bpython/],
  ['javascript', /^#!.*\bnode/],
  ['razor', /^@(page|model|using|inject|inherits)\b[^\n]*$[\s\S]*<\w|^@(code|functions)\s*\{/m],
  ['diff', /^(diff --git |--- a?\/|@@ -\d+)/m],
  ['dockerfile', /^FROM \S+[\s\S]*^(RUN|CMD|COPY|WORKDIR|ENTRYPOINT) /m],
  ['go', /^package \w+\s*$|^func (\(\w+ \*?\w+\) )?\w+\(/m],
  // React: components, className and {…} in tags. With types it's TypeScript.
  ['typescript', /^\s*(export )?(interface \w+[^;(]*\{|type \w+(<.*>)?\s*=)|\bReact\.FC\b|\buse(State|Ref)<|\b(const|let|function) [^=\n]*:\s*(string|number|boolean|void|any|unknown)\b|\([^()\n]*\w\??:\s*(string|number|boolean|any)\b[^()\n]*\)\s*(:\s*\w[^{\n]*)?(=>|\{)/m],
  ['javascript', /^import .* from ['"]|^import ['"]|\bclassName=|\s(on[A-Z]\w+|style|key|value)=\{|\breturn \(?\s*<\w/m],
  ['xml', /^\s*<(\?xml|!doctype|html|svg|div|head|body|p|ul|table|section|a|span|script|style|template)\b/i],
  ['xml', /^\s*<([A-Za-z][\w:.-]*)(\s[^<>]*)?>[\s\S]*<\/\1>\s*$|^\s*<[A-Za-z][\w:.-]*(\s+[\w:.-]+="[^"]*")+\s*\/>/],
  ['sql', /^\s*(select\s[\s\S]*\sfrom\s|insert into\s|create (table|index|view|procedure|or alter)\s|update \S+\s+set\s|alter table\s|delete from\s|with \w+ as \()/i],
  ['fsharp', /^(open [A-Z][\w.]*\s*$|let (rec |mutable |inline )?\w+[^=\n;]*=[^;]*$)[\s\S]*(\|>|\bprintfn?\b|\bmatch \w+ with\b)|\bprintfn "/m],
  ['vbnet', /^\s*(Dim \w+( As |\s*=)|(Public |Private )?(Sub|Function|Module|Class) \w+[^{;]*$[\s\S]*^\s*End (Sub|Function|Module|Class)|Imports [\w.]+\s*$)/m],
  ['csharp', /^\s*(global )?using (static )?[\w.]+;|^\s*using var \w|^\s*namespace [\w.]+\s*[;{]?\s*$|\{\s*get;|\bConsole\.(Write|Read)|\basync Task\b|\bTask<\w|^\s*\[(Http(Get|Post|Put|Delete)|ApiController|Route|Fact|Test|Table|Key|Required|Serializable)\b|\bforeach\s*\(\s*(var|\w+)\s\w+ in\b|\bI?ActionResult\b|\b(string|int|bool|decimal|double|var) \w+ = [^;\n]*;\s*$[\s\S]*\bnew \w+<|\bnew (List|Dictionary|HashSet)<|\bstring\.(Is|Join|Format|Empty)|\b(public|private|protected|internal) (static |readonly |override |virtual |sealed |partial |abstract |async )*(string|bool|decimal|record|struct|int\?|I[A-Z]\w+)\b|\bpublic class \w+\s*:\s*\w|\bWebApplication\.CreateBuilder|\.Map(Get|Post|Put|Delete|Patch|Group)\(|\bResults\.[A-Z]\w+\(|\basync \(\w+ \w+[,)]|\bis (not )?null\b|\.(ToList|ToListAsync|FirstOrDefault|FirstOrDefaultAsync|SaveChangesAsync)\(/m],
  ['objectivec', /^\s*(@interface|@implementation|#import [<"])/m],
  ['cpp', /^\s*#include\s*<(iostream|vector|string|map|memory|algorithm|unordered_map|cstdio)>|\bstd::/m],
  ['c', /^\s*#include\s*[<"][\w/]+\.h[>"]/m],
  ['java', /\bpublic (static|class|interface|enum|final|void)\b[\s\S]*[{;]|^import (static )?java|\bSystem\.out\.|@Override\b/m],
  ['swift', /\bguard let\b|\bfunc \w+\([^)]*\)\s*->|\b(let|var) \w+\s*:\s*\[?(Int|String|Double|Bool)\b|^import (SwiftUI|UIKit|Foundation)\b/m],
  ['rust', /\bfn \w+(<[^>]*>)?\([^)]*\)[^;{]*\{|\blet mut \w|^use \w+(::\w+)+|\bprintln!\(/m],
  ['dart', /^import 'package:|\bWidget build\(|\bvoid main\(\)\s*(async\s*)?\{[\s\S]*\bprint\(/m],
  ['kotlin', /\bfun \w+\([^)]*\)[^{=]*[{=]/],
  ['scala', /^\s*(object|case class|trait) \w+|\bdef \w+[^=\n]*:\s*\w+(\[.*\])?\s*=/m],
  ['python', /^\s*((async )?def \w+\(.*\).*:|class \w+(\(.*\))?:|from [\w.]+ import |import \w+(\.\w+)*( as \w+)?\s*$|elif .*:|if __name__|except\b.*:|with .* as \w+:)/m],
  ['ruby', /^\s*(def \w+[^:{]*|require ['"].*)$[\s\S]*^\s*end\b/m],
  ['lua', /^\s*local (function )?\w+|\bfunction [\w.:]+\([^)]*\)[^{]*$[\s\S]*^end\b/m],
  ['powershell', /^\s*(Get|Set|New|Remove|Write|Invoke|Import|Start|Stop|Install|Add)-[A-Z]\w+|^\s*\$\w+\s*=\s*(Get|New|\[)|\|\s*(Where|ForEach|Select|Sort)-Object\b/m],
  ['php', /^\s*\$\w+\s*=[^=][^\n]*;\s*$|\becho \$|\$this->/m],
  ['javascript', /\b(const|let|var) [\w{[$][^=\n]*=|=>\s*[{(\w]|\bfunction\s*\w*\s*\(|\bconsole\.\w+\(|\brequire\(|\bmodule\.exports\b|\bdocument\.\w+/m],
  ['python', /\bfor \w+ in [^{\n]*[:\]]|^print\(.*\)\s*$/m],
  ['scss', /^\s*(\$[\w-]+\s*:|@(mixin|include|use|extend)\b)|^\s*&[:.\w-]/m],
  ['css', /^\s*([.#:@*]?[\w-]+[^{};\n]*)\{\s*[\w-]+\s*:[^{}]*;?\s*\}|^\s*@(media|keyframes|import|font-face|tailwind)\b|^:root\s*\{/m],
  ['bash', /^\s*(\$ |sudo |npm |npx |yarn |pnpm |git |cd |echo |apt(-get)? |curl |wget |pip3? |docker |dotnet |kubectl |brew |chmod |mkdir |export \w+=)/m],
];

const isJson = (s) => {
  if (!/^\s*[[{]/.test(s) || !/[\]}]\s*$/.test(s)) return false;
  try { const v = JSON.parse(s); return !!v && typeof v === 'object'; } catch { return false; }
};

/** The language of some code, or '' when no sign is clear. */
export function langBySigns(s) {
  if (isJson(s)) return 'json';
  for (const [id, re] of SIGNS) if (re.test(s)) return id;
  const lines = s.split('\n').filter((l) => l.trim() && !/^\s*#/.test(l));
  if (lines.length > 1 && lines.every((l) => /^\s*(- |[\w."'/-]+:(\s|$))/.test(l))) return 'yaml';
  if (lines.length > 1 && lines.every((l) => /^\s*(\[[^\]]+\]\s*$|[\w.-]+\s*=)/.test(l)) && lines.some((l) => /^\s*\[/.test(l))) return 'ini';
  return '';
}

// ---------- code or writing? ----------

// A line that hardly anyone writes in a note.
const CODE_LINE = [
  /[;{}]\s*(\/\/.*)?$/, // ends like a statement or a block
  /^\s*[}\])]+[;,)]*\s*$/,
  /^\s*<\/?[A-Za-z!][^<>]*>/, /<\/[\w:.-]+>\s*$|\/>\s*$/,
  /^\s*(\/\/|\/\*|\*\/|#!|#include\b|#region|#if\b|--\s|<!--)/,
  /^\s*(import|from|using|package|export|require|include)\b.*(['";]|\bimport\b|\bfrom\b)/,
  /^\s*(const|let|var|val|local|final|static|public|private|protected|internal|async|func|fn|fun|def|function|class|interface|struct|enum|type|return|await|throw|yield)\b.*[=({:;]/,
  /^\s*(if|else if|elif|for|foreach|while|switch|catch|using|lock)\s*\(.*\)/, /^\s*(if|elif|for|while|with|try|else|except|finally)\b[^.!?]*:\s*$/,
  /=>|===|!==|&&|\|\||->|::|\+=|\+\+|\?\./,
  /^\s*[\w$.[\]'"]+\s*(=|:=|<-)\s*\S.*;\s*$/, /\|>/, /^\s*[\w$.]+\([^)]*\)[;,{:]?\s*$/, /\.\w+\(.*\)/,
  /^\s*@\w+(\(.*\))?\s*$/, /^\s*\[\w+(\(.*\))?\]\s*$/,
  /^\s*"[^"]*"\s*:\s*\S/,
  /^\s*(SELECT|FROM|WHERE|JOIN|LEFT JOIN|INNER JOIN|GROUP BY|ORDER BY|INSERT INTO|VALUES|UPDATE|SET|CREATE|ALTER|DROP|DELETE FROM|HAVING|LIMIT)\b/,
  /^\s*(\$ )?(npm|npx|yarn|pnpm|pip3?|git|docker|dotnet|kubectl|sudo|cargo|brew|apt-get|curl|wget|chmod|mkdir|cd) [\w./~@-]/,
  /^\s*(end|fi|done|esac|pass|break|continue)\s*;?\s*$/, /^\s*(Dim|End|Imports|Sub)\s+\w+/, /^\s*\$\w+\s*=/,
];
// Lines that count only beside clearer ones: `Price = 20` and `Total: $15;` are also how people write.
const MAYBE = [/^\s*[\w$.[\]'"]+\s*(=|:=|<-)\s*[^;]*$/, /^\s*[\w-]+\s*:\s*[^;{}]+;\s*$/];
const PROSE = /^\s*([-*•]\s+)?[A-Z“"']?[\p{L}'’,]+( [\p{L}\d'’,"“”()-]+){4,}[.!?:]?\s*$/u;

// One line alone has to be more than likely.
const ONE_LINE = [
  /^\s*(export )?(const|let|var)\s+[\w{[$][^=]*=\s*\S/, /^\s*(import|export)\s.*['"][;]?\s*$/, /^\s*(using|namespace|package)\s+[\w.]+;\s*$/,
  /^\s*#include\s*[<"]/, /^\s*(public|private|protected|internal|static|async)\s.*[({;]/, /^\s*(def|class|function|fn|func|fun)\s+\w+.*[({:]/,
  /^\s*<([A-Za-z][\w:.-]*)(\s[^<>]*)?>.*<\/\1>\s*$/, /^\s*<[A-Za-z][\w:.-]*(\s[^<>]*)?\/>\s*$/, /^\s*[\w$.]+\(.*\);\s*$/,
  /^\s*(SELECT\s.+\sFROM\s|INSERT INTO\s|UPDATE\s\S+\sSET\s|DELETE FROM\s|CREATE TABLE\s|ALTER TABLE\s)/,
  /^\s*(\$ )?(npm (i|install|run|ci|init|start|create)|npx|yarn add|pnpm (add|i|dlx)|pip3? install|git (clone|add|commit|push|pull|checkout|rebase|merge|init|remote|config|reset|stash|log|status)|docker (run|build|compose|exec|ps|pull)|dotnet (new|add|run|build|tool|ef|test)|kubectl \w+|sudo \w+|cargo (add|run|build|new)|brew install|apt-get install|curl -?\S*http|chmod [\d+ux]+ )/,
  /^[^{}\n]+\{\s*[\w-]+\s*:\s*[^{}]+;\s*\}\s*$/, /^.*=>\s*(\{.*\}|.*\));?\s*$/, /^\s*(Get|Set|New|Remove|Write|Invoke|Install|Start|Stop)-[A-Z]\w+\s+-?\S/,
];

/** Whether pasted text is code. When in doubt it's writing: that stays editable as before. */
export function looksLikeCode(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n').slice(0, 40000);
  const lines = s.split('\n').filter((l) => l.trim());
  if (!lines.length) return false;
  if (/^\s*https?:\/\/\S+\s*$/.test(s)) return false;
  if (isJson(s)) return /"\s*:|^\s*\[\s*[[{"]/.test(s);
  if (lines.length === 1) return ONE_LINE.some((re) => re.test(lines[0]));
  const prose = lines.filter((l) => PROSE.test(l) && !/[;{}=<>]/.test(l)).length;
  const maybe = lines.filter((l) => MAYBE.some((re) => re.test(l)));
  const sure = lines.filter((l) => !maybe.includes(l) && CODE_LINE.some((re) => re.test(l))).length;
  const code = sure && sure + maybe.length;
  // Nested YAML: a key alone, with a deeper line under it.
  if (lines.length > 2 && !prose && /^\s*[\w.-]+:\s*\n\s+(- )?[\w."'-]+/m.test(s) && lines.every((l) => /^\s*(#|- |[\w."'/-]+:(\s|$))/.test(l))
    && lines.some((l, i) => i && /^\s{2,}\S+:/.test(l))) return true;
  if (/^\s*\[[\w. "-]+\]\s*$/.test(lines[0]) && lines.slice(1).every((l) => /^\s*([#;]|\[|[\w.-]+\s*=)/.test(l))) return true;
  return code >= 2 && code / lines.length >= (langBySigns(s) ? 0.4 : 0.6) && prose / lines.length <= 0.2;
}

/** Whether copied HTML is all code: a <pre>, or one fixed-width font, as editors and code sites copy it. */
export function htmlIsCode(html) {
  const s = String(html || '').slice(0, 200000).replace(/<!--[\s\S]*?-->|<\/?(html|body|meta|head)[^>]*>|<style[\s\S]*?<\/style>/gi, '').trim();
  if (!s || /<(table|h[1-6]|img|ul|ol)\b/i.test(s)) return false;
  if (/^<pre\b[\s\S]*<\/pre>$/i.test(s) && (s.match(/<pre\b/gi) || []).length === 1) return true;
  return /^<(div|span|p|code|font)\b[^>]*font-family:[^;">]*(mono|consolas|courier|menlo|monaco|fira code|cascadia|source code)/i.test(s);
}
