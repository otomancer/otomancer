// What the visualizations draw, computed from the analyser's buffers (docs/ui.md, Visualizations). No DOM here.

/** The level meter's bottom, in dBFS. */
export const FLOOR_DB = -60;
const SPECTRUM_DB = { min: -90, max: -10 };
const SPECTRUM_HZ = { min: 30, max: 16000 };

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const toDb = (amplitude: number): number => Math.max(FLOOR_DB, 20 * Math.log10(amplitude));

/** Peak and RMS in dBFS, each of the loudest of the channels' blocks, so one clipping channel is not averaged away. */
export function levelsOf(...channels: readonly Float32Array[]): { peak: number; rms: number } {
  let peak = 0;
  let meanSquare = 0;
  for (const samples of channels) {
    let squares = 0;
    for (const s of samples) {
      peak = Math.max(peak, Math.abs(s));
      squares += s * s;
    }
    meanSquare = Math.max(meanSquare, squares / samples.length);
  }
  return { peak: toDb(peak), rms: toDb(Math.sqrt(meanSquare)) };
}

/** A level in dB as a share of the meter, 0..1. */
export const levelFraction = (db: number): number => clamp01((db - FLOOR_DB) / -FLOOR_DB);

/** Where a `length`-sample scope trace starts: the first rising zero crossing that leaves a full trace, else 0. */
export function scopeStart(samples: Float32Array, length: number): number {
  for (let i = 1; i <= samples.length - length; i++) if (samples[i - 1]! <= 0 && samples[i]! > 0) return i;
  return 0;
}

/**
 * `count` bars, logarithmic in frequency, 0..1 each: the loudest bin of each band (the nearest bin where a band is
 * narrower than a bin). `bins` are the analyser's dB values from 0 Hz to half the sample rate.
 */
export function spectrumBars(bins: Float32Array, sampleRate: number, count: number): number[] {
  const binHz = sampleRate / 2 / bins.length;
  const edge = (i: number) => SPECTRUM_HZ.min * (SPECTRUM_HZ.max / SPECTRUM_HZ.min) ** (i / count);
  return Array.from({ length: count }, (_, i) => {
    let from = Math.ceil(edge(i) / binHz);
    let to = Math.ceil(edge(i + 1) / binHz) - 1;
    if (to < from) from = to = Math.round(Math.sqrt(edge(i) * edge(i + 1)) / binHz);
    let loudest = -Infinity;
    for (let b = from; b <= Math.min(to, bins.length - 1); b++) loudest = Math.max(loudest, bins[b]!);
    return clamp01((loudest - SPECTRUM_DB.min) / (SPECTRUM_DB.max - SPECTRUM_DB.min));
  });
}
