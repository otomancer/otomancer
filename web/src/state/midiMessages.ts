// Raw MIDI bytes to the few events the app uses (docs/input.md, MIDI). Every channel is accepted (omni); aftertouch,
// program change, clock, sysex and anything malformed give null.

export type MidiEvent =
  | { readonly type: 'noteOn'; readonly note: number; readonly velocity: number }
  | { readonly type: 'noteOff'; readonly note: number }
  /** -1..+1, centred on 8192 of 14 bits. */
  | { readonly type: 'pitchBend'; readonly value: number }
  | { readonly type: 'cc'; readonly cc: number; readonly value: number };

export function parseMidi(data: ArrayLike<number>): MidiEvent | null {
  const status = data[0];
  if (status === undefined || status < 0x80 || status >= 0xf0) return null;
  const a = data[1];
  const b = data[2];
  switch (status & 0xf0) {
    case 0x90:
      if (a === undefined || b === undefined) return null;
      return b === 0 ? { type: 'noteOff', note: a } : { type: 'noteOn', note: a, velocity: b };
    case 0x80:
      return a === undefined || b === undefined ? null : { type: 'noteOff', note: a };
    case 0xe0:
      return a === undefined || b === undefined ? null : { type: 'pitchBend', value: Math.max(-1, Math.min(1, ((b << 7) | a) / 8192 - 1)) };
    case 0xb0:
      return a === undefined || b === undefined ? null : { type: 'cc', cc: a, value: b };
    default:
      return null;
  }
}
