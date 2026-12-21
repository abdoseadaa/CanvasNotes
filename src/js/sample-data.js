// Made-up data for tables, and placeholder text. No DOM, no network.
//
// Everything is fictional: emails use example.com and phone numbers are
// 555-0100 to 555-0199, which are both set aside for this.

const FIRST = ('Amira Ben Carla Dmitri Elena Farid Grace Hugo Ines Jamal Keiko Liam Maya Nadia Omar Priya Quinn Rosa Samir Tara '
  + 'Umar Vera Wei Yara Zane Aisha Bruno Chloe Diego Esther Felix Hana Ivan Julia Karim Leila Marco Nina Otis Paula').split(' ');
const LAST = ('Abbas Bennett Costa Dawson Engel Farouk Garcia Hassan Ivanova Jensen Kim Larsen Mansour Novak Okafor Patel Reyes Santos Tanaka '
  + 'Underwood Vargas Weber Yilmaz Zhang Archer Blake Cohen Duarte Ellis Fischer Haddad Ito Khan Lopez Moreau Nguyen Olsen Park Rossi Silva').split(' ');
const COMPANY = [['Bright', 'Harbor', 'Cedar', 'Blue Kite', 'Copper', 'Silver Oak', 'Paper Moon', 'Juniper', 'Lantern', 'Cobalt', 'Red Fern', 'Tidewater', 'Maple', 'Sunrise', 'Pebble', 'Quiet River'],
  ['Studio', 'Supply', 'Labs', 'Foods', 'Logistics', 'Design', 'Works', 'Partners', 'Books', 'Travel', 'Energy', 'Health']];
const JOB = ['Accountant', 'Architect', 'Product designer', 'Teacher', 'Software engineer', 'Nurse', 'Project manager', 'Sales manager', 'Chef', 'Editor', 'Data analyst',
  'Electrician', 'Office manager', 'Photographer', 'Researcher', 'Support specialist', 'Translator', 'Marketing lead', 'Pharmacist', 'Recruiter'];
const PLACE = ['Cairo|Egypt', 'Lisbon|Portugal', 'Toronto|Canada', 'Osaka|Japan', 'Nairobi|Kenya', 'Lyon|France', 'Austin|United States', 'Seoul|South Korea', 'Rabat|Morocco', 'Berlin|Germany',
  'Lima|Peru', 'Pune|India', 'Oslo|Norway', 'Izmir|Türkiye', 'Melbourne|Australia', 'Bogotá|Colombia', 'Leeds|United Kingdom', 'Accra|Ghana', 'Turin|Italy', 'Hanoi|Vietnam', 'Amman|Jordan', 'Seville|Spain'].map((s) => s.split('|'));
const STREET = [['Maple', 'Station', 'Garden', 'Mill', 'Harbor', 'Orchard', 'Lake', 'Chapel', 'Market', 'Hill', 'River', 'Olive', 'School', 'Bridge'], ['Street', 'Road', 'Lane', 'Avenue']];
const STATUS = ['To do', 'In progress', 'In review', 'Blocked', 'Done'];
const SENTENCE = [['The team', 'A customer', 'The supplier', 'Our partner', 'The new intern', 'The office', 'A visitor', 'The driver'],
  ['asked for', 'approved', 'sent back', 'finished', 'is waiting for', 'found', 'moved', 'reviewed'],
  ['the first draft', 'a second quote', 'the spare keys', 'the new schedule', 'a smaller order', 'the signed form', 'the blue samples', 'the meeting notes'],
  ['this morning', 'before lunch', 'last week', 'on Tuesday', 'after the call', 'ahead of time', 'again', 'by email']];

/** Random numbers that come out the same for the same seed. */
function rng(...seed) {
  let a = 2166136261;
  for (const ch of seed.join('|')) { a ^= ch.charCodeAt(0); a = Math.imul(a, 16777619); }
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
const int = (r, a, b) => a + Math.floor(r() * (b - a + 1));
const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '.').replace(/^\.|\.$/g, '');
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The email for a name in the row. */
function email(row, r) {
  const [a, b] = [plain(row.first), plain(row.last)];
  return `${[a, b].filter(Boolean).join('.') || `person${int(r, 10, 99)}`}@example.com`;
}

/** The columns to choose from. make(row, r): row has { i, first, last, place }, r() gives random numbers. */
export const SAMPLE_COLUMNS = [
  { key: 'first', label: 'First name', make: (row) => row.first },
  { key: 'last', label: 'Last name', make: (row) => row.last },
  { key: 'name', label: 'Full name', make: (row) => [row.first, row.last].filter(Boolean).join(' ') },
  { key: 'email', label: 'Email', w: 230, make: email },
  { key: 'phone', label: 'Phone', make: (_row, r) => `(${pick(r, ['212', '303', '415', '512', '617', '702'])}) 555-01${String(int(r, 0, 99)).padStart(2, '0')}` },
  { key: 'company', label: 'Company', w: 170, make: (_row, r) => `${pick(r, COMPANY[0])} ${pick(r, COMPANY[1])}` },
  { key: 'job', label: 'Job title', w: 160, make: (_row, r) => pick(r, JOB) },
  { key: 'city', label: 'City', make: (row) => row.place[0] },
  { key: 'country', label: 'Country', make: (row) => row.place[1] },
  { key: 'street', label: 'Street address', w: 170, make: (_row, r) => `${int(r, 1, 240)} ${pick(r, STREET[0])} ${pick(r, STREET[1])}` },
  { key: 'date', label: 'Date', w: 116, make: (_row, r) => { const d = new Date(); d.setDate(d.getDate() - int(r, 0, 364)); return iso(d); } },
  { key: 'number', label: 'Number', kind: 'number', w: 96, make: (_row, r) => String(int(r, 1, 1000)) },
  { key: 'price', label: 'Price', kind: 'number', w: 96, make: (_row, r) => `$${(int(r, 2, 249) + pick(r, [0, 0.5, 0.95, 0.99])).toFixed(2)}` },
  { key: 'percent', label: 'Percent', kind: 'number', w: 96, make: (_row, r) => `${int(r, 0, 100)}%` },
  { key: 'yesno', label: 'Yes or no', kind: 'check', w: 96, make: (_row, r) => r() < 0.5 },
  { key: 'id', label: 'ID', kind: 'number', w: 72, make: (row) => String(row.i + 1) },
  { key: 'status', label: 'Status', w: 120, make: (_row, r) => pick(r, STATUS) },
  { key: 'sentence', label: 'Short sentence', w: 280, make: (_row, r) => `${SENTENCE.map((l) => pick(r, l)).join(' ')}.` },
];

/**
 * Rows of values for the given column keys: strings, or booleans for yes or no.
 * `known(i)` may give { first, last } for a row that already has a name.
 */
export function sampleRows(keys, count, seed, known = null) {
  const cols = keys.map((k) => SAMPLE_COLUMNS.find((c) => c.key === k)).filter(Boolean);
  const used = new Set();
  return Array.from({ length: count }, (_, i) => {
    const r = rng(seed, 'row', i);
    let first;
    let last;
    // New people, until the names run out.
    for (let n = 0; n < 40; n++) { first = pick(r, FIRST); last = pick(r, LAST); if (!used.has(first + last)) break; }
    used.add(first + last);
    const row = { i, first, last, place: pick(r, PLACE), ...((known && known(i)) || {}) };
    return cols.map((c) => c.make(row, rng(seed, c.key, i)));
  });
}

const LOREM = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud '
  + 'exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint '
  + 'occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum').split(' ');

/** Paragraphs of placeholder text. */
export function sampleParagraphs(count, seed) {
  return Array.from({ length: count }, (_, p) => {
    const r = rng(seed, 'text', p);
    return Array.from({ length: int(r, 3, 6) }, (_x, s) => {
      const words = Array.from({ length: int(r, 6, 14) }, () => pick(r, LOREM));
      if (p === 0 && s === 0) words.splice(0, 5, 'lorem', 'ipsum', 'dolor', 'sit', 'amet');
      if (words.length > 9) words[int(r, 3, 6)] += ',';
      const t = words.join(' ');
      return `${t[0].toUpperCase()}${t.slice(1)}.`;
    }).join(' ');
  });
}
