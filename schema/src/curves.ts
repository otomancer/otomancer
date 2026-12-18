import type { NumberSpec } from './types.ts';

type Mapped = Pick<NumberSpec, 'min' | 'max' | 'curve'>;

export const LOG0_SPAN = 10; // octaves of the log0 curve: v = max * (2^(10x) - 1) / (2^10 - 1)

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Normalized 0..1 position to a real-unit value. Mirrors `schema::normalizedToReal` in the C++ header. */
export function normalizedToReal(spec: Mapped, x: number): number {
  const t = clamp01(x);
  switch (spec.curve) {
    case 'lin':
      return spec.min + t * (spec.max - spec.min);
    case 'log':
      return spec.min * Math.pow(spec.max / spec.min, t);
    case 'log0':
      return (spec.max * (Math.pow(2, LOG0_SPAN * t) - 1)) / (Math.pow(2, LOG0_SPAN) - 1);
    case 'int':
      return spec.min + Math.round(t * (spec.max - spec.min));
  }
}

/** Real-unit value to a normalized 0..1 position; the value is clamped to the range first. */
export function realToNormalized(spec: Mapped, v: number): number {
  const c = Math.min(Math.max(v, spec.min), spec.max);
  switch (spec.curve) {
    case 'lin':
    case 'int':
      return (c - spec.min) / (spec.max - spec.min);
    case 'log':
      return Math.log(c / spec.min) / Math.log(spec.max / spec.min);
    case 'log0':
      return Math.log2((c * (Math.pow(2, LOG0_SPAN) - 1)) / spec.max + 1) / LOG0_SPAN;
  }
}
