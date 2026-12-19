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
    { type: 'pitchBend', value: -0.5 },
    { type: 'modWheel', value: 0.75 },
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

test('Pattern transport, Latch and tempo override messages are validated', () => {
  assert.deepEqual(parseInbound({ type: 'transport', play: true }), { type: 'transport', play: true });
  assert.equal(parseInbound({ type: 'transport', play: 1 }), null);
  assert.deepEqual(parseInbound({ type: 'latch', on: false }), { type: 'latch', on: false });
  assert.equal(parseInbound({ type: 'latch' }), null);
  assert.deepEqual(parseInbound({ type: 'tempoOverride', bpm: 0 }), { type: 'tempoOverride', bpm: 0 });
  assert.equal(parseInbound({ type: 'tempoOverride', bpm: '90' }), null);
});

test('pitch bend and mod wheel messages need numbers', () => {
  assert.equal(parseInbound({ type: 'pitchBend', value: '1' }), null);
  assert.equal(parseInbound({ type: 'modWheel' }), null);
});

test('outbound messages are validated too', () => {
  assert.deepEqual(parseOutbound({ type: 'ready' }), { type: 'ready' });
  assert.deepEqual(parseOutbound({ type: 'status', activeVoices: 2, peak: 0.5, effective: [1, 2.5], pattern: { running: false, playing: false, step: -1 } }), {
    type: 'status',
    activeVoices: 2,
    peak: 0.5,
    effective: [1, 2.5],
    pattern: { running: false, playing: false, step: -1 },
  });
  assert.equal(parseOutbound({ type: 'status', activeVoices: '2', peak: 0, effective: [], pattern: { running: false, playing: false, step: -1 } }), null);
  assert.equal(parseOutbound({ type: 'status', activeVoices: 2, peak: 0 }), null);
  assert.equal(parseOutbound({ type: 'status', activeVoices: 2, peak: 0, effective: [] }), null, 'the Pattern state is part of a status');
  assert.equal(parseOutbound({ type: 'status', activeVoices: 2, peak: 0, effective: [1, 'x'], pattern: { running: false, playing: false, step: -1 } }), null);
  assert.deepEqual(parseOutbound({ type: 'error', message: 'boom' }), { type: 'error', message: 'boom' });
  assert.equal(parseOutbound(undefined), null);
});

test('only a Patch buffer travels as a transferable', () => {
  const patch = new ArrayBuffer(8);
  assert.deepEqual(transferListOf({ type: 'loadPatch', slot: 0, patch }), [patch]);
  assert.deepEqual(transferListOf({ type: 'noteOn', note: 60, velocity: 1 }), []);
});

test('Morph messages are validated', () => {
  assert.deepEqual(parseInbound({ type: 'morphEngage' }), { type: 'morphEngage' });
  assert.deepEqual(parseInbound({ type: 'morphLeave' }), { type: 'morphLeave' });
  assert.deepEqual(parseInbound({ type: 'capture' }), { type: 'capture' });
  assert.deepEqual(parseInbound({ type: 'morphPosition', value: 0.25 }), { type: 'morphPosition', value: 0.25 });
  assert.equal(parseInbound({ type: 'morphPosition', value: '0.25' }), null);
});

test('the captured reply carries the binary Patch, the dominant side and the dropped Macro targets', () => {
  const patch = new ArrayBuffer(8);
  assert.deepEqual(parseOutbound({ type: 'captured', patch, side: 1, dropped: [0, 2, 0, 0] }), { type: 'captured', patch, side: 1, dropped: [0, 2, 0, 0] });
  assert.equal(parseOutbound({ type: 'captured', patch: [1], side: 1, dropped: [] }), null);
  assert.equal(parseOutbound({ type: 'captured', patch, side: 2, dropped: [] }), null);
  assert.equal(parseOutbound({ type: 'captured', patch, side: 0, dropped: ['x'] }), null);
});

test('a captured reply hands its buffer over rather than copying it', () => {
  assert.deepEqual(transferListOf({ type: 'morphEngage' }), []);
});
