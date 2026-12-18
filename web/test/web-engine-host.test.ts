import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebEngineHost } from '../src/engine/webEngineHost.ts';
import type { AudioPlatform } from '../src/engine/webEngineHost.ts';
import { FakePort } from './support/fakePort.ts';

class FakeContext {
  state: 'suspended' | 'running' = 'suspended';
  resumeCalls = 0;
  closed = false;
  readonly destination = {};
  async close() {
    this.closed = true;
  }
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
  disconnected = false;
  connect() {}
  disconnect() {
    this.disconnected = true;
  }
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

test('a processorerror marks the engine failed with a restart hint', async () => {
  const { host, node } = setup();
  await host.start();
  node.port.deliver({ type: 'ready' });
  node.onprocessorerror!();
  assert.equal(host.snapshot.status, 'failed');
  assert.match(host.snapshot.error ?? '', /restart/);
});

test('a context the browser suspended again is resumed by the next gesture', async () => {
  const { host, context } = setup();
  await host.start();
  await host.resume();
  context.state = 'suspended';
  await host.resume();
  assert.equal(context.state, 'running');
  assert.equal(context.resumeCalls, 2);
});

test('restart builds a new node and context, releases held notes and reaches ready again', async () => {
  const nodes: FakeNode[] = [];
  const contexts: FakeContext[] = [];
  const platform: AudioPlatform = {
    loadModule: async () => ({}) as WebAssembly.Module,
    createContext: () => {
      const c = new FakeContext();
      contexts.push(c);
      return c as never;
    },
    createNode: () => {
      const n = new FakeNode();
      nodes.push(n);
      return n as never;
    },
  };
  const host = new WebEngineHost({ wasmUrl: 'core.wasm', workletUrl: 'processor.js' }, platform);
  await host.start();
  nodes[0]!.port.deliver({ type: 'ready' });
  host.noteOn(60, 100);
  nodes[0]!.port.deliver({ type: 'stopped', message: 'engine stopped: trap' });
  assert.equal(host.snapshot.status, 'failed');

  await host.restart();
  assert.equal(nodes.length, 2);
  assert.equal(contexts[0]!.closed, true);
  assert.equal(nodes[0]!.disconnected, true);
  assert.equal(contexts[1]!.state, 'running'); // a restart comes from a click, so it is a gesture
  assert.equal(host.snapshot.status, 'loading');
  assert.equal(host.snapshot.error, undefined);
  assert.deepEqual(nodes[0]!.port.sentOfType('allNotesOff').length, 1);

  nodes[1]!.port.deliver({ type: 'ready' });
  assert.equal(host.snapshot.status, 'ready');
  host.noteOn(62, 90); // reaches the new node only
  assert.equal(nodes[1]!.port.sentOfType('noteOn').length, 1);
  assert.equal(nodes[0]!.port.sentOfType('noteOn').length, 1);
});

test('a start that failed can be restarted', async () => {
  let attempts = 0;
  const context = new FakeContext();
  const node = new FakeNode();
  const host = new WebEngineHost({ wasmUrl: 'x', workletUrl: 'y' }, {
    loadModule: async () => {
      if (attempts++ === 0) throw new Error('404');
      return {} as WebAssembly.Module;
    },
    createContext: () => context as never,
    createNode: () => node as never,
  });
  await host.start();
  assert.equal(host.snapshot.status, 'failed');
  await host.restart();
  assert.equal(host.snapshot.status, 'loading');
  node.port.deliver({ type: 'ready' });
  assert.equal(host.snapshot.status, 'ready');
});

test('restart while the engine is still loading does not build a second node', async () => {
  let nodes = 0;
  const context = new FakeContext();
  const host = new WebEngineHost({ wasmUrl: 'x', workletUrl: 'y' }, {
    loadModule: async () => ({}) as WebAssembly.Module,
    createContext: () => context as never,
    createNode: () => (nodes++, new FakeNode() as never),
  });
  const started = host.start();
  await host.restart();
  await started;
  assert.equal(nodes, 1);
});
