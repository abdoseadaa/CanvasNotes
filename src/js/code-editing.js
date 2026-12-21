// Editing for the code field: its own undo, and edits made by keys.
//
// The browser's undo only covers scripted edits made with execCommand, which
// takes many seconds for a few thousand lines, so the field keeps its own
// list of changes. Typing is grouped the way a normal field does it.

const GROUP_MS = 800;
const LIMIT = 500;

/**
 * onEdit(scripted) runs after every change to the field, typed or scripted.
 * Returns { edit(from, to, text, a, b), undo(), redo() }.
 */
export function codeHistory(ta, onEdit) {
  let text = ta.value; // as of the last recorded change
  let sel = [0, 0]; // selection before the change being made
  let undos = [];
  let redos = [];
  let composing = false;

  function record(kind, now) {
    const next = ta.value;
    if (next === text) return;
    let a = 0;
    const max = Math.min(text.length, next.length);
    while (a < max && text[a] === next[a]) a++;
    // Typing a letter next to the same letter: the caret says which one is new.
    if (kind === 'type') a = Math.min(a, sel[0]);
    let z = 0;
    while (z < max - a && text[text.length - 1 - z] === next[next.length - 1 - z]) z++;
    const ch = { at: a, del: text.slice(a, text.length - z), ins: next.slice(a, next.length - z), before: sel, after: [ta.selectionStart, ta.selectionEnd], kind, time: now };
    const last = undos[undos.length - 1];
    const joins = last && kind && last.kind === kind && now - last.time < GROUP_MS && !redos.length;
    if (joins && kind === 'type' && !ch.del && ch.at === last.at + last.ins.length && !ch.ins.includes('\n')) {
      last.ins += ch.ins;
      last.after = ch.after;
      last.time = now;
    } else if (joins && kind === 'erase' && !ch.ins && !last.ins && ch.at + ch.del.length === last.at) {
      last.del = ch.del + last.del;
      last.at = ch.at;
      last.after = ch.after;
      last.time = now;
    } else {
      undos.push(ch);
      if (undos.length > LIMIT) undos.shift();
    }
    redos = [];
    text = next;
  }

  ta.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); return; }
    if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); return; }
    if (!composing) sel = [ta.selectionStart, ta.selectionEnd];
  });
  ta.addEventListener('compositionstart', () => { composing = true; });
  ta.addEventListener('compositionend', () => { composing = false; record('', Date.now()); });
  ta.addEventListener('input', (e) => {
    if (!composing) record({ insertText: 'type', deleteContentBackward: 'erase' }[e.inputType] || '', Date.now());
    onEdit(false);
  });

  /** One undoable change: replaces [from, to) with ins, then selects [a, b]. */
  function edit(from, to, ins, a, b = a) {
    sel = [ta.selectionStart, ta.selectionEnd];
    ta.setRangeText(ins, from, to);
    ta.setSelectionRange(a, b);
    record('', Date.now());
    onEdit(true);
  }

  function step(from, to, back) {
    const ch = from.pop();
    if (!ch) return;
    to.push(ch);
    const [out, into] = back ? [ch.ins, ch.del] : [ch.del, ch.ins];
    ta.setRangeText(into, ch.at, ch.at + out.length);
    ta.setSelectionRange(...(back ? ch.before : ch.after));
    text = ta.value;
    ch.kind = ''; // typing after an undo starts a new step
    onEdit(true);
  }
  function undo() { step(undos, redos, true); }
  function redo() { step(redos, undos, false); }

  return { edit, undo, redo };
}

/** A tab, or the number of spaces the code already indents by. */
export function indentUnit(text, lang) {
  const head = text.slice(0, 20000);
  if (/^\t/m.test(head)) return '\t';
  const widths = (head.match(/^ +(?=\S)/gm) || []).map((s) => s.length);
  if (widths.length) return ' '.repeat(Math.min(...widths) >= 4 ? 4 : 2);
  return ' '.repeat(['python', 'java', 'csharp', 'rust', 'c', 'cpp', 'kotlin', 'php'].includes(lang) ? 4 : 2);
}

/** Tab: to the next stop, or every selected line. Shift+Tab: takes one step off each line. */
export function indent(ta, edit, unit, out) {
  const v = ta.value;
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const from = v.lastIndexOf('\n', s - 1) + 1;
  if (!out && !v.slice(s, e).includes('\n')) {
    const ins = unit === '\t' ? unit : ' '.repeat(unit.length - ((s - from) % unit.length));
    edit(s, e, ins, s + ins.length);
    return;
  }
  // A selection that ends at the start of a line doesn't include that line.
  const last = e > s && v[e - 1] === '\n' ? e - 1 : e;
  const nl = v.indexOf('\n', last);
  const to = nl < 0 ? v.length : nl;
  const one = new RegExp(`^(\\t| {1,${unit === '\t' ? 4 : unit.length}})`);
  let first = 0;
  let total = 0;
  const next = v.slice(from, to).split('\n').map((l, i) => {
    const r = out ? l.replace(one, '') : l && unit + l;
    if (!i) first = r.length - l.length;
    total += r.length - l.length;
    return r;
  });
  if (total) edit(from, to, next.join('\n'), s === from ? from : Math.max(from, s + first), Math.max(from, e + total));
}

/** Enter: keeps the line's indentation, one step deeper after an opening bracket. */
export function newLine(ta, edit, unit) {
  const v = ta.value;
  const s = ta.selectionStart;
  const line = v.slice(v.lastIndexOf('\n', s - 1) + 1, s);
  const pad = /^[ \t]*/.exec(line)[0];
  const open = /[{[(]\s*$/.test(line);
  const closes = open && /^[ \t]*[}\])]/.test(v.slice(ta.selectionEnd, ta.selectionEnd + 200));
  const ins = `\n${pad}${open ? unit : ''}`;
  edit(s, ta.selectionEnd, ins + (closes ? `\n${pad}` : ''), s + ins.length);
}

/** A closing bracket typed on an indented empty line moves out one step. Returns true when it did. */
export function closeBracket(ta, edit, unit, key) {
  const s = ta.selectionStart;
  if (s !== ta.selectionEnd) return false;
  const from = ta.value.lastIndexOf('\n', s - 1) + 1;
  const pad = ta.value.slice(from, s);
  if (!pad || pad.trim() || !pad.endsWith(unit)) return false;
  const at = s - unit.length;
  edit(at, s, key, at + 1);
  return true;
}
