import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebEngineHost } from '../src/engine/webEngineHost.ts';
import type { AudioPlatform } from '../src/engine/webEngineHost.ts';
import { FakePort } from './support/fakePort.ts';

class FakeContext {
  state: 'suspended' | 'running' = 'suspended';
  resumeCalls = 0;
  readonly destination = {};
  moduleLoaded: Promise<void> = Promise.resolve();
  readonly audioWorklet = { addModule: () => this.moduleLoaded };
  async resume() {
    this.resumeCalls++;
    this.state = 'running';
  }
}

class FakeNode {
  readonly port = new FakePort();
  onprocessorerror: (() => void) | null = null;
  connect() {}
}

function setup() {
  const context = new FakeContext();
  const node = new FakeNode();
  const platform: AudioPlatform = {
    loadModule: async () => ({}) as WebAssembly.Module,
    createContext: () => context as never,
    createNode: () => node as never,
  };
  const host = new WebEngineHost({ wasmUrl: 'core.wasm', workletUrl: 'processor.js' }, platform);
  return { host, context, node };
}

test('a gesture after start leaves the context running', async () => {
  const { host, context } = setup();
  await host.start();
  assert.equal(context.state, 'suspended');
  await host.resume();
  assert.equal(context.state, 'running');
});

test('a gesture that arrives while the engine is still loading is not lost', async () => {
  const { host, context } = setup();
  let finishLoading!: () => void;
  context.moduleLoaded = new Promise<void>((resolve) => (finishLoading = resolve));
  const started = host.start();
  const resumed = host.resume(); // the context does not exist yet / the worklet is still loading
  assert.equal(context.state, 'suspended');
  finishLoading();
  await started;
  await resumed;
  assert.equal(context.state, 'running');
});

test('a gesture before start() was ever called starts the engine and runs the context', async () => {
  const { host, context } = setup();
  await host.resume();
  assert.equal(context.state, 'running');
});

test('a note played in the first gesture is delivered after the engine is up, in order', async () => {
  const { host, node } = setup();
  const resumed = host.resume();
  host.noteOn(60, 100);
  host.noteOff(60);
  await resumed;
  await host.start();
  assert.deepEqual(node.port.sent.map((s) => s.message), [
    { type: 'noteOn', note: 60, velocity: 100 },
    { type: 'noteOff', note: 60 },
  ]);
});

test('a failed start is reported and later gestures do not throw', async () => {
  const failing = new WebEngineHost({ wasmUrl: 'x', workletUrl: 'y' }, {
    loadModule: async () => {
      throw new Error('404');
    },
    createContext: () => {
      throw new Error('unused');
    },
    createNode: () => {
      throw new Error('unused');
    },
  });
  await failing.start();
  assert.equal(failing.snapshot.status, 'failed');
  await failing.resume();
});
