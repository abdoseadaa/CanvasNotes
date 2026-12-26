'use strict';

// Where imported pages came from on this PC, for "Update from the original":
// { media file name: path }. It's kept outside the board, because a path in a
// board could be someone else's way to pull files from this PC into it. No
// Electron code: node tools/test-site.mjs

const path = require('path');

const MAX = 1000; // the oldest are forgotten

/** store: { load() -> object | null, save(object) } */
function createSources(store) {
  let loading = null;
  const load = () => {
    if (!loading) loading = Promise.resolve(store.load()).then((o) => new Map(o && typeof o === 'object' ? Object.entries(o).filter(([, p]) => typeof p === 'string' && path.isAbsolute(p)) : []));
    return loading;
  };
  return {
    get: async (file) => (await load()).get(file) || null,
    async remember(file, from) {
      const all = await load();
      all.delete(file);
      all.set(file, from);
      while (all.size > MAX) all.delete(all.keys().next().value);
      await store.save(Object.fromEntries(all));
    },
  };
}

module.exports = { createSources };
