// Changes made outside the app reach the state through EngineHost (docs/adr/0005, docs/architecture.md, State ownership).
// In the Plugin a host preset load, automation or a MIDI CC changes the instance with no UI; while the UI is open it
// shows them. They follow the existing rules: Macro and Morph positions are performance controls (no undo step), a
// Patch load is one undo step. The Plugin host already has the change, so none is sent back. The web host reports none.
import type { Definition } from '@otomancer/schema';
import type { EngineHost } from '../engine/engineHost.ts';
import { validatePatch } from '../validation/validate.ts';
import { sourceOfPatch } from './morph.ts';
import type { Morph } from './morph.ts';
import type { PatchStore } from './patchStore.ts';

/** Applies each outside change to the store and Morph. Returns the unbind function. */
export function bindOutsideChanges(
  host: Pick<EngineHost, 'onOutsideChange'>,
  parts: { readonly store: Pick<PatchStore, 'loadPatch' | 'setMacroPosition' | 'state'>; readonly morph: Pick<Morph, 'setPosition' | 'restore' | 'state'>; readonly definition: Definition },
): () => void {
  const { store, morph, definition } = parts;
  return host.onOutsideChange((change) => {
    switch (change.kind) {
      case 'patch': {
        const checked = validatePatch(definition, change.patch, 'import');
        if (!checked.ok) return;
        // A state that says what its Morph is replaces the Morph in progress: unlocked for the Patch to load, locked again after it.
        if (change.morph && morph.state.engaged) morph.restore(null);
        store.loadPatch(checked.patch, { outside: true });
        if (change.morph?.b) {
          morph.restore({ a: sourceOfPatch(store.state.patch), b: sourceOfPatch(change.morph.b), position: change.morph.position });
        }
        return;
      }
      case 'macro':
        store.setMacroPosition(change.index, change.value, { outside: true });
        return;
      case 'morphPosition':
        morph.setPosition(change.value, { outside: true });
        return;
    }
  });
}
