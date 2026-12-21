// The provider keys in the Plugin (docs/privacy.md, Plugin): the page keeps no key in its own storage. The native side holds the keys
// object (keychain, or a private file), and this is the page's view of it, the stand-in the key store writes through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEYS_KEY, createKeyStore } from '../src/keys/keyStore.ts';
import { memoryKeyStorage, openPluginKeys } from '../src/engine/pluginKeys.ts';
import type { InstanceMessage, PluginBridge, UiMessage } from '../src/engine/pluginBridge.ts';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The instance's side of the keys, as the C++ tests define it (plugin/tests/window_test.cpp): `get`, `put` and `delete`, answered by `id`. */
function instance(stored: string | null, where: 'keychain' | 'file' = 'keychain', failing = false) {
  let listener: ((m: InstanceMessage) => void) | null = null;
  const sent: UiMessage[] = [];
  const bridge: PluginBridge = {
    send(message) {
      sent.push(message);
      if (message.t !== 'keys') return;
      if (message.op === 'put' && !failing) stored = message.value;
      if (message.op === 'delete' && !failing) stored = null;
      const answer: InstanceMessage = { t: 'keysResult', id: message.id, ok: !failing, value: message.op === 'get' ? stored : null, where: failing || (message.op === 'get' && stored === null) ? 'none' : where };
      queueMicrotask(() => listener?.(answer));
    },
    onMessage(l) {
      listener = l;
      return () => (listener = null);
    },
  };
  return { bridge, sent, disk: () => stored };
}

test('the keys the instance holds are there before the page starts, as the key store reads them', async () => {
  const { bridge } = instance(JSON.stringify({ version: 1, keys: { openai: 'sk-held-1234' } }));
  const keys = await openPluginKeys(bridge);
  const store = createKeyStore({ local: keys.storage, session: memoryKeyStorage() });
  assert.equal(store.get('openai'), 'sk-held-1234');
  assert.equal(store.state.entries.openai?.last4, '1234');
  assert.equal(store.state.entries.openai?.remember, true);
});

test('a key entered is handed to the instance, and the page keeps it nowhere else', async () => {
  const { bridge, sent, disk } = instance(null);
  const keys = await openPluginKeys(bridge);
  const store = createKeyStore({ local: keys.storage, session: memoryKeyStorage() });
  store.set('anthropic', 'sk-ant-0007');
  await settle();
  assert.deepEqual(JSON.parse(disk()!), { version: 1, keys: { anthropic: 'sk-ant-0007' } });
  assert.equal(sent.filter((m) => m.t === 'keys' && m.op === 'put').length, 1);
  assert.equal(keys.where(), 'keychain');
  // Forgetting the last key forgets the object.
  store.forgetAll();
  await settle();
  assert.equal(disk(), null);
});

test('a key not to be remembered stays in the page and never reaches the instance', async () => {
  const { bridge, sent, disk } = instance(null);
  const keys = await openPluginKeys(bridge);
  const store = createKeyStore({ local: keys.storage, session: memoryKeyStorage() });
  store.set('openai', 'sk-session-5555', { remember: false });
  await settle();
  assert.equal(store.get('openai'), 'sk-session-5555');
  assert.equal(store.state.entries.openai?.remember, false);
  assert.equal(sent.some((m) => m.t === 'keys' && m.op === 'put' && m.value.includes('5555')), false);
  assert.equal(disk(), null);
  // A key that was remembered and is now not: it leaves the instance.
  store.set('openai', 'sk-first-1111');
  store.set('openai', 'sk-session-5555', { remember: false });
  await settle();
  assert.equal(disk(), null);
});

test('the page says where the keys are, and when they could not be saved', async () => {
  const file = instance(null, 'file');
  const keys = await openPluginKeys(file.bridge);
  assert.equal(keys.where(), null); // nothing saved yet
  createKeyStore({ local: keys.storage, session: memoryKeyStorage() }).set('gemini', 'AIza-key-9999');
  await settle();
  assert.equal(keys.where(), 'file');

  const broken = instance(null, 'file', true);
  const failures: number[] = [];
  const keys2 = await openPluginKeys(broken.bridge);
  keys2.onFailure(() => failures.push(1));
  const store = createKeyStore({ local: keys2.storage, session: memoryKeyStorage() });
  store.set('gemini', 'AIza-key-9999');
  await settle();
  assert.equal(failures.length, 1);
  assert.equal(store.get('gemini'), 'AIza-key-9999'); // it works until the window closes
});

test('an instance that cannot read the keys starts the page with none, and says so', async () => {
  const { bridge } = instance(null, 'keychain', true);
  const keys = await openPluginKeys(bridge);
  assert.equal(keys.storage.getItem(KEYS_KEY), null);
  assert.equal(keys.readFailed, true);
});

test('only the keys object is the instance\'s to hold', async () => {
  const { bridge, sent } = instance(null);
  const keys = await openPluginKeys(bridge);
  keys.storage.setItem('something-else', 'x');
  assert.equal(keys.storage.getItem('something-else'), null);
  assert.equal(sent.filter((m) => m.t === 'keys').length, 1); // only the read
});
