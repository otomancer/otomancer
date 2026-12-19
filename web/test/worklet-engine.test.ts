import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, definition, encodePatchBlob, encodePatchJson, initPatch } from '@llm-synth/schema';
import { loadInit } from '../src/factory/factory.ts';
import { uiParams } from '@llm-synth/schema/generated/ui-metadata.ts';
import { Core } from '../src/engine/core.ts';
import { WorkletEngine } from '../src/engine/workletEngine.ts';
import { FakePort } from './support/fakePort.ts';
import { compileCore } from './support/wasm.ts';

const module = compileCore();
const SR = 48000;
const BLOCK = 128;

function newEngine(log: (message: string) => void = () => {}) {
  const port = new FakePort();
  const engine = new WorkletEngine(module, SR, port, log);
  return { port, engine };
}

/** Runs the engine for `blocks` blocks; returns the peak and the number of rising zero crossings (left channel). */
function run(engine: WorkletEngine, blocks: number, prev = { v: 0 }) {
  const left = new Float32Array(BLOCK);
  const right = new Float32Array(BLOCK);
  let peak = 0;
  let crossings = 0;
  for (let b = 0; b < blocks; b++) {
    assert.equal(engine.process([[left, right]]), true);
    for (let i = 0; i < BLOCK; i++) {
      peak = Math.max(peak, Math.abs(left[i]!));
      if (prev.v <= 0 && left[i]! > 0) crossings++;
      prev.v = left[i]!;
      assert.ok(Number.isFinite(left[i]!) && Number.isFinite(right[i]!)); // voices are panned (voice.panSpread), so L and R differ
    }
  }
  return { peak, crossings };
}
const seconds = (s: number) => Math.round((s * SR) / BLOCK);

test('the compiled core needs no imports: the worklet can instantiate it with an empty import object', () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
});

test('instantiating the core posts ready', () => {
  const { port } = newEngine();
  assert.deepEqual(port.sentOfType('ready'), [{ type: 'ready' }]);
});

test('the core start-up time, which includes the wavetable generation, is measured and logged', () => {
  const lines: string[] = [];
  newEngine((message) => lines.push(message));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^core init \(wavetable generation included\): \d+(\.\d+)? ms$/);
  const ms = Number(/: ([\d.]+) ms/.exec(lines[0]!)![1]);
  assert.ok(ms < 5000, `${ms} ms`); // the 500 ms budget is for the worklet in Chromium; Node here is only a smoke bound
});

test('a note-on message sounds in the very next block, and note-off releases to silence', () => {
  const { port, engine } = newEngine();
  assert.equal(run(engine, 4).peak, 0);
  port.deliver({ type: 'noteOn', note: 69, velocity: 100 });
  assert.ok(run(engine, 1).peak > 0, 'applied at the start of the next block');
  const sustained = run(engine, seconds(0.3));
  assert.ok(sustained.peak > 0.1);
  port.deliver({ type: 'noteOff', note: 69 });
  run(engine, seconds(0.8));
  assert.equal(run(engine, 4).peak, 0);
});

test('a loadPatch message with the generated binary layout changes the sound', () => {
  const { port, engine } = newEngine();
  const patch = encodePatchBlob(definition, { 'oscA.octave': 1 });
  port.deliver({ type: 'loadPatch', slot: 0, patch });
  port.deliver({ type: 'noteOn', note: 69, velocity: 100 });
  run(engine, seconds(0.2));
  const { crossings } = run(engine, seconds(1));
  assert.ok(Math.abs(crossings - 880) <= 3, `got ${crossings} crossings for an octave above A4`);
});

const OSC_A_LEVEL = 11; // generated parameter id of oscA.level

test('setParam reaches the core and is clamped there', () => {
  const { port, engine } = newEngine();
  port.deliver({ type: 'setParam', id: OSC_A_LEVEL, value: 20 }); // a quiet oscillator keeps +6 dB under the output limiter
  port.deliver({ type: 'noteOn', note: 60, velocity: 127 });
  run(engine, seconds(0.2));
  const base = run(engine, seconds(0.1)).peak;
  port.deliver({ type: 'setParam', id: 2, value: 1000 }); // voice.level: clamps to +6 dB, 20 dB above the default (-14 dB)
  run(engine, seconds(0.1));
  const loud = run(engine, seconds(0.1)).peak;
  assert.ok(Math.abs(loud / base - 10) < 0.3);
});

test('status reports the peak and the voices at about 30 Hz, only when something changed', () => {
  const { port, engine } = newEngine();
  run(engine, seconds(0.5));
  assert.equal(port.sentOfType('status').length, 1, 'the first status carries the starting values; nothing changed after it');
  port.deliver({ type: 'noteOn', note: 60, velocity: 100 });
  run(engine, seconds(1));
  const statuses = port.sentOfType('status') as { activeVoices: number; peak: number }[];
  assert.ok(statuses.length >= 1 && statuses.length <= 32, `${statuses.length} status messages in 1 s`);
  assert.ok(statuses.some((s) => s.peak > 0.05 && s.activeVoices === 1));
});

test('status carries the effective values, indexed by parameter id, and is sent when one changes', () => {
  const { port, engine } = newEngine();
  run(engine, seconds(0.1));
  const first = port.sentOfType('status').at(-1)!.effective as number[];
  assert.equal(first.length, 83);
  assert.equal(first[2], -14); // voice.level default
  assert.equal(first[0], 0); // voice.mode: enum index

  port.deliver({ type: 'setParam', id: 2, value: 1000 }); // clamped by the core to +6
  run(engine, seconds(0.1));
  const statuses = port.sentOfType('status');
  assert.equal(statuses.length, 2);
  assert.equal((statuses[1]!.effective as number[])[2], 6);

  run(engine, seconds(0.5));
  assert.equal(port.sentOfType('status').length, 2, 'unchanged values are not sent again');

  port.deliver({ type: 'loadPatch', slot: 0, patch: encodePatchBlob(definition, { 'filter.cutoff': 500 }) });
  run(engine, seconds(0.1));
  const loaded = port.sentOfType('status').at(-1)!.effective as number[];
  assert.equal(loaded[2], -14);
  assert.ok(Math.abs(loaded[uiParams.findIndex((p) => p.id === 'filter.cutoff')]! - 500) < 0.01);
});

test('a Patch of the wrong size is reported as an error and the engine keeps running', () => {
  const { port, engine } = newEngine();
  port.deliver({ type: 'loadPatch', slot: 0, patch: new ArrayBuffer(12) });
  port.deliver({ type: 'noteOn', note: 60, velocity: 100 });
  assert.ok(run(engine, seconds(0.1)).peak > 0);
  const errors = port.sentOfType('error');
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]!.message), /Patch/);
});

test('a Patch with a foreign schemaVersion is rejected by the core and reported', () => {
  const { port, engine } = newEngine();
  const patch = encodePatchBlob(definition, { schemaVersion: 99 });
  port.deliver({ type: 'loadPatch', slot: 0, patch });
  run(engine, 1);
  assert.equal(port.sentOfType('error').length, 1);
});

test('unknown messages are ignored', () => {
  const { port, engine } = newEngine();
  port.deliver({ type: 'selfDestruct' });
  port.deliver(42);
  assert.equal(run(engine, 2).peak, 0);
  assert.equal(port.sentOfType('error').length, 0);
});

test('allNotesOff releases every voice', () => {
  const { port, engine } = newEngine();
  for (const note of [60, 64, 67]) port.deliver({ type: 'noteOn', note, velocity: 100 });
  run(engine, seconds(0.1));
  port.deliver({ type: 'allNotesOff' });
  run(engine, seconds(0.8));
  assert.equal(run(engine, 4).peak, 0);
});

class RecordingCore extends Core {
  calls: unknown[][] = [];
  override pitchBend(value: number): void {
    this.calls.push(['bend', value]);
    super.pitchBend(value);
  }
  override modWheel(value: number): void {
    this.calls.push(['mod', value]);
    super.modWheel(value);
  }
}

test('pitch bend and mod wheel messages reach the core', () => {
  const port = new FakePort();
  let core: RecordingCore | undefined;
  const engine = new WorkletEngine(module, SR, port, () => {}, (m, sr) => (core = new RecordingCore(m, sr)));
  port.deliver({ type: 'pitchBend', value: -1 });
  port.deliver({ type: 'modWheel', value: 0.5 });
  run(engine, 1);
  assert.deepEqual(core!.calls, [['bend', -1], ['mod', 0.5]]);
});

class TrappingCore extends Core {
  override process(): void {
    throw new WebAssembly.RuntimeError('unreachable');
  }
}

test('a trap in the core is reported once as stopped, and the engine then renders silence without throwing', () => {
  const port = new FakePort();
  const engine = new WorkletEngine(module, SR, port, () => {}, (m, sr) => new TrappingCore(m, sr));
  const left = new Float32Array(BLOCK).fill(0.5);
  const right = new Float32Array(BLOCK).fill(0.5);
  assert.doesNotThrow(() => engine.process([[left, right]]));
  assert.doesNotThrow(() => engine.process([[left, right]]));
  const stopped = port.sentOfType('stopped');
  assert.equal(stopped.length, 1);
  assert.match(String(stopped[0]!.message), /unreachable/);
  assert.ok(left.every((v) => v === 0) && right.every((v) => v === 0));
});

test('a Macro position message moves the effective value of its targets, smoothly, and leaves other parameters alone', () => {
  const { port, engine } = newEngine();
  const patch = structuredClone(loadInit().patch);
  patch.macros[0].targets = [{ param: 'fx.reverb.mix', amount: 50 }];
  port.deliver({ type: 'loadPatch', slot: 0, patch: encodePatchJson(definition, patch) });
  const num = (id: string) => definition.params.find((p) => p.id === id)!.num;
  const effective = () => (port.sentOfType('status').at(-1)!.effective as number[]);
  run(engine, seconds(0.1));
  assert.equal(effective()[num('fx.reverb.mix')], 0);
  port.deliver({ type: 'macroPosition', index: 0, value: 1 });
  run(engine, seconds(0.1));
  assert.ok(Math.abs(effective()[num('fx.reverb.mix')]! - 50) < 1e-3);
  assert.equal(effective()[num('filter.cutoff')], 12000);
});

/** An arp on the stored chord C3-E3-G3 at 120 BPM, 1/16, as a Patch blob. */
function arpPatch() {
  const patch = loadInit().patch;
  patch.pattern = { ...patch.pattern, mode: 'arp', root: 48, chord: [0, 4, 7], division: '1/16', steps: Array.from({ length: 16 }, () => ({ offset: 0, velocity: 100, gate: 50, probability: 100 })) };
  return encodePatchJson(definition, patch);
}

test('loading a Pattern Patch does not start it; Play does, and the status reports the transport and the step', () => {
  const { port, engine } = newEngine();
  port.deliver({ type: 'loadPatch', slot: 0, patch: arpPatch() });
  assert.equal(run(engine, seconds(0.5)).peak, 0, 'nothing plays on load');
  assert.deepEqual(port.sentOfType('status').at(-1)!.pattern, { running: false, playing: false, step: -1 });

  port.deliver({ type: 'transport', play: true });
  assert.ok(run(engine, seconds(0.5)).peak > 0.01);
  const playing = port.sentOfType('status').at(-1)!.pattern as { running: boolean; playing: boolean; step: number };
  assert.equal(playing.running, true);
  assert.equal(playing.playing, true);

  port.deliver({ type: 'transport', play: false });
  run(engine, seconds(2)); // the release tails out
  assert.deepEqual(port.sentOfType('status').at(-1)!.pattern, { running: false, playing: false, step: -1 });
  assert.equal(run(engine, seconds(0.2)).peak, 0, 'Stop ends the notes');
});

test('the tempo override changes the speed of the Pattern; 0 clears it', () => {
  const stepAfterOneSecond = (override: number) => {
    const { port, engine } = newEngine();
    port.deliver({ type: 'loadPatch', slot: 0, patch: arpPatch() });
    if (override) port.deliver({ type: 'tempoOverride', bpm: override });
    port.deliver({ type: 'transport', play: true });
    run(engine, seconds(0.9)); // 16 steps; a 1/16 step is 125 ms at 120 BPM
    return (port.sentOfType('status').at(-1)!.pattern as { step: number }).step;
  };
  const normal = stepAfterOneSecond(0);
  assert.ok(normal >= 5 && normal <= 8, `step ${normal} at 120 BPM`);
  const fast = stepAfterOneSecond(240);
  assert.ok(fast >= 12 && fast <= 15, `step ${fast} at 240 BPM`);
  assert.equal(stepAfterOneSecond(0), normal);
});

test('Latch holds a released key in the core', () => {
  const { port, engine } = newEngine();
  port.deliver({ type: 'latch', on: true });
  port.deliver({ type: 'noteOn', note: 60, velocity: 100 });
  port.deliver({ type: 'noteOff', note: 60 });
  assert.ok(run(engine, seconds(1)).peak > 0.01, 'still sounding');
  port.deliver({ type: 'latch', on: false });
  run(engine, seconds(2));
  assert.equal(run(engine, seconds(0.1)).peak, 0);
});

test('Morph through the worklet: the blend is heard, and capture answers with the frozen Patch', () => {
  const { port, engine } = newEngine();
  const a = structuredClone(initPatch(definition));
  const b = structuredClone(initPatch(definition));
  a.engine.oscA.level = 0;
  b.engine.oscA.level = 100;
  b.engine.oscA.table = 'bell';
  port.deliver({ type: 'loadPatch', slot: 0, patch: encodePatchJson(definition, a) });
  port.deliver({ type: 'loadPatch', slot: 1, patch: encodePatchJson(definition, b) });
  port.deliver({ type: 'morphEngage' });
  port.deliver({ type: 'noteOn', note: 60, velocity: 100 });
  const quiet = run(engine, seconds(0.3)).peak;
  port.deliver({ type: 'morphPosition', value: 1 });
  const loud = run(engine, seconds(0.3)).peak;
  assert.ok(loud > quiet + 0.05, `${quiet} then ${loud}`);

  port.deliver({ type: 'morphPosition', value: 0.5 });
  run(engine, seconds(0.1));
  port.deliver({ type: 'capture' });
  run(engine, 1);
  const reply = port.sentOfType('captured').at(-1)!;
  assert.equal(reply.side, 1, 'B is kept on the way back down to just below 0.5');
  assert.deepEqual(reply.dropped, [0, 0, 0, 0]);
  const view = new DataView(reply.patch as ArrayBuffer);
  const level = computeLayout(definition).fields.find((f) => f.path === 'oscA.level')!.offset;
  assert.ok(Math.abs(view.getFloat32(level, true) - 50) < 1e-3);

  port.deliver({ type: 'morphLeave' });
  run(engine, seconds(0.3));
  port.deliver({ type: 'capture' });
  run(engine, 1);
  assert.equal(port.sentOfType('captured').length, 1, 'a Capture while Morph is off gets no reply from the core');
});
