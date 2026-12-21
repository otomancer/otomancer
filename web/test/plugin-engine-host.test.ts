import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { loadInit } from '../src/factory/factory.ts';
import { patchToBlob } from '../src/validation/validate.ts';
import { PluginEngineHost, fetchInstanceState, morphFromInstance, patchFromInstance } from '../src/engine/pluginEngineHost.ts';
import type { InstanceMessage, PluginBridge, UiMessage } from '../src/engine/pluginBridge.ts';
import type { OutsideChange } from '../src/engine/engineHost.ts';

/** A bridge whose far end is the test: it records what the UI sends and delivers what the instance would say. */
function fakeBridge() {
  const sent: UiMessage[] = [];
  const listeners = new Set<(m: InstanceMessage) => void>();
  const bridge: PluginBridge = {
    send: (m) => void sent.push(m),
    onMessage(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { bridge, sent, say: (m: InstanceMessage) => listeners.forEach((l) => l(m)), listening: () => listeners.size };
}
const init = (): PatchJson => structuredClone(loadInit().patch);

test('start makes the engine ready at once, and tells subscribers', async () => {
  const { bridge } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const seen: string[] = [];
  host.subscribe((s) => seen.push(s.status));
  assert.equal(host.snapshot.status, 'idle');
  await host.start();
  assert.equal(host.snapshot.status, 'ready');
  assert.deepEqual(seen, ['ready']);
});

test('notes, bend, wheel, Pattern and Latch go to the instance as they are', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.noteOn(60, 100);
  host.noteOff(60);
  host.allNotesOff();
  host.pitchBend(-0.5);
  host.modWheel(0.25);
  host.transport(true);
  host.setLatch(true);
  assert.deepEqual(sent, [
    { t: 'noteOn', note: 60, velocity: 100 },
    { t: 'noteOff', note: 60 },
    { t: 'allNotesOff' },
    { t: 'pitchBend', value: -0.5 },
    { t: 'modWheel', value: 0.25 },
    { t: 'transport', play: true },
    { t: 'latch', on: true },
  ]);
});

test('Macro and Morph positions, engaging and leaving Morph', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.setMacro(2, 0.75);
  host.morphEngage();
  host.morphPosition(0.5);
  host.morphLeave();
  assert.deepEqual(sent, [
    { t: 'macro', index: 2, value: 0.75 },
    { t: 'morphEngage' },
    { t: 'morphPosition', value: 0.5 },
    { t: 'morphLeave' },
  ]);
});

test('a Patch goes as its blob, its JSON and its Macro names, so the instance can save it', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const patch = init();
  const blob = patchToBlob(definition, patch);
  const expected = Buffer.from(new Uint8Array(blob.slice(0))).toString('base64');
  host.loadPatch(1, blob, patch);
  assert.deepEqual(sent, [{ t: 'loadPatch', slot: 1, blob: expected, json: JSON.stringify(patch), macroNames: patch.macros.map((m: { name: string }) => m.name) }]);
  assert.equal(blob.byteLength, 0, 'ownership is taken: the buffer is transferred, as with the web host');
});

test('a Patch with no JSON to go with it is sent without one', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.loadPatch(0, patchToBlob(definition, init()));
  const m = sent[0] as Extract<UiMessage, { t: 'loadPatch' }>;
  assert.equal(m.json, undefined);
  assert.equal(m.macroNames, undefined);
});

test('what the instance changes reaches the app as outside changes', () => {
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const seen: OutsideChange[] = [];
  const off = host.onOutsideChange((c) => seen.push(c));
  const patch = init();
  say({ t: 'patch', json: JSON.stringify(patch) });
  say({ t: 'macro', index: 1, value: 0.4 });
  say({ t: 'morphPosition', value: 0.9 });
  assert.deepEqual(seen, [
    { kind: 'patch', patch },
    { kind: 'macro', index: 1, value: 0.4 },
    { kind: 'morphPosition', value: 0.9 },
  ]);
  off();
  say({ t: 'macro', index: 0, value: 1 });
  assert.equal(seen.length, 3, 'no more after unsubscribing');
});

test('a Patch the instance sends that is not JSON is ignored, not thrown at the UI', () => {
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const seen: OutsideChange[] = [];
  host.onOutsideChange((c) => seen.push(c));
  say({ t: 'patch', json: '{not json' });
  assert.deepEqual(seen, []);
});

test('the status the instance reports is the snapshot', async () => {
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  await host.start();
  const seen: number[] = [];
  host.subscribe((s) => seen.push(s.activeVoices));
  say({ t: 'status', activeVoices: 3, peak: 0.5, pattern: { running: true, playing: true, step: 2 } });
  assert.equal(host.snapshot.activeVoices, 3);
  assert.equal(host.snapshot.peak, 0.5);
  assert.deepEqual(host.snapshot.pattern, { running: true, playing: true, step: 2 });
  assert.equal(host.snapshot.status, 'ready');
  assert.deepEqual(seen, [3]);
});

test('there is no audio tap in the window: the instance renders the sound', () => {
  const { bridge } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  assert.equal(host.output.waveform(new Float32Array(host.output.waveformLength)), false);
  assert.equal(host.output.sampleRate, 0);
});

test('Capture asks the instance, which freezes the blend on its audio thread, and resolves with the Patch it made', async () => {
  const { bridge, sent, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const pending = host.capture();
  assert.deepEqual(sent, [{ t: 'capture' }]);
  const bytes = Uint8Array.from([1, 2, 3, 250, 251]);
  say({ t: 'captured', ok: true, patch: btoa(String.fromCharCode(...bytes)), side: 1, dropped: [2, 0, 0, 1] });
  const got = await pending;
  assert.deepEqual([...new Uint8Array(got.patch)], [...bytes]);
  assert.equal(got.side, 1);
  assert.deepEqual(got.dropped, [2, 0, 0, 1]);
});

test('a Capture the instance could not make (Morph not engaged, queue full) rejects', async () => {
  const { bridge, say } = fakeBridge();
  const pending = new PluginEngineHost(bridge).capture();
  say({ t: 'captured', ok: false });
  await assert.rejects(pending, /Capture/);
});

test('a second Capture while one is waiting is refused, and a stray answer is ignored', async () => {
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  say({ t: 'captured', ok: true, patch: '', side: 0, dropped: [0, 0, 0, 0] });
  const first = host.capture();
  await assert.rejects(host.capture(), /Capture/);
  say({ t: 'captured', ok: false });
  await assert.rejects(first);
});

test('a Capture the instance never answers is given up on, and the next one can be asked', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bridge } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const pending = host.capture();
  t.mock.timers.tick(5000);
  await assert.rejects(pending, /Capture/);
  void host.capture().catch(() => {});
});

test('the Morph the instance holds comes back as a restore only when engaged with a valid Patch B', () => {
  const b = { ...init(), name: 'B side' };
  const base = { json: null, macros: [0, 0, 0, 0], morphPosition: 0.4 };
  assert.deepEqual(morphFromInstance({ ...base, morph: { engaged: false, json: JSON.stringify(b) } }), null);
  assert.deepEqual(morphFromInstance({ ...base, morph: { engaged: true, json: null } }), null);
  assert.deepEqual(morphFromInstance({ ...base, morph: { engaged: true, json: '{nope' } }), null);
  const got = morphFromInstance({ ...base, morph: { engaged: true, json: JSON.stringify(b) } });
  assert.equal(got?.b.name, 'B side');
  assert.equal(got?.position, 0.4);
});

test('a Patch B kept as a Library entry is read as the Patch inside it', () => {
  const entry = { id: 'x', patch: { ...init(), name: 'Inside' } };
  const got = morphFromInstance({ morphPosition: 0, morph: { engaged: true, json: JSON.stringify(entry) } });
  assert.equal(got?.b.name, 'Inside');
});

test('a Patch from the Plugin host that comes with a Morph reports it, with the position', () => {
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge, init());
  const seen: OutsideChange[] = [];
  host.onOutsideChange((c) => seen.push(c));
  const b = { ...init(), name: 'B side' };
  say({ t: 'patch', json: null, macros: [0, 0, 0, 0], morph: { engaged: true, json: JSON.stringify(b) }, morphPosition: 0.25 });
  say({ t: 'patch', json: null, macros: [0, 0, 0, 0], morph: { engaged: false, json: null }, morphPosition: 0 });
  say({ t: 'patch', json: null, macros: [0, 0, 0, 0] });
  assert.equal(seen.length, 3);
  const [first, second, third] = seen as Array<Extract<OutsideChange, { kind: 'patch' }>>;
  assert.equal(first!.morph?.b?.name, 'B side');
  assert.equal(first!.morph?.position, 0.25);
  assert.deepEqual(second!.morph, { b: null, position: 0 });
  assert.equal(third!.morph, undefined);
});

test('fetching the instance state asks once and resolves with the answer', async () => {
  const { bridge, sent, say, listening } = fakeBridge();
  const pending = fetchInstanceState(bridge);
  assert.deepEqual(sent, [{ t: 'hello' }]);
  say({ t: 'state', json: null, macros: [0.1, 0.2, 0.3, 0.4], morphPosition: 0.6 });
  assert.deepEqual(await pending, { json: null, macros: [0.1, 0.2, 0.3, 0.4], morphPosition: 0.6, undo: null, interrupted: null, morph: { engaged: false, json: null } });
  assert.equal(listening(), 0, 'it stops listening');
});

test('the Generation a closed window left running is part of the state, and the window tells the instance which one it runs', async () => {
  const { bridge, say, sent } = fakeBridge();
  const pending = fetchInstanceState(bridge);
  say({ t: 'state', json: null, macros: [0, 0, 0, 0], morphPosition: 0, interrupted: '{"id":"g1"}' });
  assert.equal((await pending).interrupted, '{"id":"g1"}');
  new PluginEngineHost(bridge, init()).saveRunning('{"id":"g2"}');
  new PluginEngineHost(bridge, init()).saveRunning(null);
  assert.deepEqual(sent.slice(-2), [{ t: 'running', data: '{"id":"g2"}' }, { t: 'running', data: null }]);
});

test('the Morph the instance holds is part of the state', async () => {
  const { bridge, say } = fakeBridge();
  const pending = fetchInstanceState(bridge);
  say({ t: 'state', json: null, macros: [0, 0, 0, 0], morphPosition: 0.5, morph: { engaged: true, json: '{"b":1}' } });
  assert.deepEqual((await pending).morph, { engaged: true, json: '{"b":1}' });
});

test('the instance state becomes the first Patch, with the Macro positions the Plugin host holds', () => {
  const fallback = init();
  const named = { ...init(), name: 'From the project' };
  const got = patchFromInstance({ json: JSON.stringify(named), macros: [0.1, 0.2, 0.3, 0.4], morphPosition: 0 }, fallback);
  assert.equal(got.name, 'From the project');
  assert.deepEqual(got.macros.map((m: { value: number }) => m.value), [0.1, 0.2, 0.3, 0.4]);
});

test('an instance with no Patch of its own starts from the fallback, but still with its Macro positions', () => {
  const got = patchFromInstance({ json: null, macros: [1, 0, 0.5, 0], morphPosition: 0 }, init());
  assert.equal(got.name, init().name);
  assert.deepEqual(got.macros.map((m: { value: number }) => m.value), [1, 0, 0.5, 0]);
});

test('JSON the instance holds that is damaged also starts from the fallback', () => {
  const got = patchFromInstance({ json: '{nope', macros: [0, 0, 0, 0], morphPosition: 0 }, init());
  assert.equal(got.name, init().name);
});

test('the instance may hold a Patch as a Library entry (a Factory Patch from the host\'s browser): the Patch inside is the one the UI uses', () => {
  const entry = { id: 'factory:init', patch: { ...init(), name: 'In an entry' }, prompt: 'x' };
  const got = patchFromInstance({ json: JSON.stringify(entry), macros: [0, 0, 0, 0], morphPosition: 0 }, init());
  assert.equal(got.name, 'In an entry');
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const seen: OutsideChange[] = [];
  host.onOutsideChange((c) => seen.push(c));
  say({ t: 'patch', json: JSON.stringify(entry) });
  assert.equal(seen.length, 1);
  assert.equal((seen[0] as { patch: PatchJson }).patch.name, 'In an entry');
});

test('the Patch the instance handed over is not sent back when the app loads it into the engine; any other is', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const held = init();
  host.adopt(held);
  // the app starts the engine with the Macro positions the Plugin host holds, which are not the Patch's stored ones
  const started = { ...held, macros: held.macros.map((m: { value: number }) => ({ ...m, value: 0.7 })) };
  host.loadPatch(0, patchToBlob(definition, started), started);
  assert.deepEqual(sent, [], 'the instance has it already, with its own JSON and Provenance');
  host.loadPatch(0, patchToBlob(definition, started), started);
  assert.equal(sent.length, 1, 'only the first load is held back');
});

test('a different Patch as the first load is sent, and a Patch for the other slot is never held back', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.adopt(init());
  const other = { ...init(), name: 'Other' };
  host.loadPatch(1, patchToBlob(definition, init()), init());
  host.loadPatch(0, patchToBlob(definition, other), other);
  assert.equal(sent.length, 2);
});

test('a Patch from the instance takes the Macro positions the Plugin host holds; with no JSON it is the fallback', () => {
  const { bridge, say } = fakeBridge();
  const host = new PluginEngineHost(bridge, init());
  const seen: OutsideChange[] = [];
  host.onOutsideChange((c) => seen.push(c));
  say({ t: 'patch', json: JSON.stringify({ ...init(), name: 'Project' }), macros: [0.1, 0.2, 0.3, 0.4] });
  say({ t: 'patch', json: null, macros: [1, 0, 0, 0] });
  const patches = seen.map((c) => (c as { patch: PatchJson }).patch);
  assert.equal(patches[0]!.name, 'Project');
  assert.deepEqual(patches[0]!.macros.map((m: { value: number }) => m.value), [0.1, 0.2, 0.3, 0.4]);
  assert.equal(patches[1]!.name, init().name);
  assert.equal(patches[1]!.macros[0]!.value, 1);
});

test('releasing the pointer ends the gesture, once, and only after something was moved', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.endGesture();
  assert.deepEqual(sent, []);
  host.setMacro(0, 0.5);
  host.endGesture();
  host.endGesture();
  assert.deepEqual(sent.slice(1), [{ t: 'gestureEnd' }]);
});

test('an engine parameter the editor moves goes to the instance at once, by its number', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.setParam(11, 33.5);
  assert.deepEqual(sent, [{ t: 'param', id: 11, value: 33.5 }]);
});

test('an edit that ends hands the instance the whole Patch, which it saves with the project, even when it is the one it held', () => {
  const { bridge, sent } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  const patch = init();
  host.adopt(patch);
  host.commitEdit(patchToBlob(definition, patch), patch);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.t, 'loadPatch');
  assert.equal(JSON.parse((sent[0] as { json: string }).json).name, patch.name);
});

test('the undo stack goes to the instance as the text it is, and comes back with the state when the window opens', async () => {
  const { bridge, sent, say } = fakeBridge();
  const host = new PluginEngineHost(bridge);
  host.saveUndo('stack text');
  assert.deepEqual(sent, [{ t: 'undo', data: 'stack text' }]);
  const asked = fetchInstanceState(bridge);
  say({ t: 'state', json: null, macros: [0, 0, 0, 0], morphPosition: 0, undo: 'stack text' });
  assert.equal((await asked).undo, 'stack text');
  const fresh = fetchInstanceState(bridge);
  say({ t: 'state', json: null, macros: [0, 0, 0, 0], morphPosition: 0 });
  assert.equal((await fresh).undo, null, 'a new instance has none');
});
