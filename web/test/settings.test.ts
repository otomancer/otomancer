import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_KEY, SETTINGS_VERSION, loadSettings, updateSettings } from '../src/settings/settings.ts';
import type { KeyValueStorage } from '../src/settings/settings.ts';

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}

test('empty storage gives the defaults, and reading writes nothing', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadSettings(storage), { version: SETTINGS_VERSION });
  assert.deepEqual(storage.data, {});
});

test('an update is stored as one versioned JSON object under its own key', () => {
  const storage = memoryStorage();
  updateSettings(storage, { language: 'de' });
  assert.deepEqual(Object.keys(storage.data), [SETTINGS_KEY]);
  assert.deepEqual(JSON.parse(storage.data[SETTINGS_KEY]!), { version: 1, language: 'de' });
  assert.equal(loadSettings(storage).language, 'de');
});

test('an update keeps the keys it does not know', () => {
  const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, tempoLock: true }) });
  updateSettings(storage, { language: 'fr' });
  assert.deepEqual(JSON.parse(storage.data[SETTINGS_KEY]!), { version: 1, tempoLock: true, language: 'fr' });
});

test('values of the wrong type are ignored on read', () => {
  assert.equal(loadSettings(memoryStorage({ [SETTINGS_KEY]: '{"version":1,"language":7}' })).language, undefined);
});

test('corrupt storage reads as the defaults; a broken storage never throws', () => {
  assert.deepEqual(loadSettings(memoryStorage({ [SETTINGS_KEY]: '{nope' })), { version: 1 });
  assert.deepEqual(loadSettings(memoryStorage({ [SETTINGS_KEY]: '[1]' })), { version: 1 });
  const broken: KeyValueStorage = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.deepEqual(loadSettings(broken), { version: 1 });
  assert.doesNotThrow(() => updateSettings(broken, { language: 'it' }));
});

test('settings written by a newer version are neither read nor overwritten', () => {
  const newer = JSON.stringify({ version: 2, language: 'ja', future: { a: 1 } });
  const storage = memoryStorage({ [SETTINGS_KEY]: newer });
  assert.deepEqual(loadSettings(storage), { version: 1 });
  updateSettings(storage, { language: 'it' });
  assert.equal(storage.data[SETTINGS_KEY], newer);
});

test('settings with no version are taken as version 1', () => {
  const storage = memoryStorage({ [SETTINGS_KEY]: '{"language":"es"}' });
  assert.equal(loadSettings(storage).language, 'es');
  updateSettings(storage, {});
  assert.equal(JSON.parse(storage.data[SETTINGS_KEY]!).version, 1);
});

test('the tempo lock is a boolean setting, off by default', () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).tempoLock, undefined);
  updateSettings(storage, { tempoLock: true });
  assert.equal(loadSettings(storage).tempoLock, true);
  assert.equal(loadSettings(memoryStorage({ [SETTINGS_KEY]: '{"version":1,"tempoLock":"yes"}' })).tempoLock, undefined);
});

test('the computer-keyboard settings round-trip, and invalid stored values are dropped', () => {
  const storage = memoryStorage();
  updateSettings(storage, { octave: -2, velocity: 80, keyLabels: false });
  assert.deepEqual(loadSettings(storage), { version: SETTINGS_VERSION, octave: -2, velocity: 80, keyLabels: false });
  const bad = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, octave: 9, velocity: 0, keyLabels: 'yes' }) });
  assert.deepEqual(loadSettings(bad), { version: SETTINGS_VERSION });
  const fractional = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, octave: 1.5, velocity: 100.5 }) });
  assert.deepEqual(loadSettings(fractional), { version: SETTINGS_VERSION });
});

test('MIDI bindings and the preferred device round-trip; stored bindings are sanitized and absent means defaults', () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).midiBindings, undefined);
  updateSettings(storage, { midiBindings: [null, 30, 18, 19, 20], midiDevice: 'dev-1' });
  assert.deepEqual(loadSettings(storage).midiBindings, [null, 30, 18, 19, 20]);
  assert.equal(loadSettings(storage).midiDevice, 'dev-1');
  const bad = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, midiBindings: [1, 5, 5, 'x'], midiDevice: 7 }) });
  assert.deepEqual(loadSettings(bad), { version: SETTINGS_VERSION, midiBindings: [null, 5, null, null, 20] });
});

test('the active provider and the model per provider are stored in settings, never a key', () => {
  const storage = memoryStorage();
  updateSettings(storage, { provider: 'anthropic', models: { anthropic: 'claude-haiku-5-5' } });
  const loaded = loadSettings(storage);
  assert.equal(loaded.provider, 'anthropic');
  assert.deepEqual(loaded.models, { anthropic: 'claude-haiku-5-5' });
});

test('an unknown provider or a malformed model map is ignored on read; any model id is accepted', () => {
  const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, provider: 'nope', models: { openai: 'my-new-model', gemini: 3, x: 'y' } }) });
  const loaded = loadSettings(storage);
  assert.equal(loaded.provider, undefined);
  assert.deepEqual(loaded.models, { openai: 'my-new-model' });
});

test('models remembered as rejecting the schema are stored, de-duplicated, and survive other writes', () => {
  const storage = memoryStorage({});
  assert.deepEqual(loadSettings(storage).unconstrainedModels, undefined);
  updateSettings(storage, { unconstrainedModels: ['openai/gpt-x'] });
  updateSettings(storage, { provider: 'openai' });
  assert.deepEqual(loadSettings(storage).unconstrainedModels, ['openai/gpt-x']);
  const messy = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, unconstrainedModels: ['a/b', 'a/b', 3, ''] }) });
  assert.deepEqual(loadSettings(messy).unconstrainedModels, ['a/b']);
});

test('saved endpoints persist; the active provider and the models may be an endpoint', () => {
  const storage = memoryStorage();
  const local = { id: 'endpoint:1', preset: 'ollama' as const, name: 'Ollama', baseUrl: 'http://localhost:11434/v1' };
  updateSettings(storage, { endpoints: [local], provider: 'endpoint:1', models: { 'endpoint:1': 'qwen3', openai: 'x' } });
  const loaded = loadSettings(storage);
  assert.deepEqual(loaded.endpoints, [local]);
  assert.equal(loaded.provider, 'endpoint:1');
  assert.deepEqual(loaded.models, { openai: 'x', 'endpoint:1': 'qwen3' });
});

test('an endpoint that is gone is not the active provider, and keeps no model', () => {
  const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ version: 1, provider: 'endpoint:9', models: { 'endpoint:9': 'x' }, endpoints: [{ id: 'endpoint:9', preset: 'custom', name: 'n', baseUrl: 'http://10.0.0.2' }] }) });
  assert.deepEqual(loadSettings(storage), { version: SETTINGS_VERSION });
});
