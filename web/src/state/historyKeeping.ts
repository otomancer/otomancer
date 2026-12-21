// The Plugin's undo stack survives closing the window (docs/plugin-window.md, Editor and undo; ADR 0005): each change to it is handed
// to the instance as opaque text, and the next window takes it back with `PatchStore.restoreHistory`.
import type { PatchStore } from './patchStore.ts';

/** Calls `save` with the store's history after every change to its undo stack, never for anything else. Returns the unbind function. */
export function keepHistory(store: Pick<PatchStore, 'state' | 'subscribe' | 'history'>, save: (text: string) => void): () => void {
  let seen = store.state.historyRevision;
  return store.subscribe((state) => {
    if (state.historyRevision === seen) return;
    seen = state.historyRevision;
    save(store.history());
  });
}
