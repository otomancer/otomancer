// The browser side of WebMIDI: the slice of `navigator` that `midiAccess.ts` needs. Empty where WebMIDI does not
// exist (Safari), which hides the Enable button, the Learn buttons and the MIDI indicator.
import type { MidiAccessLike, MidiEnvironment } from './midiAccess.ts';

type MidiNavigator = Navigator & { requestMIDIAccess?: () => Promise<unknown> };

export function browserMidiEnvironment(nav: Navigator = navigator): MidiEnvironment {
  const n = nav as MidiNavigator;
  if (typeof n.requestMIDIAccess !== 'function') return {};
  return {
    requestMIDIAccess: () => n.requestMIDIAccess!() as unknown as Promise<MidiAccessLike>,
    permissionState: async () => {
      try {
        return (await n.permissions.query({ name: 'midi' as PermissionName })).state;
      } catch {
        return null; // an engine that cannot query "midi": no silent reconnect
      }
    },
  };
}
