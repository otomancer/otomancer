import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHoldState } from '../src/state/holdState.ts';
import { createMidiInput } from '../src/state/midiInput.ts';
import type { MidiNotice } from '../src/state/midiInput.ts';
import { defaultBindings } from '../src/state/midiBindings.ts';
import type { MidiBindings } from '../src/state/midiBindings.ts';

function setup(initial: MidiBindings = defaultBindings()) {
  const calls: unknown[][] = [];
  const hold = createHoldState({
    noteOn: (n, v) => calls.push(['on', n, v]),
    noteOff: (n) => calls.push(['off', n]),
    allNotesOff: () => calls.push(['allOff']),
  });
  const macros = [0.5, 0.5, 0.5, 0.5];
  const notices: MidiNotice[] = [];
  const saved: MidiBindings[] = [];
  const midi = createMidiInput({
    hold,
    engine: { pitchBend: (v) => calls.push(['bend', v]), modWheel: (v) => calls.push(['mod', v]) },
    macros: {
      get: (i) => macros[i]!,
      set: (i, v) => {
        macros[i] = v;
        calls.push(['macro', i, v]);
      },
    },
    bindings: initial,
    onBindingsChange: (b) => saved.push(b),
    notify: (n) => notices.push(n),
  });
  return { midi, calls, macros, notices, saved, hold };
}

test('notes with velocity, from any channel, play and release through the hold state', () => {
  const { midi, calls } = setup();
  midi.handle('dev', [0x91, 60, 90]);
  midi.handle('dev', [0x81, 60, 0]);
  assert.deepEqual(calls, [['on', 60, 90], ['off', 60]]);
});

test('pitch bend and CC 1 reach the engine; CC 64 is the sustain pedal, down at 64 and above', () => {
  const { midi, calls } = setup();
  midi.handle('d', [0xe0, 0, 64]);
  midi.handle('d', [0xb0, 1, 127]);
  assert.deepEqual(calls, [['bend', 0], ['mod', 1]]);
  calls.length = 0;
  midi.handle('d', [0xb0, 64, 63]); // up: nothing
  midi.handle('d', [0xb0, 64, 64]);
  midi.handle('d', [0x90, 60, 100]);
  midi.handle('d', [0x80, 60, 0]);
  assert.deepEqual(calls, [['on', 60, 100]]);
  midi.handle('d', [0xb0, 64, 0]);
  assert.deepEqual(calls, [['on', 60, 100], ['off', 60]]);
});

test('CC 120 and 123 send allNotesOff only', () => {
  const { midi, calls } = setup();
  midi.handle('d', [0x90, 60, 100]);
  midi.handle('d', [0xb0, 123, 0]);
  midi.handle('d', [0xb0, 120, 0]);
  assert.deepEqual(calls, [['on', 60, 100], ['allOff'], ['allOff']]);
});

test('unbound CCs and other messages are ignored', () => {
  const { midi, calls } = setup();
  midi.handle('d', [0xb0, 7, 100]);
  midi.handle('d', [0xd0, 50]);
  midi.handle('d', [0xf8]);
  assert.deepEqual(calls, []);
});

test('a bound CC drives its Macro after pickup, on any channel and device', () => {
  const { midi, calls } = setup();
  midi.handle('a', [0xb0, 16, 10]); // far below 0.5
  assert.deepEqual(calls, []);
  midi.handle('b', [0xb5, 16, 100]); // crossed
  assert.deepEqual(calls, [['macro', 0, 100 / 127]]);
});

test('the ghost shows the controller until pickup, and the mouse moving the Macro re-arms it', () => {
  const { midi, macros } = setup();
  midi.handle('a', [0xb0, 17, 10]);
  assert.equal(midi.ghost(1, macros[1]!), 10 / 127);
  midi.handle('a', [0xb0, 17, 100]);
  assert.equal(midi.ghost(1, macros[1]!), null);
  macros[1] = 0.1; // the mouse
  assert.equal(midi.ghost(1, macros[1]), 100 / 127);
});

test('learn: the first learnable CC binds the armed target, with the controller position recorded for pickup', () => {
  const { midi, calls, saved, notices } = setup();
  midi.startLearn(2);
  assert.equal(midi.state.learning, 2);
  midi.handle('d', [0xb0, 74, 20]);
  assert.equal(midi.state.learning, null);
  assert.deepEqual(midi.state.bindings, [16, 17, 74, 19]);
  assert.deepEqual(saved.at(-1), [16, 17, 74, 19]);
  assert.deepEqual(calls, []); // binding does not move the Macro
  assert.deepEqual(notices, []);
  midi.handle('d', [0xb0, 74, 10]); // still below 0.5: ignored
  assert.deepEqual(calls, []);
});

test('learn: a reserved CC is refused with a notice and the target stays armed', () => {
  const { midi, notices } = setup();
  midi.startLearn(0);
  midi.handle('d', [0xb0, 64, 127]);
  assert.deepEqual(notices, [{ kind: 'reserved', cc: 64 }]);
  assert.equal(midi.state.learning, 0);
  assert.deepEqual(midi.state.bindings, defaultBindings());
});

test('learn: a CC bound elsewhere moves, with a notice', () => {
  const { midi, notices } = setup();
  midi.startLearn(3);
  midi.handle('d', [0xb0, 16, 5]);
  assert.deepEqual(midi.state.bindings, [null, 17, 18, 16]);
  assert.deepEqual(notices, [{ kind: 'moved', cc: 16, from: 0, to: 3 }]);
});

test('learn: only one target is armed; arming again re-arms, cancel disarms, and notes still play while armed', () => {
  const { midi, calls } = setup();
  midi.startLearn(0);
  midi.startLearn(1);
  assert.equal(midi.state.learning, 1);
  midi.handle('d', [0x90, 60, 100]);
  assert.deepEqual(calls, [['on', 60, 100]]);
  midi.cancelLearn();
  assert.equal(midi.state.learning, null);
  midi.handle('d', [0xb0, 30, 1]);
  assert.deepEqual(midi.state.bindings, defaultBindings());
});

test('clear and reset change the bindings and save them', () => {
  const { midi, saved } = setup();
  midi.clearBinding(1);
  assert.deepEqual(midi.state.bindings, [16, null, 18, 19]);
  midi.resetBindings();
  assert.deepEqual(midi.state.bindings, defaultBindings());
  assert.equal(saved.length, 2);
});

test('a device that disconnects releases its held notes, and no other device\'s', () => {
  const { midi, calls } = setup();
  midi.handle('a', [0x90, 60, 100]);
  midi.handle('b', [0x90, 64, 100]);
  midi.deviceDisconnected('a');
  assert.deepEqual(calls, [['on', 60, 100], ['on', 64, 100], ['off', 60]]);
});

test('every incoming message counts as activity, ignored ones too', () => {
  const { midi } = setup();
  const before = midi.state.activity;
  midi.handle('d', [0xf8]);
  assert.equal(midi.state.activity, before + 1);
});

test('a device that disconnects with its pedal down lets go of the pedal, so the notes it sustained end', () => {
  const { midi, calls } = setup();
  midi.handle('a', [0xb0, 64, 127]);
  midi.handle('a', [0x90, 60, 100]);
  midi.handle('a', [0x80, 60, 0]);
  assert.deepEqual(calls, [['on', 60, 100]]);
  midi.deviceDisconnected('a');
  assert.deepEqual(calls, [['on', 60, 100], ['off', 60]]);
});

test('with two pedals down, lifting one keeps the sustain', () => {
  const { midi, calls } = setup();
  midi.handle('a', [0xb0, 64, 127]);
  midi.handle('b', [0xb0, 64, 127]);
  midi.handle('a', [0x90, 60, 100]);
  midi.handle('a', [0x80, 60, 0]);
  midi.handle('a', [0xb0, 64, 0]);
  assert.deepEqual(calls, [['on', 60, 100]]);
  midi.deviceDisconnected('b');
  assert.deepEqual(calls, [['on', 60, 100], ['off', 60]]);
});
