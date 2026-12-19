import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EngineClient } from '../src/engine/engineClient.ts';
import type { EngineSnapshot } from '../src/engine/engineHost.ts';
import { FakePort } from './support/fakePort.ts';

function newClient() {
  const port = new FakePort();
  const client = new EngineClient(port);
  const snapshots: EngineSnapshot[] = [];
  client.subscribe((s) => snapshots.push(s));
  return { port, client, snapshots };
}

test('the engine starts out loading, and ready flips it', () => {
  const { port, client, snapshots } = newClient();
  assert.equal(client.snapshot.status, 'loading');
  port.deliver({ type: 'ready' });
  assert.equal(client.snapshot.status, 'ready');
  assert.deepEqual(snapshots.map((s) => s.status), ['ready']);
});

test('status messages update voices, peak and the effective values', () => {
  const { port, client } = newClient();
  port.deliver({ type: 'ready' });
  assert.deepEqual(client.snapshot.effective, []);
  port.deliver({ type: 'status', activeVoices: 3, peak: 0.42, effective: [1, 2], pattern: { running: false, playing: false, step: -1 } });
  assert.equal(client.snapshot.activeVoices, 3);
  assert.equal(client.snapshot.peak, 0.42);
  assert.deepEqual(client.snapshot.effective, [1, 2]);
  port.deliver({ type: 'status', activeVoices: 3, peak: 0.42, effective: [1, 2], pattern: { running: true, playing: true, step: 4 } });
  assert.deepEqual(client.snapshot.pattern, { running: true, playing: true, step: 4 });
});

test('an engine error is reported and marks the engine failed', () => {
  const { port, client } = newClient();
  port.deliver({ type: 'error', message: 'engine failed to start' });
  assert.equal(client.snapshot.status, 'failed');
  assert.equal(client.snapshot.error, 'engine failed to start');
});

test('a Patch error after ready is reported without stopping the engine', () => {
  const { port, client } = newClient();
  port.deliver({ type: 'ready' });
  port.deliver({ type: 'error', message: 'Patch rejected' });
  assert.equal(client.snapshot.status, 'ready');
  assert.equal(client.snapshot.error, 'Patch rejected');
});

test('commands go out as the typed messages of the protocol', () => {
  const { port, client } = newClient();
  client.noteOn(60, 100);
  client.noteOff(60);
  client.setParam(2, -3);
  client.setMacro(1, 0.5);
  client.allNotesOff();
  client.transport(true);
  client.setLatch(true);
  client.setTempoOverride(90);
  client.pitchBend(-0.5);
  client.modWheel(0.75);
  assert.deepEqual(port.sent.map((s) => s.message), [
    { type: 'noteOn', note: 60, velocity: 100 },
    { type: 'noteOff', note: 60 },
    { type: 'setParam', id: 2, value: -3 },
    { type: 'macroPosition', index: 1, value: 0.5 },
    { type: 'allNotesOff' },
    { type: 'transport', play: true },
    { type: 'latch', on: true },
    { type: 'tempoOverride', bpm: 90 },
    { type: 'pitchBend', value: -0.5 },
    { type: 'modWheel', value: 0.75 },
  ]);
});

test('loadPatch hands the buffer over as a transferable', () => {
  const { port, client } = newClient();
  const patch = new ArrayBuffer(16);
  client.loadPatch(0, patch);
  assert.equal(port.sent[0]!.transfer[0], patch);
});

test('over a real MessageChannel the Patch is transferred, not copied', async () => {
  const channel = new MessageChannel();
  const client = new EngineClient(channel.port1 as never);
  const patch = new ArrayBuffer(16);
  const received = new Promise<unknown>((resolve) => {
    channel.port2.onmessage = (e) => resolve(e.data);
  });
  client.loadPatch(1, patch);
  assert.equal(patch.byteLength, 0, 'the sender buffer is detached');
  const message = (await received) as { type: string; slot: number; patch: ArrayBuffer };
  assert.equal(message.type, 'loadPatch');
  assert.equal(message.patch.byteLength, 16);
  channel.port1.close();
  channel.port2.close();
});

test('unsubscribe stops notifications', () => {
  const { port, client } = newClient();
  const seen: string[] = [];
  const off = client.subscribe((s) => seen.push(s.status));
  port.deliver({ type: 'ready' });
  off();
  port.deliver({ type: 'status', activeVoices: 1, peak: 1, effective: [], pattern: { running: false, playing: false, step: -1 } });
  assert.deepEqual(seen, ['ready']);
});

test('a stopped message marks a running engine failed, unlike a Patch error', () => {
  const { port, client } = newClient();
  port.deliver({ type: 'ready' });
  port.deliver({ type: 'stopped', message: 'engine stopped: trap' });
  assert.equal(client.snapshot.status, 'failed');
  assert.equal(client.snapshot.error, 'engine stopped: trap');
});

test('Morph commands go out as typed messages', () => {
  const { port, client } = newClient();
  client.morphEngage();
  client.morphPosition(0.3);
  client.morphLeave();
  assert.deepEqual(port.sent.map((s) => s.message), [{ type: 'morphEngage' }, { type: 'morphPosition', value: 0.3 }, { type: 'morphLeave' }]);
});

test('capture resolves with the reply, in order, and rejects when the engine fails', async () => {
  const { port, client } = newClient();
  const first = client.capture();
  const second = client.capture();
  assert.deepEqual(port.sentOfType('capture').length, 2);
  const patch = new ArrayBuffer(4);
  port.deliver({ type: 'captured', patch, side: 1, dropped: [0, 0, 1, 0] });
  assert.deepEqual(await first, { patch, side: 1, dropped: [0, 0, 1, 0] });
  client.fail('engine stopped');
  await assert.rejects(second, /engine stopped/);
});
