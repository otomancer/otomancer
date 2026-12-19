import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi } from '../src/state/midiMessages.ts';

test('note on and note off, on any channel; note on with velocity 0 is a note off', () => {
  assert.deepEqual(parseMidi([0x90, 60, 100]), { type: 'noteOn', note: 60, velocity: 100 });
  assert.deepEqual(parseMidi([0x9f, 61, 1]), { type: 'noteOn', note: 61, velocity: 1 });
  assert.deepEqual(parseMidi([0x90, 60, 0]), { type: 'noteOff', note: 60 });
  assert.deepEqual(parseMidi([0x83, 60, 64]), { type: 'noteOff', note: 60 });
});

test('pitch bend is 14 bits, centred on 8192, as -1..+1', () => {
  assert.deepEqual(parseMidi([0xe0, 0, 64]), { type: 'pitchBend', value: 0 });
  assert.deepEqual(parseMidi([0xe0, 0, 0]), { type: 'pitchBend', value: -1 });
  assert.deepEqual(parseMidi([0xe5, 127, 127]), { type: 'pitchBend', value: 8191 / 8192 });
});

test('a control change keeps its number and 7-bit value', () => {
  assert.deepEqual(parseMidi([0xb2, 16, 127]), { type: 'cc', cc: 16, value: 127 });
});

test('everything else is ignored: aftertouch, program change, clock, sysex, truncated data', () => {
  assert.equal(parseMidi([0xd0, 10]), null);
  assert.equal(parseMidi([0xa0, 60, 10]), null);
  assert.equal(parseMidi([0xc0, 5]), null);
  assert.equal(parseMidi([0xf8]), null);
  assert.equal(parseMidi([0xf0, 1, 2, 0xf7]), null);
  assert.equal(parseMidi([0x90, 60]), null);
  assert.equal(parseMidi([]), null);
});
