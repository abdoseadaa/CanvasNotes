// Understands simple commands without AI. No DOM or app state here: parse() and
// suggest() get everything they need in `ctx`:
//   { boards: [{ id, title }], boardId, commands: [{ id, label }], ai: [{ label }] }
//
// Commands become one of these actions. The AI task (main/ai-tasks/voice.js)
// can only return the same ones, and voice.js checks each before running it.
//   new_board { title }          open_board { board }        rename_board { title }
//   delete_board { board }       add_text { text }           add_sticky { text }
//   add_checklist { title, items }   set_view { view }       search { query }
//   undo {}   redo {}   delete_selection {}
//   ai_action { label, scope: 'selection' | 'board' }        run_command { command }

const FILLER = /^(?:(?:hey|hi|ok|okay|please|now|so|um|uh|(?:can|could|would|will) you|i want to|i need to|i'd like to|i would like to|let's|canvas ?notes)\b[\s,]*)+/i;
const DROP = new Set(['this', 'that', 'it', 'a', 'an', 'the', 'my', 'our', 'please', 'me']);
const STEP = /(?:,|\band\b|\bthen\b)\s+(?:then\s+)?(?:add|open|create|make|write|switch|delete|remove|search|rename|undo|summari[sz]e|go to|export|turn)\b/i;

export const norm = (s) => String(s || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
  .replace(/['\u2019]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .replace(/\b(\w+)ise\b/g, (m, a) => (/^(?:summar|organ|categor|visual|priorit)$/.test(a) ? `${a}ize` : m));
const words = (s) => norm(s).split(' ').filter(Boolean);
const key = (s, alsoBoard = false) => words(s).filter((w) => !DROP.has(w) && !(alsoBoard && (w === 'board' || w === 'notes' || w === 'note' || w === 'page' || w === 'everything' || w === 'selection'))).join(' ');
const tidyEnd = (s) => s.trim().replace(/[\s.!?;,]+$/u, '').trim();
const unquote = (s) => tidyEnd(s).replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/gu, '').trim();

function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Boards a spoken name could mean, best kind of match only. */
export function findBoards(name, boards) {
  const strip = (s) => norm(s).replace(/^(?:my|the|our) /, '').replace(/ board$/, '');
  const q = strip(name);
  if (!q) return [];
  const list = boards.map((b) => ({ b, t: strip(b.title || 'Untitled') }));
  const exact = list.filter((x) => x.t === q);
  if (exact.length) return exact.map((x) => x.b);
  const qw = q.split(' ');
  const has = list.filter((x) => qw.every((w) => x.t.split(' ').includes(w)));
  if (has.length) return has.map((x) => x.b);
  if (q.length < 4) return [];
  return list.filter((x) => x.t && distance(x.t, q) <= Math.max(1, Math.floor(q.length / 5))).map((x) => x.b);
}

/** "milk, eggs and bread" -> ['milk', 'eggs', 'bread'] */
export function splitItems(s) {
  const parts = tidyEnd(s).split(/\s*[,;\n]\s*/).filter(Boolean);
  const last = parts.pop();
  if (last === undefined) return [];
  const and = /^(?:and|&)\s+(.+)$/i.exec(last);
  if (and) parts.push(and[1]);
  else if (parts.length) { const m = /^(.+)\s+(?:and|&)\s+(.+)$/i.exec(last); parts.push(...(m ? [m[1], m[2]] : [last])); } // the last "and" ends the list
  else parts.push(...last.split(/\s+(?:and|&)\s+/i));
  return parts.map((p) => p.trim()).filter(Boolean);
}

// Commands that have an action of their own.
const AS_ACTION = {
  'board.new': { type: 'new_board', title: '' }, 'view.tidy': { type: 'set_view', view: 'tidy' }, 'view.space': { type: 'set_view', view: 'space' },
  'view.kanban': { type: 'set_view', view: 'kanban' }, 'view.calendar': { type: 'set_view', view: 'calendar' }, 'view.draw': { type: 'set_view', view: 'draw' },
  'edit.undo': { type: 'undo' }, 'edit.redo': { type: 'redo' }, 'search.open': { type: 'search', query: '' },
};
export const commandAction = (id) => (Object.hasOwn(AS_ACTION, id) ? { ...AS_ACTION[id] } : { type: 'run_command', command: id });

const sure = (a) => ({ sure: true, actions: [a] });
const either = (list) => (list.length === 1 ? sure(list[0]) : { sure: false, actions: list.slice(0, 4) });

function matchAi(t, ctx) {
  const scope = /\b(?:board|page|everything|all)\b/i.test(t) ? 'board' : 'selection';
  const k = key(t, true);
  const hit = k && ctx.ai.find((a) => key(a.label, true) === k);
  return hit ? { type: 'ai_action', label: hit.label, scope } : null;
}

function matchCommand(t, ctx) {
  const n = norm(t);
  const k = key(t);
  const bare = key(t.replace(/^(?:open|show|run)\s+/i, ''));
  const exact = ctx.commands.find((c) => norm(c.label) === n) || ctx.commands.find((c) => key(c.label) === k)
    || (bare && ctx.commands.find((c) => key(c.label) === bare || key(c.label) === `open ${bare}`));
  if (exact) return exact;
  // Most of a command's words, in any order, and only one command like it.
  const kw = k.split(' ').filter(Boolean);
  if (kw.length < 2) return null;
  const near = ctx.commands.filter((c) => { const l = key(c.label).split(' '); return kw.every((w) => l.includes(w)) && kw.length >= l.length * 0.6; });
  return near.length === 1 ? near[0] : null;
}

/** { sure, actions } for a command understood here, or null. */
export function parse(text, ctx, { loose = false } = {}) {
  const asked = String(text || '').trim();
  // "Could you write down call Sam?": the question mark isn't part of the note.
  const t = (/^(?:please\s+)?(?:can|could|would|will) you\b/i.test(asked) ? asked.replace(/\?$/, '') : asked).replace(FILLER, '');
  if (!t) return null;
  let m;

  // Everything after "write down" is taken word for word.
  m = /^(?:write|note|jot|take)\s+(?:this\s+|that\s+|it\s+)?down\b[\s:,.\u2013\u2014-]*(\S.*)$/is.exec(t)
    || /^(?:take|make|add)\s+a\s+note\s*(?::|,|\bsaying\b|\bthat says\b)[\s:,]*(\S.*)$/is.exec(t)
    || /^add\s+(?:a\s+|some\s+)?text\s*(?::|,|\bsaying\b|\bthat says\b)[\s:,]*(\S.*)$/is.exec(t);
  if (m) return sure({ type: 'add_text', text: m[1].trim() });

  const s = tidyEnd(t);
  if (/^undo(?: (?:that|it|this|(?:the |my )?last(?: (?:thing|change|step|one))?))?$/i.test(s)) return sure({ type: 'undo' });
  if (/^redo(?: (?:that|it|this))?$/i.test(s)) return sure({ type: 'redo' });

  const n = norm(s);
  const exact = ctx.commands.find((c) => norm(c.label) === n);
  if (exact) return sure(commandAction(exact.id));
  if (!loose && STEP.test(s)) return null; // several steps, or a list that only looks like it

  if (/^(?:(?:create|make|start|add|open)\s+)?(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+|blank\s+|empty\s+)+board$/i.test(s)) return sure({ type: 'new_board', title: '' });
  m = /^(?:create|make|start|add|open)?\s*(?:me\s+)?(?:a\s+)?(?:new\s+)?board\s+(?:called|named|titled)\b[\s:,]*(.+)$/i.exec(s)
    || /^(?:(?:create|make|start|add|open)\s+)?(?:a\s+)?new\s+board\b[\s:,]*(?!(?:for|with|from|about|and|in|on|of|to|where|that)\b)(\S+(?:\s+\S+){0,3})$/i.exec(s);
  if (m) return sure({ type: 'new_board', title: unquote(m[1]) });

  m = /^(?:rename|call)\s+(?:this|the|my)\s+board\s+(?:to\s+|as\s+)?(.+)$/i.exec(s);
  if (m) return sure({ type: 'rename_board', title: unquote(m[1]) });

  if (/^(?:delete|remove|trash)\s+(?:this|the|the current)\s+board$/i.test(s)) return ctx.boardId ? sure({ type: 'delete_board', board: ctx.boardId }) : null;
  m = /^(?:delete|remove|trash)\s+(?:the\s+|my\s+)?(.+?)\s+board$/i.exec(s) || /^(?:delete|remove|trash)\s+(?:the\s+)?board\s+(?:called\s+|named\s+)?(.+)$/i.exec(s);
  if (m) { const b = findBoards(unquote(m[1]), ctx.boards); return b.length ? either(b.map((x) => ({ type: 'delete_board', board: x.id }))) : null; }
  if (/^(?:delete|remove)\s+(?:this|that|it|these|those|the selection|selected (?:notes?|cards?|blocks?)|the selected (?:notes?|cards?|blocks?)|this (?:note|card|block))$/i.test(s)) return sure({ type: 'delete_selection' });

  m = /^(?:(?:switch|change|go|turn)\s+(?:me\s+)?(?:back\s+)?to\s+|show\s+(?:me\s+)?)?(?:the\s+)?(space|tidy|kanban|calendar|draw|drawing)(?:\s+(?:view|mode))?$/i.exec(s);
  if (m) return sure({ type: 'set_view', view: m[1].toLowerCase().replace('drawing', 'draw') });

  m = /^(?:add|make|create|new|start|write)?\s*(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?(?:(\w+)\s+)?(?:checklist|check list|to-?\s?do list|todo|list)(?:\s+(?:called|named|titled)\s+(.+?))?\s*(?::|\bwith\b|\bof\b|\bcontaining\b)\s*(.+)$/i.exec(s);
  if (m && !/^(?:a|an|the|my|new|bullet|bulleted)$/i.test(m[1] || '')) {
    const items = splitItems(m[3]);
    const kind = m[1] && !/^(?:add|make|create|start|write|me)$/i.test(m[1]) ? `${m[1][0].toUpperCase()}${m[1].slice(1)} list` : '';
    if (items.length) return sure({ type: 'add_checklist', title: m[2] ? unquote(m[2]) : kind, items });
  }
  m = /^(?:add|make|create|new|put)?\s*(?:a\s+)?(?:new\s+)?sticky(?:\s+note)?\s*(?::|\bsaying\b|\bthat says\b|\bwith\b)[\s:,]*(\S.*)$/is.exec(t);
  if (m) return sure({ type: 'add_sticky', text: m[1].trim() });

  m = /^(?:search|look)\s+(?:(?:in\s+|through\s+)?(?:my\s+|all\s+|the\s+)?(?:notes|boards)\s+)?for\s+(.+)$/i.exec(s) || /^search\s+(.+)$/i.exec(s);
  if (m) return sure({ type: 'search', query: unquote(m[1]) });

  const ai = matchAi(s, ctx);
  if (ai) return sure(ai);

  const cmd = matchCommand(s, ctx);
  m = /^(?:open|go to|go back to|switch to|show(?: me)?|take me to)\s+(.+)$/i.exec(s);
  if (m) {
    const b = findBoards(unquote(m[1]), ctx.boards).map((x) => ({ type: 'open_board', board: x.id }));
    if (b.length) return either(cmd && !/\bboard$/i.test(s) ? [...b, commandAction(cmd.id)] : b);
  }
  if (cmd) return sure(commandAction(cmd.id));
  m = /^find\s+(?:me\s+)?(.+)$/i.exec(s);
  if (m && !/^(?:duplicate|conflict|similar|related)/i.test(m[1])) return sure({ type: 'search', query: unquote(m[1]) });
  return null;
}

/** The closest things a command could mean, for asking back. Never empty for real text. */
export function suggest(text, ctx) {
  const out = [];
  const add = (a) => { if (a && !out.some((x) => JSON.stringify(x) === JSON.stringify(a))) out.push(a); };
  const p = parse(text, ctx, { loose: true });
  if (p) p.actions.forEach(add);
  const said = new Set(words(text).filter((w) => w.length > 2 && !DROP.has(w) && !['open', 'show', 'board', 'and', 'for', 'with', 'new', 'add'].includes(w)));
  const score = (label) => { const l = words(label); const hits = l.filter((w) => said.has(w)).length; return hits ? hits / l.length + hits : 0; };
  [
    ...ctx.boards.map((b) => ({ s: score(b.title) * 1.1, a: { type: 'open_board', board: b.id } })),
    ...ctx.ai.map((x) => ({ s: score(x.label), a: { type: 'ai_action', label: x.label, scope: 'selection' } })),
    ...ctx.commands.map((c) => ({ s: score(c.label), a: commandAction(c.id) })),
  ].filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).forEach((x) => add(x.a));
  const plain = String(text || '').trim();
  if (plain) {
    add({ type: 'add_text', text: plain });
    if (plain.length <= 80) add({ type: 'search', query: tidyEnd(plain) });
  }
  return out.slice(0, 4);
}
