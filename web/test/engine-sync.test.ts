import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import { bindEngineToStore } from '../src/state/engineSync.ts';
import { createPatchStore } from '../src/state/patchStore.ts';
import { paramValue } from '../src/state/params.ts';
import { loadInit } from '../src/factory/factory.ts';
import { noPattern } from '../src/engine/protocol.ts';
import type { EngineHost, EngineSnapshot, EngineStatus } from '../src/engine/engineHost.ts';
import { encodePatchJson } from '@otomancer/schema';

/** An EngineHost that records what the app sent and whose status a test drives. A restart goes failed -> loading. */
class FakeHost implements EngineHost {
  readonly output = { waveformLength: 0, sampleRate: 0, waveform: () => false, channelWaveform: () => false, spectrum: () => false };
  snapshot: EngineSnapshot = { status: 'idle', activeVoices: 0, peak: 0, effective: [], pattern: noPattern };
  readonly loads: ArrayBuffer[] = [];
  restarts = 0;
  readonly #listeners = new Set<(s: EngineSnapshot) => void>();
  subscribe(l: (s: EngineSnapshot) => void) {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  set(status: EngineStatus) {
    this.snapshot = { ...this.snapshot, status };
    for (const l of this.#listeners) l(this.snapshot);
  }
  onOutsideChange() {
    return () => {};
  }
  async start() {}
  async resume() {}
  async restart() {
    this.restarts++;
    this.set('loading');
  }
  loadPatch(_slot: 0 | 1, patch: ArrayBuffer) {
    this.loads.push(patch);
  }
  setParam() {}
  setMacro() {}
  noteOn() {}
  noteOff() {}
  allNotesOff() {}
  transport(_play: boolean) {}
  setLatch(_on: boolean) {}
  setTempoOverride(_bpm: number) {}
  pitchBend(_value: number) {}
  modWheel(_value: number) {}
  morphEngage() {}
  morphPosition(_value: number) {}
  morphLeave() {}
  capture(): Promise<never> {
    return Promise.reject(new Error('not used'));
  }
}

test('the engine gets the current Patch when it becomes ready, edits made while it loaded included', () => {
  const host = new FakeHost();
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  bindEngineToStore(host, store);
  host.set('loading');
  store.setParam('filter.cutoff', 800);
  assert.equal(host.loads.length, 0);
  host.set('ready');
  assert.equal(host.loads.length, 1);
  assert.deepEqual(new Uint8Array(host.loads[0]!), new Uint8Array(encodePatchJson(definition, store.state.patch)));
});

test('stopped -> restart -> ready reloads the current Patch from app state, once per ready', () => {
  const host = new FakeHost();
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  bindEngineToStore(host, store);
  host.set('ready');
  store.setParam('filter.cutoff', 800);
  store.endGesture();
  host.set('failed'); // the core trapped; nothing is lost because the app owns the Patch
  assert.equal(paramValue(store.state.patch, 'filter.cutoff'), 800);
  store.setParam('filter.cutoff', 900); // an edit while stopped still lands in app state
  assert.equal(host.loads.length, 1, 'no silent reload and no auto restart');
  assert.equal(host.restarts, 0);

  void host.restart();
  assert.equal(host.loads.length, 1, 'nothing is sent before the new core is ready');
  host.set('ready');
  assert.equal(host.loads.length, 2);
  assert.deepEqual(new Uint8Array(host.loads[1]!), new Uint8Array(encodePatchJson(definition, store.state.patch)));
  host.set('ready');
  assert.equal(host.loads.length, 2, 'a repeated ready is not a new engine');
});

test('an engine that is already ready when the app binds gets the Patch at once; unbinding stops it', () => {
  const host = new FakeHost();
  host.set('ready');
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  const unbind = bindEngineToStore(host, store);
  assert.equal(host.loads.length, 1);
  unbind();
  host.set('failed');
  host.set('ready');
  assert.equal(host.loads.length, 1);
});

test('a new engine gets the tempo lock and Latch back, which a restart would otherwise drop', () => {
  const host = new FakeHost();
  const calls: unknown[][] = [];
  host.setTempoOverride = (bpm: number) => void calls.push(['tempo', bpm]);
  host.setLatch = (on: boolean) => void calls.push(['latch', on]);
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  store.setTempoLock(true);
  store.setLatch(true);
  calls.length = 0;
  bindEngineToStore(host, store);
  host.set('ready');
  assert.deepEqual(calls, [['tempo', 120], ['latch', true]]);
  host.set('failed');
  host.set('loading');
  host.set('ready');
  assert.equal(calls.length, 4);
});
