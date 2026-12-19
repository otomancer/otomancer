// WebMIDI access (docs/input.md, Access and devices). MIDI is asked for on a gesture (`enable`); where the permission is
// already `granted` it reconnects silently at start-up. Every input is merged into one stream, optionally restricted to
// one preferred device; devices that join later are picked up. `MidiEnvironment` is the slice of the browser it needs,
// so it is tested with fakes. This sits behind the `input` interface, so a native bridge could replace it.

export interface MidiPortLike {
  readonly id: string;
  readonly name?: string | null;
  readonly state: string;
  onmidimessage: ((e: { data: Uint8Array | null }) => void) | null;
}
export interface MidiAccessLike {
  readonly inputs: { values(): Iterable<MidiPortLike> };
  onstatechange: ((e?: unknown) => void) | null;
}
export interface MidiEnvironment {
  /** Absent where WebMIDI is not supported (Safari). */
  requestMIDIAccess?: () => Promise<MidiAccessLike>;
  /** The permission state of "midi" (`granted`, `prompt`, `denied`), or null when it cannot be queried. */
  permissionState?: () => Promise<string | null>;
}

export interface MidiDevice {
  readonly id: string;
  readonly name: string;
}

export interface MidiConnectionState {
  readonly available: boolean;
  /** `denied`: the user or the browser refused the request. */
  readonly status: 'off' | 'on' | 'denied';
  /** The devices being listened to (all inputs, or the preferred one). */
  readonly devices: readonly MidiDevice[];
  /** The device filter: the one device listened to, or null for all. */
  readonly preferred: string | null;
  /** Every connected input, for the device filter's choices. */
  readonly inputs: readonly MidiDevice[];
}

export interface MidiConnectionDeps {
  readonly env: MidiEnvironment;
  readonly preferred: string | null;
  readonly onMessage: (deviceId: string, data: Uint8Array) => void;
  /** A listened-to device joined or left after MIDI was on (not for the ones already there). */
  readonly onConnected: (device: MidiDevice) => void;
  readonly onDisconnected: (device: MidiDevice) => void;
}

export interface MidiConnection {
  readonly state: MidiConnectionState;
  subscribe(listener: (state: MidiConnectionState) => void): () => void;
  /** Asks for access; call it from a user gesture. */
  enable(): Promise<void>;
  /** At start-up: connects without a prompt if the permission is already granted. */
  reconnectIfGranted(): Promise<void>;
  setPreferred(id: string | null): void;
}

export function createMidiConnection(deps: MidiConnectionDeps): MidiConnection {
  const { env } = deps;
  let preferred = deps.preferred;
  let access: MidiAccessLike | null = null;
  const known = new Map<string, MidiDevice>(); // connected inputs
  const listeners = new Set<(s: MidiConnectionState) => void>();
  let state: MidiConnectionState = { available: typeof env.requestMIDIAccess === 'function', status: 'off', preferred, devices: [], inputs: [] };

  const listened = () => [...known.values()].filter((d) => preferred === null || d.id === preferred);
  const publish = (changes: Partial<MidiConnectionState> = {}) => {
    state = { ...state, ...changes, preferred, devices: listened(), inputs: [...known.values()] };
    for (const l of listeners) l(state);
  };
  const isListened = (id: string) => preferred === null || id === preferred;

  /** Brings `known` in line with the access object; `announce` tells the app about devices that came or went. */
  function sync(announce: boolean) {
    if (!access) return;
    const now = new Map<string, MidiPortLike>();
    for (const port of access.inputs.values()) if (port.state === 'connected') now.set(port.id, port);
    for (const [id, device] of [...known]) {
      if (now.has(id)) continue;
      known.delete(id);
      if (announce) deps.onDisconnected(device); // not filtered: held notes of any device must be released
    }
    for (const [id, port] of now) {
      // The handler is (re)attached every time: the same merged stream whatever the filter is.
      port.onmidimessage = (e) => {
        if (e.data && isListened(id)) deps.onMessage(id, e.data);
      };
      if (known.has(id)) continue;
      const device = { id, name: port.name || id };
      known.set(id, device);
      if (announce && isListened(id)) deps.onConnected(device);
    }
    publish();
  }

  async function connect() {
    if (access) return;
    try {
      access = await env.requestMIDIAccess!();
    } catch {
      publish({ status: 'denied' });
      return;
    }
    access.onstatechange = () => sync(true);
    sync(false);
    publish({ status: 'on' });
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async enable() {
      if (!state.available) return;
      await connect();
    },
    async reconnectIfGranted() {
      if (!state.available || !env.permissionState) return;
      let permission: string | null = null;
      try {
        permission = await env.permissionState();
      } catch {
        return;
      }
      if (permission === 'granted') await connect();
    },
    setPreferred(id) {
      preferred = id;
      publish();
    },
  };
}
