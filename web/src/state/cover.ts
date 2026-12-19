// The procedural cover of a Patch (docs/ui.md, Visualizations): a small drawing computed from the Engine values alone,
// so the same sound always has the same picture. It is data; ui/Cover.svelte draws it as inline SVG. The names, Macros,
// Pattern and Tempo do not take part. No image model is involved.
import { findParam } from '@llm-synth/schema';
import type { NumberSpec } from '@llm-synth/schema';

/** Coordinates are in a 100 x 40 box, the shape of a card cover. */
export interface Cover {
  /** Background and orb hue, from the Osc A table. */
  readonly hue: number;
  /** Wave hue, from the Osc B table. */
  readonly waveHue: number;
  /** Background lightness in percent, from the tone tilt. */
  readonly lightness: number;
  /** Across with the Osc A position, up with the filter cutoff; its size follows the Osc B level. */
  readonly orb: { readonly x: number; readonly y: number; readonly r: number };
  /** Reverb around the orb: how many rings from the mix, how far apart from the size. */
  readonly rings: readonly { readonly r: number; readonly opacity: number }[];
  /** SVG path: more ripples with resonance, flatter with a slower attack. */
  readonly wave: string;
  /** One dot per 5 % of noise. */
  readonly speckles: readonly { readonly x: number; readonly y: number }[];
}

const round = (v: number): number => Math.round(v * 10) / 10;
/** The golden angle keeps neighbouring tables far apart on the colour wheel. */
const hueOf = (index: number): number => Math.round(index * 137.5) % 360;

export function coverOf(patch: unknown): Cover {
  const engine = (patch as { engine?: unknown } | null)?.engine;
  const raw = (id: string): unknown => id.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], engine);
  const number = (id: string): number => {
    const spec = findParam(id) as NumberSpec;
    const v = raw(id);
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(spec.max, Math.max(spec.min, v)) : spec.default;
  };
  const table = (id: string): number => {
    const spec = findParam(id);
    if (spec.type !== 'enum') return 0;
    const at = spec.values.indexOf(raw(id) as string);
    return at >= 0 ? at : spec.values.indexOf(spec.default);
  };
  /** 0..1 along a parameter's range, on a logarithmic scale. */
  const logNorm = (id: string): number => {
    const spec = findParam(id) as NumberSpec;
    return Math.log(number(id) / spec.min) / Math.log(spec.max / spec.min);
  };

  const orb = {
    x: round(10 + number('oscA.position') * 0.8),
    y: round(30 - logNorm('filter.cutoff') * 20),
    r: round(5 + number('oscB.level') * 0.04),
  };
  const ringCount = Math.ceil(number('fx.reverb.mix') / 25);
  const spread = 3 + number('fx.reverb.size') * 0.08;
  const ripples = 2 + Math.round(number('filter.resonance') / 20);
  const height = 7 - logNorm('ampEnv.attack') * 5;
  const points = Array.from({ length: 49 }, (_, i) => `${round((i * 100) / 48)} ${round(31 - height * Math.sin((i / 48) * ripples * 2 * Math.PI))}`);

  return {
    hue: hueOf(table('oscA.table')),
    waveHue: hueOf(table('oscB.table')),
    lightness: round(18 + number('fx.tone.tilt')),
    orb,
    rings: Array.from({ length: ringCount }, (_, i) => ({ r: round(orb.r + spread * (i + 1)), opacity: round(0.7 - i * 0.15) })),
    wave: `M${points.join(' L')}`,
    // A fixed low-discrepancy scatter: more noise adds dots, it does not move the ones there.
    speckles: Array.from({ length: Math.round(number('noise.level') / 5) }, (_, i) => ({ x: round(((i + 1) * 61.8) % 100), y: round(((i + 1) * 38.2 + i * i * 7) % 40) })),
  };
}
