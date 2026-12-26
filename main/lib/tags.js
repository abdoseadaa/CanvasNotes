'use strict';

// Reading tags out of HTML in one pass. The usual /<[^>]*>/g looks for a '>'
// again from every '<', so a page or a note full of '<' could keep the app busy
// for minutes. These give the same results. (The page has its own copy in
// src/js/html-text.js.)

/** Replaces every tag, from a '<' to the next '>', by fn(tag). */
function replaceTags(s, fn) {
  let out = '';
  for (let at = 0; ;) {
    const a = s.indexOf('<', at);
    const b = a < 0 ? -1 : s.indexOf('>', a + 1);
    if (b < 0) return out + s.slice(at);
    out += s.slice(at, a) + fn(s.slice(a, b + 1));
    at = b + 1;
  }
}

/** Every opening tag with this name: ['<meta …>', …]. */
function tagsNamed(s, name) {
  const out = [];
  const re = new RegExp(`<${name}\\b`, 'gi');
  for (let m; (m = re.exec(s));) {
    const b = s.indexOf('>', m.index);
    if (b < 0) break;
    out.push(s.slice(m.index, b + 1));
    re.lastIndex = b + 1;
  }
  return out;
}

module.exports = { replaceTags, tagsNamed };
