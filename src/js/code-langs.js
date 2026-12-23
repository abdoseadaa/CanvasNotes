// Languages for code blocks. Each id is a highlight.js language file (razor
// aside); code-worker.js has the VS Code grammar that goes with it. Both are
// served from /vendor/ (see main.js) and loaded when first needed.

// id, label, other names and file extensions
const LIST = [
  ['bash', 'Bash', 'sh zsh shell'],
  ['basic', 'BASIC', 'bas'],
  ['c', 'C', 'h'],
  ['clojure', 'Clojure', 'clj'],
  ['cmake', 'CMake', ''],
  ['coffeescript', 'CoffeeScript', 'coffee'],
  ['cpp', 'C++', 'c++ cc cxx hpp hh arduino ino'],
  ['csharp', 'C#', 'cs c# dotnet .net'],
  ['css', 'CSS', ''],
  ['dart', 'Dart', 'flutter'],
  ['delphi', 'Delphi', 'pascal pas'],
  ['diff', 'Diff', 'patch'],
  ['dockerfile', 'Dockerfile', 'docker'],
  ['dos', 'Batch', 'bat cmd dos'],
  ['elixir', 'Elixir', 'ex exs'],
  ['elm', 'Elm', ''],
  ['erlang', 'Erlang', 'erl'],
  ['excel', 'Excel formula', 'xls xlsx'],
  ['fortran', 'Fortran', 'f90 f95'],
  ['fsharp', 'F#', 'fs f#'],
  ['gherkin', 'Gherkin', 'feature'],
  ['glsl', 'GLSL', 'shader vert frag'],
  ['go', 'Go', 'golang'],
  ['graphql', 'GraphQL', 'gql'],
  ['groovy', 'Groovy', 'gradle'],
  ['haskell', 'Haskell', 'hs'],
  ['http', 'HTTP', 'https'],
  ['ini', 'INI and TOML', 'ini toml cfg conf env'],
  ['java', 'Java', ''],
  ['javascript', 'JavaScript', 'js jsx react mjs cjs node'],
  ['json', 'JSON', 'jsonc json5'],
  ['julia', 'Julia', 'jl'],
  ['kotlin', 'Kotlin', 'kt kts'],
  ['latex', 'LaTeX', 'tex'],
  ['less', 'Less', ''],
  ['lisp', 'Lisp', 'el lsp'],
  ['lua', 'Lua', ''],
  ['makefile', 'Makefile', 'make mk'],
  ['markdown', 'Markdown', 'md mkd'],
  ['matlab', 'MATLAB', 'octave'],
  ['nginx', 'Nginx', ''],
  ['nix', 'Nix', ''],
  ['objectivec', 'Objective-C', 'objc mm'],
  ['ocaml', 'OCaml', 'ml'],
  ['perl', 'Perl', 'pl pm'],
  ['pgsql', 'PostgreSQL', 'postgres'],
  ['php', 'PHP', ''],
  ['powershell', 'PowerShell', 'ps1 psm1 pwsh ps'],
  ['prolog', 'Prolog', ''],
  ['properties', 'Properties', ''],
  ['protobuf', 'Protocol Buffers', 'proto'],
  ['python', 'Python', 'py pyw python3'],
  ['r', 'R', ''],
  ['razor', 'Razor', 'cshtml blazor'],
  ['ruby', 'Ruby', 'rb'],
  ['rust', 'Rust', 'rs'],
  ['scala', 'Scala', 'sc'],
  ['scheme', 'Scheme', 'scm'],
  ['scss', 'SCSS', 'sass'],
  ['sql', 'SQL', 'mysql sqlite tsql'],
  ['swift', 'Swift', ''],
  ['typescript', 'TypeScript', 'ts tsx mts cts angular'],
  ['vbnet', 'Visual Basic', 'vb'],
  ['verilog', 'Verilog', 'v sv systemverilog'],
  ['vhdl', 'VHDL', 'vhd'],
  ['vim', 'Vim script', 'vimrc'],
  ['wasm', 'WebAssembly', 'wat'],
  ['x86asm', 'x86 assembly', 'asm nasm'],
  ['xml', 'HTML and XML', 'html xml htm svg xhtml vue svelte plist xaml csproj'],
  ['yaml', 'YAML', 'yml'],
];

/** 'plain' turns colors off; '' (not in the list) means detect. */
export const PLAIN = 'plain';
export const LANGS = [{ id: PLAIN, label: 'Plain text', names: ['text', 'txt', 'plaintext', 'none'] },
  ...LIST.map(([id, label, names]) => ({ id, label, names: names.split(' ').filter(Boolean) }))];

const byName = new Map();
for (const l of LANGS) { byName.set(l.id, l); l.names.forEach((n) => { if (!byName.has(n)) byName.set(n, l); }); }

/** The id for a name people write after ``` or in the picker ('js', 'c++', 'Python'), or ''. */
export function langId(name) {
  const n = String(name || '').trim().toLowerCase();
  const l = byName.get(n) || LANGS.find((x) => x.label.toLowerCase() === n);
  return l ? l.id : '';
}

export const langLabel = (id) => (byName.get(id) ? byName.get(id).label : '');

/** Language from a file name: 'app.py' -> 'python', 'Dockerfile' -> 'dockerfile'. */
export function langFromFile(name) {
  const base = String(name || '').trim().toLowerCase().split(/[\\/]/).pop();
  if (base === 'dockerfile' || base === 'makefile') return base;
  if (base === 'cmakelists.txt') return 'cmake';
  const m = /\.([a-z0-9+#]{1,12})$/.exec(base);
  return m ? langId(m[1]) : '';
}

// VS Code's own names, where they differ. It puts the name on the clipboard.
const VSCODE = {
  javascriptreact: 'javascript', typescriptreact: 'typescript', shellscript: 'bash', 'objective-c': 'objectivec', 'objective-cpp': 'objectivec',
  bat: 'dos', vb: 'vbnet', dockercompose: 'yaml', viml: 'vim', 'cuda-cpp': 'cpp', 'aspnetcorerazor': 'razor',
};
export const langFromVSCode = (mode) => VSCODE[String(mode || '').toLowerCase()] || langId(mode);

/** Languages the picker shows for what was typed, best matches first. */
export function searchLangs(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return LANGS;
  const score = (l) => {
    const names = [l.id, l.label.toLowerCase(), ...l.names];
    if (names.includes(s)) return 0;
    if (names.some((n) => n.startsWith(s))) return 1;
    return names.some((n) => n.includes(s)) ? 2 : 9;
  };
  return LANGS.map((l) => [score(l), l]).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0]).map(([, l]) => l);
}
