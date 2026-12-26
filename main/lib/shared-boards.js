'use strict';

// Whose board is it? The main process's side of src/js/shared-boards.js: the
// answer is in the library, never in the board file, because others can write
// that one.

const path = require('path');

/** Every board in the library: id -> true when it is someone else's. */
function foreignIn(lib) {
  const out = new Map();
  for (const m of lib && Array.isArray(lib.boards) ? lib.boards : []) {
    if (m && typeof m.id === 'string') out.set(m.id, !!m.shared && m.shared.role !== 'owner');
  }
  return out;
}

/** The same, read from library.json. Null when it can't be read. */
async function readForeign(ctx) {
  const lib = await ctx.readJson(path.join(ctx.paths.LIB, 'library.json'));
  return lib && Array.isArray(lib.boards) ? foreignIn(lib) : null;
}

module.exports = { foreignIn, readForeign };
