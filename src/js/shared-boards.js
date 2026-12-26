// What sharing means for a board on this PC. The server decides who may do
// what (main/sync/engine.js keeps up with it); this is what it last said, kept
// as `shared` in the board's library entry, which never syncs:
//   { role: 'owner', people: 2 }              yours, and others have it too
//   { role: 'edit' | 'view', owner: 'email' }  someone else's
// Nothing about it is ever read from the board itself: others can write there.

import { api } from './api.js';

export function sharedOf(id) {
  const lib = api.library();
  const m = lib && lib.boards.find((b) => b.id === id);
  return (m && m.shared) || null;
}

/** Someone else's board. */
export const isForeign = (id) => { const s = sharedOf(id); return !!s && s.role !== 'owner'; };

/** This person can only look at it. */
export const isViewOnly = (id) => { const s = sharedOf(id); return !!s && s.role === 'view'; };

/** Others can write on this board. So nothing on it may load, play, send or open by itself. */
export const othersWrite = (id) => { const s = sharedOf(id); return !!s && (s.role !== 'owner' || s.people > 0); };
