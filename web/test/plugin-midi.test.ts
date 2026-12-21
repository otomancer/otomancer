import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPluginMidi } from '../src/state/pluginMidi.ts';
import type { MidiNotice } from '../src/state/midiInput.ts';
import { defaultBindings } from '../src/state/midiBindings.ts';

function setup(bindings = defaultBindings()) {
  const armed: (number | null)[] = [];
  const saved: unknown[] = [];
  const notices: MidiNotice[] = [];
  const midi = createPluginMidi({
    bindings,
    arm: (target) => armed.push(target),
    onBindingsChange: (b) => saved.push(b),
    notify: (n) => notices.push(n),
  });
  return { midi, armed, saved, notices };
}

test('learn arms the native side for the target; Esc or a second click cancels it', () => {
  const { midi, armed } = setup();
  midi.startLearn(2);
  assert.equal(midi.state.learning, 2);
  midi.cancelLearn();
  assert.equal(midi.state.learning, null);
  assert.deepEqual(armed, [2, null]);
  midi.cancelLearn(); // nothing armed: nothing to cancel
  assert.deepEqual(armed, [2, null]);
});

test('the CC the instance heard binds to the armed target and is saved', () => {
  const { midi, saved, notices } = setup();
  midi.startLearn(1);
  midi.learned(1, 40, false);
  assert.deepEqual(midi.state.bindings, [16, 40, 18, 19, 20]);
  assert.equal(midi.state.learning, null);
  assert.deepEqual(saved, [[16, 40, 18, 19, 20]]);
  assert.deepEqual(notices, []);
});

test('a CC that was bound elsewhere moves, and the user is told', () => {
  const { midi, notices } = setup();
  midi.startLearn(4);
  midi.learned(4, 16, false);
  assert.deepEqual(midi.state.bindings, [null, 17, 18, 19, 16]);
  assert.deepEqual(notices, [{ kind: 'moved', cc: 16, from: 0, to: 4 }]);
});

test('a reserved CC is explained and learn stays armed', () => {
  const { midi, notices, saved } = setup();
  midi.startLearn(0);
  midi.learned(0, 64, true);
  assert.deepEqual(notices, [{ kind: 'reserved', cc: 64 }]);
  assert.equal(midi.state.learning, 0);
  assert.deepEqual(saved, []);
});

test('a CC that arrives with nothing armed here is ignored', () => {
  const { midi, saved } = setup();
  midi.learned(0, 50, false);
  assert.deepEqual(midi.state.bindings, defaultBindings());
  assert.deepEqual(saved, []);
});

test('clear and reset change the bindings; settings written by another instance are adopted without being written back', () => {
  const { midi, saved } = setup();
  midi.clearBinding(3);
  assert.deepEqual(midi.state.bindings, [16, 17, 18, null, 20]);
  midi.resetBindings();
  assert.deepEqual(midi.state.bindings, defaultBindings());
  assert.equal(saved.length, 2);
  midi.adopt([null, null, null, null, 33]);
  assert.deepEqual(midi.state.bindings, [null, null, null, null, 33]);
  assert.equal(saved.length, 2);
});

test('the controller is not seen from here, so no ghost is shown', () => {
  const { midi } = setup();
  assert.equal(midi.ghost(0, 0.5), null);
});
