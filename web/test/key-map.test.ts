import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_OCTAVE, MIN_OCTAVE, NOTE_CODES, codesForNote, noteForCode } from '../src/state/keyMap.ts';

test('the lower row starts at C3 and the upper row at C4, by physical code', () => {
  assert.equal(noteForCode('KeyZ', 0), 48);
  assert.equal(noteForCode('Slash', 0), 64); // E4, the end of the lower row
  assert.equal(noteForCode('KeyQ', 0), 60);
  assert.equal(noteForCode('Digit2', 0), 61);
  assert.equal(noteForCode('BracketRight', 0), 79); // G5, the end of the upper row
});

test('the rows have 17 and 20 keys and overlap by an octave', () => {
  assert.equal(Object.keys(NOTE_CODES).length, 37);
  assert.equal(noteForCode('Comma', 0), noteForCode('KeyQ', 0));
});

test('one octave step shifts both rows by 12', () => {
  assert.equal(noteForCode('KeyQ', 1), 72);
  assert.equal(noteForCode('KeyZ', -2), 24);
});

test('at the extreme offsets every key stays inside MIDI 0..127', () => {
  assert.equal(noteForCode('KeyZ', MIN_OCTAVE), 0);
  assert.equal(noteForCode('BracketRight', MAX_OCTAVE), 127);
  for (const code of Object.keys(NOTE_CODES)) {
    for (let o = MIN_OCTAVE; o <= MAX_OCTAVE; o++) {
      const n = noteForCode(code, o)!;
      assert.ok(n >= 0 && n <= 127, `${code} at ${o}`);
    }
  }
});

test('shortcut keys and unassigned keys are not notes', () => {
  for (const code of ['Digit1', 'Digit4', 'Digit8', 'KeyA', 'KeyF', 'KeyK', 'Backquote', 'Quote', 'Backslash', 'Minus', 'Space', 'Enter', 'ArrowUp'])
    assert.equal(noteForCode(code, 0), null, code);
});

test('an out-of-range offset is clamped, never producing an invalid note', () => {
  assert.equal(noteForCode('BracketRight', 9), 127);
  assert.equal(noteForCode('KeyZ', -9), 0);
});

test('codesForNote lists the keys that play a note, lower row first', () => {
  assert.deepEqual(codesForNote(60, 0), ['Comma', 'KeyQ']);
  assert.deepEqual(codesForNote(48, 0), ['KeyZ']);
  assert.deepEqual(codesForNote(100, 0), []);
});
