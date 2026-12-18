// Keeps the engine loaded with the app's current Patch (docs/architecture.md, Engine startup and Engine failure).
// The app owns the state, so every new engine (the first start, or a restart after a failure) is brought up from it.
import { definition } from '@llm-synth/schema';
import type { EngineHost } from '../engine/engineHost.ts';
import { patchToBlob } from '../validation/validate.ts';
import type { PatchStore } from './patchStore.ts';

/**
 * Sends the store's current Patch to the host each time the engine becomes ready: that is, on every transition into
 * `ready` (a restart passes through `loading`), and at once if it already is. Returns the unbind function.
 */
export function bindEngineToStore(host: Pick<EngineHost, 'snapshot' | 'subscribe' | 'loadPatch'>, store: Pick<PatchStore, 'state'>): () => void {
  let loaded = false;
  const sync = (status: string) => {
    if (status !== 'ready') {
      loaded = false;
      return;
    }
    if (loaded) return;
    loaded = true;
    host.loadPatch(0, patchToBlob(definition, store.state.patch));
  };
  const unsubscribe = host.subscribe((s) => sync(s.status));
  sync(host.snapshot.status);
  return unsubscribe;
}
