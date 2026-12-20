// How far apart two Patches are, in normalized space (docs/testing.md, Contract levers, Directions).
import { definition, realToNormalized } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { paramValue } from '../../web/src/state/params.ts';

/** The mean absolute difference over the normalized `float` parameters, plus the fraction of differing enum values. */
export function patchDistance(a: PatchJson, b: PatchJson): number {
  let floats = 0;
  let moved = 0;
  let enums = 0;
  let differing = 0;
  for (const p of definition.params) {
    if (p.type === 'float') {
      floats++;
      moved += Math.abs(realToNormalized(p, paramValue(a, p.id) as number) - realToNormalized(p, paramValue(b, p.id) as number));
    } else if (p.type === 'enum') {
      enums++;
      if (paramValue(a, p.id) !== paramValue(b, p.id)) differing++;
    }
  }
  return moved / floats + differing / enums;
}
