import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_KEY, loadSettings, updateSettings } from '../src/settings/settings.ts';
import { openPluginSettings } from '../src/engine/pluginSettings.ts';
import type { InstanceMessage, PluginBridge, UiMessage } from '../src/engine/pluginBridge.ts';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The Plugin's settings file as the C++ tests define it (plugin/tests/window_test.cpp): one object, answered by `id`. */
function instance(stored: Record<string, unknown> | null) {
  let listener: ((m: InstanceMessage) => void) | null = null;
  const sent: UiMessage[] = [];
  const reply = (m: InstanceMessage) => queueMicrotask(() => listener?.(m));
  const bridge: PluginBridge = {
    send(message) {
      sent.push(message);
      if (message.t !== 'settings') return;
      if (message.op === 'put') stored = message.value;
      reply({ t: 'settingsResult', id: message.id, ok: true, value: stored });
    },
    onMessage(l) {
      listener = l;
      return () => (listener = null);
    },
  };
  return { bridge, sent, reply, disk: () => stored };
}

test('the settings are read from the instance before the page starts, and read as the web app reads them', async () => {
  const { bridge } = instance({ version: 1, language: 'it', octave: 2, midiBindings: [30, null, 18, 19, 20] });
  const { storage } = await openPluginSettings(bridge);
  const settings = loadSettings(storage);
  assert.equal(settings.language, 'it');
  assert.deepEqual(settings.midiBindings, [30, null, 18, 19, 20]);
});

test('no settings file means no settings, and the defaults', async () => {
  const { bridge } = instance(null);
  const { storage } = await openPluginSettings(bridge);
  assert.equal(storage.getItem(SETTINGS_KEY), null);
  assert.equal(loadSettings(storage).midiBindings, undefined);
});

test('a change is written to the instance as the whole object, keeping what the page does not know', async () => {
  const { bridge, sent, disk } = instance({ version: 1, future: { a: 1 } });
  const { storage } = await openPluginSettings(bridge);
  updateSettings(storage, { midiBindings: [null, null, null, null, 21] });
  assert.deepEqual(disk(), { version: 1, future: { a: 1 }, midiBindings: [null, null, null, null, 21] });
  assert.equal(sent.filter((m) => m.t === 'settings' && m.op === 'put').length, 1);
  assert.deepEqual(loadSettings(storage).midiBindings, [null, null, null, null, 21]); // read back at once
});

test('only settings are written, and never anything that is not an object', async () => {
  const { bridge, sent } = instance(null);
  const { storage } = await openPluginSettings(bridge);
  storage.setItem('some.other.key', 'x');
  storage.setItem(SETTINGS_KEY, '[1,2]');
  storage.setItem(SETTINGS_KEY, 'not json');
  assert.equal(sent.filter((m) => m.t === 'settings' && m.op === 'put').length, 0);
});

test('a change by another instance replaces the settings and tells the page', async () => {
  const { bridge, reply } = instance({ version: 1, language: 'en' });
  const { storage, onChanged } = await openPluginSettings(bridge);
  let told = 0;
  onChanged(() => told++);
  reply({ t: 'settingsChanged', value: { version: 1, language: 'de' } });
  await settle();
  assert.equal(loadSettings(storage).language, 'de');
  assert.equal(told, 1);
  reply({ t: 'settingsChanged', value: null }); // the file is gone: the defaults
  await settle();
  assert.equal(storage.getItem(SETTINGS_KEY), null);
  assert.equal(told, 2);
});

test('learn is armed and cancelled over the bridge, and the CC that arrives is told', async () => {
  const { bridge, sent, reply } = instance(null);
  const { learn } = await openPluginSettings(bridge);
  const heard: unknown[] = [];
  learn.onLearned((target, cc, reserved) => heard.push([target, cc, reserved]));
  learn.arm(2);
  learn.arm(null);
  assert.deepEqual(sent.filter((m) => m.t === 'learn'), [
    { t: 'learn', target: 2 },
    { t: 'learn', target: null },
  ]);
  reply({ t: 'learned', target: 2, cc: 40, reserved: false });
  reply({ t: 'learned', target: 2, cc: 64, reserved: true });
  await settle();
  assert.deepEqual(heard, [[2, 40, false], [2, 64, true]]);
});
