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
  readonly sampleRate = 48000;
  readonly analyser = new FakeAnalyser();
  /** The mono analyser first, then one per channel. */
  readonly channelAnalysers = [new FakeAnalyser(), new FakeAnalyser()];
  #analysersMade = 0;
  createAnalyser() {
    return [this.analyser, ...this.channelAnalysers][this.#analysersMade++]!;
  }
  readonly splitter = {
    connections: [] as [unknown, number][],
    connect(to: unknown, output: number) {
      this.connections.push([to, output]);
    },
  };
  createChannelSplitter() {
    return this.splitter;
  }
  async resume() {
    this.resumeCalls++;
    this.state = 'running';
  }
}

class FakeAnalyser {
  fftSize = 0;
  level = 0.25;
  getFloatTimeDomainData(into: Float32Array) {
    into.fill(this.level);
  }
  getFloatFrequencyData(into: Float32Array) {
    into.fill(-20);
  }
}

class FakeNode {
  readonly port = new FakePort();
  onprocessorerror: (() => void) | null = null;
  disconnected = false;
  readonly connections: unknown[] = [];
  connect(to: unknown) {
    this.connections.push(to);
  }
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

test('the output tap reads an analyser that branches off the worklet output', async () => {
  const { host, context, node } = setup();
  const wave = new Float32Array(host.output.waveformLength);
  assert.equal(host.output.waveform(wave), false); // no engine yet: nothing is written
  await host.start();
  assert.deepEqual(node.connections, [context.destination, context.analyser, context.splitter]);
  assert.deepEqual(context.splitter.connections, [[context.channelAnalysers[0], 0], [context.channelAnalysers[1], 1]]);
  assert.equal(context.analyser.fftSize, host.output.waveformLength);
  assert.equal(host.output.sampleRate, 48000);
  assert.equal(host.output.waveform(wave), true);
  assert.equal(wave[0], 0.25);
  const spectrum = new Float32Array(host.output.waveformLength / 2);
  assert.equal(host.output.spectrum(spectrum), true);
  assert.equal(spectrum[0], -20);
});

test('each channel can be read on its own', async () => {
  const { host, context } = setup();
  context.channelAnalysers[0]!.level = 1;
  context.channelAnalysers[1]!.level = 0;
  const wave = new Float32Array(host.output.waveformLength);
  assert.equal(host.output.channelWaveform(0, wave), false);
  await host.start();
  assert.equal(host.output.channelWaveform(0, wave), true);
  assert.equal(wave[0], 1);
  assert.equal(host.output.channelWaveform(1, wave), true);
  assert.equal(wave[0], 0);
  assert.equal(context.channelAnalysers[0]!.fftSize, host.output.waveformLength);
});

test('after a restart the same tap reads the new engine', async () => {
  const contexts = [new FakeContext(), new FakeContext()];
  contexts[1]!.analyser.level = 0.75;
  const nodes: FakeNode[] = [];
  let made = 0;
  const host = new WebEngineHost(
    { wasmUrl: 'core.wasm', workletUrl: 'processor.js' },
    { loadModule: async () => ({}) as WebAssembly.Module, createContext: () => contexts[made++] as never, createNode: () => (nodes.push(new FakeNode()), nodes.at(-1)) as never },
  );
  const tap = host.output;
  await host.start();
  nodes[0]!.port.deliver({ type: 'ready' });
  await host.restart();
  const wave = new Float32Array(tap.waveformLength);
  assert.equal(tap.waveform(wave), true);
  assert.equal(wave[0], 0.75);
});

test('the web host never reports a change from outside', () => {
  const host = new WebEngineHost({ wasmUrl: 'x', workletUrl: 'y' });
  const unsubscribe = host.onOutsideChange(() => assert.fail('no outside change on the web'));
  unsubscribe();
});
