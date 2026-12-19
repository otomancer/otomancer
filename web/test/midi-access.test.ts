import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMidiConnection } from '../src/state/midiAccess.ts';
import type { MidiEnvironment } from '../src/state/midiAccess.ts';

class FakePort {
  onmidimessage: ((e: { data: Uint8Array | null }) => void) | null = null;
  state: 'connected' | 'disconnected' = 'connected';
  type = 'input';
  id: string;
  name: string;
  constructor(id: string, name: string) {
    this.id = id;
    this.name = name;
  }
  send(...bytes: number[]) {
    this.onmidimessage?.({ data: Uint8Array.from(bytes) });
  }
}
class FakeAccess {
  inputs = new Map<string, FakePort>();
  onstatechange: (() => void) | null = null;
  plug(p: FakePort) {
    this.inputs.set(p.id, p);
    this.onstatechange?.();
  }
  unplug(id: string) {
    this.inputs.get(id)!.state = 'disconnected';
    this.inputs.get(id)!.onmidimessage = null;
    this.onstatechange?.();
  }
}

function setup(opts: { permission?: string | null; ports?: FakePort[]; preferred?: string | null; deny?: boolean; unavailable?: boolean } = {}) {
  const access = new FakeAccess();
  for (const p of opts.ports ?? []) access.inputs.set(p.id, p);
  let requests = 0;
  const env: MidiEnvironment = opts.unavailable
    ? {}
    : {
        requestMIDIAccess: async () => {
          requests++;
          if (opts.deny) throw new Error('denied');
          return access;
        },
        permissionState: async () => opts.permission ?? null,
      };
  const log: unknown[][] = [];
  const conn = createMidiConnection({
    env,
    preferred: opts.preferred ?? null,
    onMessage: (id, data) => log.push(['msg', id, [...data]]),
    onConnected: (d) => log.push(['connected', d.name]),
    onDisconnected: (d) => log.push(['disconnected', d.id, d.name]),
  });
  return { conn, access, log, requests: () => requests };
}

test('without WebMIDI the connection is unavailable', () => {
  assert.equal(setup({ unavailable: true }).conn.state.available, false);
  assert.equal(setup().conn.state.available, true);
});

test('nothing is requested until enable(); a granted permission reconnects silently, a prompt one does not', async () => {
  const a = setup({ permission: 'granted' });
  assert.equal(a.requests(), 0);
  await a.conn.reconnectIfGranted();
  assert.equal(a.requests(), 1);
  assert.equal(a.conn.state.status, 'on');
  const b = setup({ permission: 'prompt' });
  await b.conn.reconnectIfGranted();
  assert.equal(b.requests(), 0);
  assert.equal(b.conn.state.status, 'off');
  const c = setup({ permission: null });
  await c.conn.reconnectIfGranted();
  assert.equal(c.requests(), 0);
});

test('a refused request leaves MIDI off with status denied', async () => {
  const s = setup({ deny: true });
  await s.conn.enable();
  assert.equal(s.conn.state.status, 'denied');
});

test('all devices are merged into one stream with their ids', async () => {
  const a = new FakePort('a', 'Keys');
  const b = new FakePort('b', 'Pads');
  const s = setup({ ports: [a, b] });
  await s.conn.enable();
  a.send(0x90, 60, 100);
  b.send(0x99, 36, 90);
  assert.deepEqual(s.log, [['msg', 'a', [0x90, 60, 100]], ['msg', 'b', [0x99, 36, 90]]]);
  assert.deepEqual(s.conn.state.devices.map((d) => d.name), ['Keys', 'Pads']);
});

test('hot-plug: a device that joins later is heard and announced; one that leaves is announced', async () => {
  const s = setup();
  await s.conn.enable();
  const p = new FakePort('x', 'New');
  s.access.plug(p);
  p.send(0x90, 1, 1);
  s.access.unplug('x');
  assert.deepEqual(s.log, [['connected', 'New'], ['msg', 'x', [0x90, 1, 1]], ['disconnected', 'x', 'New']]);
  assert.equal(s.conn.state.devices.length, 0);
});

test('devices present when enabled are not announced', async () => {
  const s = setup({ ports: [new FakePort('a', 'Keys')] });
  await s.conn.enable();
  assert.deepEqual(s.log, []);
});

test('the preferred device filter listens to that device only; others stay listed but silent and unannounced', async () => {
  const a = new FakePort('a', 'Keys');
  const b = new FakePort('b', 'Pads');
  const s = setup({ ports: [a, b], preferred: 'b' });
  await s.conn.enable();
  a.send(0x90, 60, 100);
  b.send(0x90, 61, 100);
  assert.deepEqual(s.log, [['msg', 'b', [0x90, 61, 100]]]);
  assert.deepEqual(s.conn.state.devices.map((d) => d.id), ['b']);
  assert.deepEqual(s.conn.state.inputs.map((d) => d.id), ['a', 'b']);
  assert.equal(s.conn.state.preferred, 'b');
  s.conn.setPreferred(null);
  a.send(0x90, 62, 100);
  assert.deepEqual(s.log.at(-1), ['msg', 'a', [0x90, 62, 100]]);
});

test('state changes are published', async () => {
  const s = setup();
  const seen: number[] = [];
  s.conn.subscribe((st) => seen.push(st.devices.length));
  await s.conn.enable();
  s.access.plug(new FakePort('x', 'New'));
  assert.deepEqual(seen.at(-1), 1);
});
