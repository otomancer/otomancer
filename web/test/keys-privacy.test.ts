// Cross-module (docs/privacy.md, Tests): no API key reaches a Library backup, a single-sound export, a share link or
// a Settings write, and the Library and the keys are cleared independently of each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createLibrary } from '../src/library/library.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import { encodeShare, exportPatch } from '../src/library/transfer.ts';
import { KEYS_KEY, createKeyStore } from '../src/keys/keyStore.ts';
import { SETTINGS_KEY, updateSettings } from '../src/settings/settings.ts';
import { createGenerator } from '../src/state/generation.ts';
import { createPatchStore } from '../src/state/patchStore.ts';
import { createOpenAiAdapter } from '../src/llm/openai.ts';
import { createCompatibleAdapter } from '../src/llm/compatible.ts';
import { newEndpoint } from '../src/providers/endpoints.ts';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { indexedDbStorage } from '../src/library/idb-storage.ts';
import { openDb } from '../src/library/idb.ts';
import { GLASS_RAIN } from './support/glassRain.ts';
import { definition } from '@otomancer/schema';
import type { StreamFetch } from '../src/llm/adapter.ts';

const SECRET = 'sk-SECRET-VALUE-0042';

function shared() {
  const data: Record<string, string> = {};
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] };
}
async function setup() {
  const local = shared();
  const keys = createKeyStore({ local, session: shared() });
  keys.set('openai', SECRET);
  keys.set('anthropic', 'sk-ant-SECOND-7777', { remember: false });
  let n = 0;
  const library = createLibrary({ storage: () => indexedDbStorage(new IDBFactory(), null), local, storageManager: null, now: () => 1000 + n, uuid: () => `id-${++n}` }, loadFactory());
  await library.open();
  return { local, keys, library };
}

test('no key reaches a Library backup, an export, a share link or the settings object', async () => {
  const { local, keys, library } = await setup();
  const patch = { ...structuredClone(loadInit().patch), name: 'Glass' };
  await library.addEntry({ origin: 'variation', patch, provenance: { prompt: 'a glassy pad', model: 'gpt-6.2-sol' } });
  const endpoint = newEndpoint('openrouter', 'or');
  keys.set(endpoint.id, 'sk-or-THIRD-5555');
  updateSettings(local, { provider: endpoint.id, models: { openai: 'gpt-6.2-sol' }, endpoints: [endpoint] });

  const outputs = [await library.backup(), exportPatch(patch, { prompt: 'a glassy pad' }), await encodeShare(patch, { prompt: 'a glassy pad' }), local.data[SETTINGS_KEY]!];
  for (const out of outputs) {
    assert.equal(out.includes(SECRET), false);
    assert.equal(out.includes('SECOND'), false);
    assert.equal(out.includes('THIRD'), false);
  }
  assert.ok(local.data[KEYS_KEY]!.includes(SECRET), 'the keys object itself does hold the key');
  keys.forgetAll();
});

test('clearing the Library never touches keys, and forgetting keys never touches the Library', async () => {
  const { keys, library } = await setup();
  const patch = { ...structuredClone(loadInit().patch), name: 'Glass' };
  await library.addEntry({ origin: 'variation', patch, provenance: { prompt: 'p' } });
  const saved = await library.saveEdit(patch, null);
  await library.clearHistory();
  assert.equal(keys.get('openai'), SECRET);
  assert.equal(keys.get('anthropic'), 'sk-ant-SECOND-7777');
  keys.forgetAll();
  assert.ok(library.state.items.some((i) => i.id === saved.id));
});

test('a Generation run with a key in the adapter leaves the key out of the record, the entry and the backup', async () => {
  const idb = new IDBFactory();
  const local = shared();
  const keys = createKeyStore({ local, session: shared() });
  keys.set('openai', SECRET);
  let n = 0;
  const library = createLibrary({ storage: () => indexedDbStorage(idb, null), local, storageManager: null, now: () => 2000 + n, uuid: () => `id-${++n}` }, loadFactory());
  await library.open();
  const host = { setParam: () => {}, setMacro: () => {}, loadPatch: () => {}, setTempoOverride: () => {}, setLatch: () => {} };
  const store = createPatchStore({ host, definition, initial: loadInit().patch });

  // Two runs: the real OpenAI adapter over a fake network (it holds the key, and sends it in a header), and the mock one.
  const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
  const events = JSON.stringify({ type: 'response.output_text.delta', delta: GLASS_RAIN });
  const done = JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 20 } } });
  const fetchFn: StreamFetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: init.body });
    const bytes = new TextEncoder().encode(`data: ${events}\n\ndata: ${done}\n\n`);
    return { status: 200, headers: { get: () => null }, text: async () => '', body: new ReadableStream({ start: (c) => (c.enqueue(bytes), c.close()) }) };
  };
  const adapters = [createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1', apiKey: keys.get('openai')! }, fetchFn), createMockAdapter([streamScript(GLASS_RAIN)])];
  // And a saved endpoint's adapter, whose own stream is in the Chat Completions format.
  const chat = `data: ${JSON.stringify({ choices: [{ delta: { content: 'not a Patch' }, finish_reason: 'stop' }] })}\n\n`;
  const sent: string[] = [];
  const chatFetch: StreamFetch = async (url, init) => {
    sent.push(url + init.body);
    const bytes = new TextEncoder().encode(chat);
    return { status: 200, headers: { get: () => null }, text: async () => '', body: new ReadableStream({ start: (c) => (c.enqueue(bytes), c.close()) }) };
  };
  const compatible = createCompatibleAdapter({ baseUrl: 'https://openrouter.ai/api/v1', apiKey: SECRET }, 'openrouter', chatFetch);
  const failing = createGenerator({ library, store, resolve: () => ({ adapter: compatible, provider: 'openrouter', model: 'a/b' }), uuid: () => `gen-${++n}`, sleep: async () => {} });
  await failing.generate('glassy rain');
  assert.equal(sent.some((s) => s.includes(SECRET)), false);

  for (const adapter of adapters) {
    const generator = createGenerator({ library, store, resolve: () => ({ adapter, provider: 'openai', model: 'gpt-6.2-sol' }), uuid: () => `gen-${++n}` });
    await generator.generate('glassy rain');
    assert.equal(generator.state.turns.at(-1)!.status, 'done');
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.headers.authorization, `Bearer ${SECRET}`, 'the key does go out, in the header');
  assert.equal(seen[0]!.url.includes(SECRET) || seen[0]!.body.includes(SECRET), false);

  const db = await openDb(idb);
  const records = await db.getAll<unknown>('generations');
  assert.equal(records.length, 3);
  const entries = library.state.items.filter((i) => i.origin === 'variation');
  assert.equal(entries.length, 2);
  for (const out of [JSON.stringify(records), JSON.stringify(entries), await library.backup()]) assert.equal(out.includes(SECRET), false);
  assert.ok((await library.backup()).includes('"contractVersion"'), 'the backup carries the Generation records');
});
