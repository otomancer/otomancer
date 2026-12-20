// What a Morph between two Patches will do, for the summary line of the Morph tab (docs/ui.md, Morph tab): how many
// parameters glide, which ones switch at 50 %, and whether the Pattern switches (docs/patch-schema.md, Morph).
import type { Definition, PatchJson } from '@otomancer/schema';
import { paramValue } from './params.ts';

export interface MorphSummary {
  /** Floats that differ (the tempo included), and modulation amounts whose routing matches. */
  readonly gliding: number;
  /** Ids of the ints, enums and booleans that differ, and `mod[i]` for a slot whose routing differs. */
  readonly switching: readonly string[];
  readonly patternSwitches: boolean;
}

export function summarizeMorph(def: Definition, a: PatchJson, b: PatchJson): MorphSummary {
  let gliding = a.tempo !== b.tempo ? 1 : 0;
  const switching: string[] = [];
  const routingDiffers = (slot: number) =>
    paramValue(a, `mod[${slot}].source`) !== paramValue(b, `mod[${slot}].source`) || paramValue(a, `mod[${slot}].destination`) !== paramValue(b, `mod[${slot}].destination`);
  for (const p of def.params) {
    const slot = /^mod\[(\d+)\]\.(source|destination|amount)$/.exec(p.id);
    if (slot) {
      const id = `mod[${slot[1]}]`;
      if (routingDiffers(Number(slot[1]))) {
        if (!switching.includes(id)) switching.push(id);
        continue;
      }
    }
    if (paramValue(a, p.id) === paramValue(b, p.id)) continue;
    if (p.type === 'float') gliding++;
    else switching.push(p.id);
  }
  return { gliding, switching, patternSwitches: JSON.stringify(a.pattern) !== JSON.stringify(b.pattern) };
}
