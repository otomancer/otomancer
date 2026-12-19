import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEndpointStore } from '../src/state/endpoints.ts';
import { createKeyStore } from '../src/keys/keyStore.ts';
import { keyIdOf } from '../src/providers/endpoints.ts';
import type { Endpoint } from '../src/providers/endpoints.ts';

function storage() {
  const data: Record<string, string> = {};
  return { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] };
}

/** One tab: its own session storage, the shared local storage and endpoint list. */
function tab(shared: { local: ReturnType<typeof storage>; list: Endpoint[] }, session = storage()) {
  const keys = createKeyStore({ local: shared.local, session });
  const tested: [string, string | null][] = [];
  let n = 0;
  const store = createEndpointStore({
    keys,
    initial: shared.list,
    save: (list) => void (shared.list = [...list]),
    test: async (e, key) => (tested.push([e.baseUrl, key]), { kind: 'ok', models: ['m'] }),
    uuid: () => `${++n}`,
  });
  const keyOf = (id: string) => keys.get(keyIdOf(store.find(id)!));
  return { keys, store, tested, keyOf, session };
}
const custom = (shared: Parameters<typeof tab>[0]) => {
  const a = tab(shared);
  a.store.add('custom', 'https://a.example/v1');
  return a;
};

test('a session-only key stays with its origin when another tab moves the endpoint, also after a reload', async () => {
  const shared = { local: storage(), list: [] as Endpoint[] };
  const a = custom(shared);
  const id = a.store.state.endpoints[0]!.id;
  await a.store.test(id, 'sk-SESSION-1', false);
  assert.equal(a.keyOf(id), 'sk-SESSION-1');

  const b = tab(shared);
  b.store.edit(id, { baseUrl: 'https://other.example/v1' });
  a.store.adopt(shared.list); // tab A's `storage` event
  assert.deepEqual(Object.keys(a.keys.state.entries), [], 'the old key is not kept either');
  assert.equal(a.keyOf(id), null);
  await a.store.test(id, '', false);
  assert.deepEqual(a.tested.at(-1), ['https://other.example/v1', null]);

  const reloaded = tab(shared, a.session);
  assert.equal(reloaded.keyOf(id), null);
});

test('editing the URL to another origin forgets the key and the result; the same origin keeps both keys', async () => {
  const shared = { local: storage(), list: [] as Endpoint[] };
  const a = custom(shared);
  const id = a.store.state.endpoints[0]!.id;
  await a.store.test(id, 'sk-1', true);
  assert.equal(a.store.edit(id, { baseUrl: 'https://a.example/api' }), false);
  assert.equal(a.keyOf(id), 'sk-1');
  assert.equal(a.store.state.results[id], undefined, 'the result was about another address');
  assert.equal(a.store.edit(id, { baseUrl: 'https://b.example/v1' }), true);
  a.store.edit(id, { baseUrl: 'https://a.example/v1' });
  assert.equal(a.keyOf(id), null);
});

test('removing an endpoint forgets its key; an answer for an address since changed is dropped', async () => {
  const shared = { local: storage(), list: [] as Endpoint[] };
  const a = custom(shared);
  const id = a.store.state.endpoints[0]!.id;
  const pending = a.store.test(id, 'sk-1', true);
  a.store.edit(id, { baseUrl: 'https://b.example/v1' });
  assert.equal(await pending, null);
  assert.equal(a.store.state.results[id], undefined);
  await a.store.test(id, 'sk-2', true);
  a.store.remove(id);
  assert.deepEqual(Object.keys(a.keys.state.entries), []);
  assert.deepEqual(shared.list, []);
});
