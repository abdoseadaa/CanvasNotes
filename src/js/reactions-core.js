// Reactions: what there is to react with, and how a list of them adds up for
// one thing on a board. No page code: node tools/test-reactions.mjs

/** The server takes these and no others (src/modules/reactions in the server's repository). */
export const KINDS = [
  { id: 'like', emoji: '👍', label: 'Like' },
  { id: 'love', emoji: '❤️', label: 'Love' },
  { id: 'haha', emoji: '😂', label: 'Haha' },
  { id: 'wow', emoji: '😮', label: 'Wow' },
  { id: 'sad', emoji: '😢', label: 'Sad' },
  { id: 'angry', emoji: '😡', label: 'Angry' },
  { id: 'party', emoji: '🎉', label: 'Party' },
];
const BY_ID = new Map(KINDS.map((k) => [k.id, k]));
export const kindOf = (id) => BY_ID.get(id) || null;

/** The server's answer as { me, people, items: Map(item id -> [{ who, kind, at }]) }. Anything odd in it is left out. */
export function readReactions(r) {
  const out = { me: '', people: {}, items: new Map() };
  if (!r || typeof r !== 'object') return out;
  out.me = String(r.me || '');
  for (const [id, mail] of Object.entries(r.people || {})) if (typeof mail === 'string') out.people[id] = mail;
  const seen = new Set();
  for (const x of Array.isArray(r.reactions) ? r.reactions : []) {
    if (!x || typeof x.item !== 'string' || typeof x.who !== 'string' || !BY_ID.has(x.kind) || seen.has(`${x.item}:${x.who}`)) continue;
    seen.add(`${x.item}:${x.who}`);
    if (!out.items.has(x.item)) out.items.set(x.item, []);
    out.items.get(x.item).push({ who: x.who, kind: x.kind, at: x.at });
  }
  return out;
}

/** The same data after this person reacted (kind), or took it back (null). */
export function withMine(data, item, kind) {
  const items = new Map(data.items);
  const rest = (items.get(item) || []).filter((x) => x.who !== data.me);
  const list = kind ? [...rest, { who: data.me, kind, at: new Date().toISOString() }] : rest;
  if (list.length) items.set(item, list); else items.delete(item);
  return { ...data, items };
}
export const mineOn = (data, item) => ((data.items.get(item) || []).find((x) => x.who === data.me) || {}).kind || null;

/** For the pills under an item: [{ kind, n, mine, who: [ids] }], most used first. */
export function summary(data, item) {
  const by = new Map();
  for (const x of data.items.get(item) || []) by.set(x.kind, [...(by.get(x.kind) || []), x.who]);
  const order = (k) => KINDS.findIndex((x) => x.id === k);
  return [...by].map(([kind, who]) => ({ kind, n: who.length, mine: who.includes(data.me), who }))
    .sort((a, b) => b.n - a.n || order(a.kind) - order(b.kind));
}

/** Who reacted with what, this person first: [{ id, mail, me, kind }]. */
export function whoReacted(data, item) {
  return (data.items.get(item) || []).map((x) => ({ id: x.who, mail: data.people[x.who] || '', me: x.who === data.me, kind: x.kind }))
    .sort((a, b) => b.me - a.me || a.mail.localeCompare(b.mail));
}

/** 'You, sam and 3 others' */
export function namesOf(data, who, max = 8) {
  const names = [...who].sort((a, b) => (b === data.me) - (a === data.me)).map((id) => (id === data.me ? 'You' : (data.people[id] || 'Someone').split('@')[0]));
  const shown = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} others`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] || '';
}
