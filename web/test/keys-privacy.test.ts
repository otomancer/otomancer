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
  const library = createLibrary({ indexedDB: new IDBFactory(), local, storageManager: null, openChannel: null, now: () => 1000 + n, uuid: () => `id-${++n}` }, loadFactory());
  await library.open();
  return { local, keys, library };
}

test('no key reaches a Library backup, an export, a share link or the settings object', async () => {
  const { local, keys, library } = await setup();
  const patch = { ...structuredClone(loadInit().patch), name: 'Glass' };
  await library.addEntry({ origin: 'variation', patch, provenance: { prompt: 'a glassy pad', model: 'gpt-6.2-sol' } });
  updateSettings(local, { provider: 'openai', models: { openai: 'gpt-6.2-sol' } });

  const outputs = [await library.backup(), exportPatch(patch, { prompt: 'a glassy pad' }), await encodeShare(patch, { prompt: 'a glassy pad' }), local.data[SETTINGS_KEY]!];
  for (const out of outputs) {
    assert.equal(out.includes(SECRET), false);
    assert.equal(out.includes('SECOND'), false);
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
