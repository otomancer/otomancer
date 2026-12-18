import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInbound, parseOutbound, transferListOf } from '../src/engine/protocol.ts';
import type { InboundMessage } from '../src/engine/protocol.ts';

test('every inbound message round-trips through the parser', () => {
  const messages: InboundMessage[] = [
    { type: 'loadPatch', slot: 0, patch: new ArrayBuffer(4) },
    { type: 'setParam', id: 2, value: -6 },
    { type: 'macroPosition', index: 3, value: 0.25 },
    { type: 'noteOn', note: 60, velocity: 100 },
    { type: 'noteOff', note: 60 },
    { type: 'allNotesOff' },
  ];
  for (const m of messages) assert.deepEqual(parseInbound(m), m);
});

test('malformed inbound data is rejected, not guessed at', () => {
  assert.equal(parseInbound(null), null);
  assert.equal(parseInbound('noteOn'), null);
  assert.equal(parseInbound({ type: 'noteOn', note: '60', velocity: 1 }), null);
  assert.equal(parseInbound({ type: 'loadPatch', slot: 2, patch: new ArrayBuffer(1) }), null);
  assert.equal(parseInbound({ type: 'loadPatch', slot: 0, patch: [1, 2, 3] }), null);
  assert.equal(parseInbound({ type: 'macroPosition', index: '1', value: 0 }), null);
  assert.equal(parseInbound({ type: 'launchMissiles' }), null);
});

test('outbound messages are validated too', () => {
  assert.deepEqual(parseOutbound({ type: 'ready' }), { type: 'ready' });
  assert.deepEqual(parseOutbound({ type: 'status', activeVoices: 2, peak: 0.5, effective: [1, 2.5] }), {
    type: 'status',
    activeVoices: 2,
    peak: 0.5,
    effective: [1, 2.5],
  });
  assert.equal(parseOutbound({ type: 'status', activeVoices: '2', peak: 0, effective: [] }), null);
  assert.equal(parseOutbound({ type: 'status', activeVoices: 2, peak: 0 }), null);
  assert.equal(parseOutbound({ type: 'status', activeVoices: 2, peak: 0, effective: [1, 'x'] }), null);
  assert.deepEqual(parseOutbound({ type: 'error', message: 'boom' }), { type: 'error', message: 'boom' });
  assert.equal(parseOutbound(undefined), null);
});

test('only a Patch buffer travels as a transferable', () => {
  const patch = new ArrayBuffer(8);
  assert.deepEqual(transferListOf({ type: 'loadPatch', slot: 0, patch }), [patch]);
  assert.deepEqual(transferListOf({ type: 'noteOn', note: 60, velocity: 1 }), []);
});
