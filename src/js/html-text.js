// Reading tags out of HTML in one pass. The usual /<[^>]*>/g looks for a '>'
// again from every '<', so a note full of '<' could freeze the app for minutes.
// This gives the same results. No imports: the main process loads it through
// model.js. (main/lib/tags.js is its copy there.)

/** Replaces every tag, from a '<' to the next '>', by fn(tag). */
export function replaceTags(s, fn) {
  let out = '';
  for (let at = 0; ;) {
    const a = s.indexOf('<', at);
    const b = a < 0 ? -1 : s.indexOf('>', a + 1);
    if (b < 0) return out + s.slice(at);
    out += s.slice(at, a) + fn(s.slice(a, b + 1));
    at = b + 1;
  }
}
