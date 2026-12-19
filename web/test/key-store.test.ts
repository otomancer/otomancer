import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEYS_KEY, createKeyStore } from '../src/keys/keyStore.ts';
import type { KeyStorage } from '../src/keys/keyStore.ts';

function memory(initial: Record<string, string> = {}): KeyStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v), removeItem: (k) => void delete data[k] };
}

test('a key is remembered in localStorage by default, in its own versioned object', () => {
  const local = memory();
  const session = memory();
  const store = createKeyStore({ local, session });
  store.set('openai', 'sk-abcdefgh1234');
  assert.deepEqual(JSON.parse(local.data[KEYS_KEY]!), { version: 1, keys: { openai: 'sk-abcdefgh1234' } });
  assert.deepEqual(session.data, {});
  assert.equal(store.get('openai'), 'sk-abcdefgh1234');
});

test('without "Remember on this device" the key goes to sessionStorage only', () => {
  const local = memory();
  const session = memory();
  const store = createKeyStore({ local, session });
  store.set('anthropic', 'sk-ant-zzzz9999', { remember: false });
  assert.deepEqual(local.data, {});
  assert.equal(JSON.parse(session.data[KEYS_KEY]!).keys.anthropic, 'sk-ant-zzzz9999');
  assert.deepEqual(store.state.entries.anthropic, { last4: '9999', remember: false });
});

test('switching Remember moves the key and leaves no copy behind', () => {
  const local = memory();
  const session = memory();
  const store = createKeyStore({ local, session });
  store.set('gemini', 'AIza-1111', { remember: true });
  store.set('gemini', 'AIza-1111', { remember: false });
  assert.equal(local.data[KEYS_KEY] === undefined || !('gemini' in JSON.parse(local.data[KEYS_KEY]).keys), true);
  assert.equal(JSON.parse(session.data[KEYS_KEY]!).keys.gemini, 'AIza-1111');
});

test('the public state never carries a key value: only the last 4 characters', () => {
  const store = createKeyStore({ local: memory(), session: memory() });
  store.set('openai', 'sk-supersecret-5678');
  assert.equal(JSON.stringify(store.state).includes('supersecret'), false);
  assert.equal(store.state.entries.openai?.last4, '5678');
  const short = createKeyStore({ local: memory(), session: memory() });
  short.set('openai', 'abc');
  assert.equal(short.state.entries.openai?.last4, '');
});

test('keys are read back at start, from both storages', () => {
  const local = memory({ [KEYS_KEY]: JSON.stringify({ version: 1, keys: { openai: 'sk-local-0001' } }) });
  const session = memory({ [KEYS_KEY]: JSON.stringify({ version: 1, keys: { gemini: 'g-session-0002' } }) });
  const store = createKeyStore({ local, session });
  assert.equal(store.get('openai'), 'sk-local-0001');
  assert.equal(store.get('gemini'), 'g-session-0002');
  assert.equal(store.state.entries.gemini?.remember, false);
});

test('Forget removes one provider; Forget all removes every key from both storages', () => {
  const local = memory();
  const session = memory();
  const store = createKeyStore({ local, session });
  store.set('openai', 'sk-aaaa1111');
  store.set('anthropic', 'sk-bbbb2222', { remember: false });
  store.set('gemini', 'cccc3333');
  store.forget('openai');
  assert.equal(store.get('openai'), null);
  assert.equal(store.get('gemini'), 'cccc3333');
  store.forgetAll();
  assert.deepEqual(Object.keys(store.state.entries), []);
  assert.equal(local.data[KEYS_KEY] ?? '', '');
  assert.equal(session.data[KEYS_KEY] ?? '', '');
});

test('another tab changing the keys is picked up through the storage event', () => {
  const local = memory();
  const store = createKeyStore({ local, session: memory() });
  const seen: number[] = [];
  store.subscribe((s) => seen.push(Object.keys(s.entries).length));
  local.data[KEYS_KEY] = JSON.stringify({ version: 1, keys: { openai: 'sk-other-4444' } });
  store.handleStorageEvent({ key: KEYS_KEY, storageArea: local });
  assert.equal(store.state.entries.openai?.last4, '4444');
  local.data[KEYS_KEY] = JSON.stringify({ version: 1, keys: {} });
  store.handleStorageEvent({ key: KEYS_KEY, storageArea: local });
  assert.equal(store.state.entries.openai, undefined);
  assert.deepEqual(seen, [1, 0]);
});

test('an unrelated storage event is ignored, and a cleared storage (key null) forgets the keys', () => {
  const local = memory();
  const store = createKeyStore({ local, session: memory() });
  store.set('openai', 'sk-aaaa1111');
  store.handleStorageEvent({ key: 'other', storageArea: local });
  assert.equal(store.get('openai'), 'sk-aaaa1111');
  delete local.data[KEYS_KEY];
  store.handleStorageEvent({ key: null, storageArea: local });
  assert.equal(store.get('openai'), null);
});

test('corrupt, newer or blocked storage never throws; the key still works for this session', () => {
  const broken: KeyStorage = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
    removeItem() {
      throw new Error('denied');
    },
  };
  const store = createKeyStore({ local: broken, session: memory({ [KEYS_KEY]: '{nope' }) });
  assert.doesNotThrow(() => store.set('openai', 'sk-aaaa1111'));
  assert.equal(store.get('openai'), 'sk-aaaa1111');
  const newer = JSON.stringify({ version: 2, keys: { openai: 'x' } });
  const local = memory({ [KEYS_KEY]: newer });
  const s2 = createKeyStore({ local, session: null });
  assert.equal(s2.get('openai'), null);
  s2.set('openai', 'sk-bbbb2222');
  assert.equal(local.data[KEYS_KEY], newer);
  assert.equal(s2.get('openai'), 'sk-bbbb2222');
});

test('an empty or whitespace-only key is not stored; surrounding whitespace is trimmed', () => {
  const store = createKeyStore({ local: memory(), session: memory() });
  store.set('openai', '   ');
  assert.equal(store.get('openai'), null);
  store.set('openai', '  sk-aaaa1111\n');
  assert.equal(store.get('openai'), 'sk-aaaa1111');
});
