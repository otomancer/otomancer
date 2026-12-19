// The saved OpenAI-compatible endpoints as the app uses them (docs/privacy.md, Providers and endpoints): the list, which
// Settings stores, the results of testing each (not stored), and each one's key in `keys`, filed per origin.

import { keyIdOf, newEndpoint, sameOrigin } from '../providers/endpoints.ts';
import type { Endpoint, PresetId } from '../providers/endpoints.ts';
import type { EndpointStatus } from '../providers/endpointTest.ts';
import type { KeyStore } from '../keys/keyStore.ts';

export interface EndpointState {
  readonly endpoints: readonly Endpoint[];
  /** The last test of each, by endpoint id, with the models it listed. */
  readonly results: Readonly<Record<string, EndpointStatus>>;
}

export interface EndpointStoreDeps {
  readonly keys: Pick<KeyStore, 'get' | 'set' | 'forget'>;
  readonly initial: readonly Endpoint[];
  readonly save: (endpoints: readonly Endpoint[]) => void;
  readonly test: (target: Endpoint, key: string | null) => Promise<Exclude<EndpointStatus, 'testing'>>;
  readonly uuid: () => string;
}

export interface EndpointStore {
  readonly state: EndpointState;
  subscribe(listener: (state: EndpointState) => void): () => void;
  find(id: string): Endpoint | undefined;
  /** `baseUrl` is given for Custom. */
  add(preset: PresetId, baseUrl?: string): void;
  /** `true` when a saved key was forgotten because the server changed. */
  edit(id: string, changes: { name?: string; baseUrl?: string }): boolean;
  remove(id: string): void;
  /** Saves the key, when one is given, and tests. `null`: the endpoint is gone or has moved, so there is no answer. */
  test(id: string, key: string, remember: boolean): Promise<Exclude<EndpointStatus, 'testing'> | null>;
  forgetKey(id: string): void;
  clearResults(): void;
  /** The list another tab saved. */
  adopt(endpoints: readonly Endpoint[]): void;
}

export function createEndpointStore(deps: EndpointStoreDeps): EndpointStore {
  const listeners = new Set<(s: EndpointState) => void>();
  let state: EndpointState = { endpoints: deps.initial, results: {} };
  const find = (id: string) => state.endpoints.find((e) => e.id === id);

  function publish(next: Partial<EndpointState>) {
    state = { ...state, ...next };
    for (const l of listeners) l(state);
  }
  function change(endpoints: readonly Endpoint[]) {
    deps.save(endpoints);
    publish({ endpoints });
  }
  function dropResult(id: string) {
    const { [id]: _dropped, ...results } = state.results;
    publish({ results });
  }
  const setResult = (id: string, result: EndpointStatus) => publish({ results: { ...state.results, [id]: result } });
  const forget = (e: Endpoint) => deps.keys.forget(keyIdOf(e));

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    find,
    add(preset, baseUrl) {
      const added = newEndpoint(preset, deps.uuid());
      change([...state.endpoints, baseUrl === undefined ? added : { ...added, baseUrl }]);
    },
    edit(id, changes) {
      const before = find(id);
      if (!before) return false;
      change(state.endpoints.map((e) => (e.id === id ? { ...e, ...changes } : e)));
      if (changes.baseUrl === undefined) return false;
      dropResult(id);
      if (sameOrigin(before.baseUrl, changes.baseUrl) || deps.keys.get(keyIdOf(before)) === null) return false;
      forget(before);
      return true;
    },
    remove(id) {
      const target = find(id);
      if (!target) return;
      forget(target);
      dropResult(id);
      change(state.endpoints.filter((e) => e.id !== id));
    },
    async test(id, key, remember) {
      const target = find(id);
      if (!target) return null;
      if (key !== '') deps.keys.set(keyIdOf(target), key, { remember });
      setResult(id, 'testing');
      const result = await deps.test(target, deps.keys.get(keyIdOf(target)));
      // Edited or removed meanwhile: the answer is about another server.
      if (find(id)?.baseUrl !== target.baseUrl) return null;
      setResult(id, result);
      return result;
    },
    forgetKey(id) {
      const target = find(id);
      if (!target) return;
      forget(target);
      dropResult(id);
    },
    clearResults: () => publish({ results: {} }),
    adopt(endpoints) {
      // Another tab removed or moved one: a key this tab holds for it goes too. It is filed per origin, so this cannot
      // touch a key saved for the new one.
      for (const old of state.endpoints) {
        const now = endpoints.find((e) => e.id === old.id);
        if ((now === undefined || keyIdOf(now) !== keyIdOf(old)) && deps.keys.get(keyIdOf(old)) !== null) forget(old);
      }
      const moved = state.endpoints.filter((e) => endpoints.find((n) => n.id === e.id)?.baseUrl !== e.baseUrl).map((e) => e.id);
      const results = Object.fromEntries(Object.entries(state.results).filter(([id]) => !moved.includes(id)));
      publish({ endpoints, results });
    },
  };
}
