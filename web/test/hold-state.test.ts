import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHoldState } from '../src/state/holdState.ts';

function setup() {
  const calls: string[] = [];
  const hold = createHoldState({
    noteOn: (n, v) => calls.push(`on ${n} ${v}`),
    noteOff: (n) => calls.push(`off ${n}`),
    allNotesOff: () => calls.push('allOff'),
  });
  return { hold, calls };
}

test('a key down starts the note and its release ends it', () => {
  const { hold, calls } = setup();
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.keyUp('computer:KeyZ');
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
});

test('a note held by two keys is released only when both are up', () => {
  const { hold, calls } = setup();
  hold.keyDown('computer:KeyC', 60, 100);
  hold.keyDown('pointer:1', 60, 80);
  hold.keyUp('computer:KeyC');
  assert.deepEqual(calls, ['on 60 100']);
  hold.keyUp('pointer:1');
  assert.deepEqual(calls, ['on 60 100', 'off 60']);
});

test('the sustain pedal keeps released notes sounding until it lifts', () => {
  const { hold, calls } = setup();
  hold.pedal(true);
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.keyUp('computer:KeyZ');
  assert.deepEqual(calls, ['on 48 100']);
  hold.pedal(false);
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
});

test('lifting the pedal does not release a note a key still holds', () => {
  const { hold, calls } = setup();
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.pedal(true);
  hold.pedal(false);
  assert.deepEqual(calls, ['on 48 100']);
});

test('pressing a sustained note again restarts it and the pedal no longer owns it', () => {
  const { hold, calls } = setup();
  hold.pedal(true);
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.keyUp('computer:KeyZ');
  hold.keyDown('computer:KeyZ', 48, 90);
  hold.pedal(false);
  assert.deepEqual(calls, ['on 48 100', 'on 48 90']);
  hold.keyUp('computer:KeyZ');
  assert.deepEqual(calls.at(-1), 'off 48');
});

test('a key up that was never down does nothing', () => {
  const { hold, calls } = setup();
  hold.keyUp('computer:KeyZ');
  assert.deepEqual(calls, []);
});

test('releasing a source releases only the notes that source holds', () => {
  const { hold, calls } = setup();
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.keyDown('midi:a:60', 60, 100);
  hold.keyDown('pointer:1', 62, 100);
  hold.releaseKind('computer');
  assert.deepEqual(calls.slice(3), ['off 48']);
});

test('focus loss under the pedal still releases computer keys, but the pedal keeps them sounding', () => {
  const { hold, calls } = setup();
  hold.pedal(true);
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.releaseKind('computer');
  assert.deepEqual(calls, ['on 48 100']); // the pedal holds it
  hold.pedal(false);
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
});

test('panic sends allNotesOff and forgets every key and the sustained notes', () => {
  const { hold, calls } = setup();
  hold.pedal(true);
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.keyUp('computer:KeyZ');
  hold.keyDown('pointer:1', 60, 100);
  hold.panic();
  assert.equal(calls.at(-1), 'allOff');
  hold.keyUp('pointer:1');
  hold.pedal(false);
  assert.deepEqual(calls.slice(-1), ['allOff']); // nothing more to release
});

test('reset forgets everything without telling the engine (it was restarted)', () => {
  const { hold, calls } = setup();
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.reset();
  hold.keyUp('computer:KeyZ');
  assert.deepEqual(calls, ['on 48 100']);
});

test('heldNotes reports what the keys are holding', () => {
  const { hold } = setup();
  hold.keyDown('computer:KeyZ', 48, 100);
  hold.keyDown('computer:KeyX', 50, 100);
  assert.deepEqual([...hold.heldNotes()].sort(), [48, 50]);
});
