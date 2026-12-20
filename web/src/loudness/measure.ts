// The loudness measurement of the render tool, in TypeScript, over the same WASM core the app plays with: the standard
// loudness test signal ([Factory Patches, Loudness reference](../../../docs/factory-patches.md#loudness-reference)),
// rendered offline at 48 kHz with seed 0, and its integrated loudness per ITU-R BS.1770-4 and true peak. It is a port
// of `core/tools/render` (event_script.h, render.h, loudness.h), and `scripts/test/loudness-parity.test.ts` holds the
// two to a stated tolerance. No browser API is used: it runs in the app, in Node and in tests.
import { definition, encodePatchJson } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { Core } from '../engine/core.ts';

export const SAMPLE_RATE = 48000;
/** Frames per `process` call: the render tool's `kRenderBlock`. */
export const RENDER_BLOCK = 128;
const TAIL_SILENCE_DBFS = -90;
const TAIL_SILENCE_SECONDS = 0.01;
const TAIL_MAX_SECONDS = 6;

export interface Stereo {
  readonly left: Float32Array;
  readonly right: Float32Array;
}

export interface Measurement {
  /** Integrated loudness, BS.1770; `null` when there is nothing to measure (silence). */
  readonly lufs: number | null;
  /** True peak in dBTP over both channels; `null` for digital silence. */
  readonly truePeakDbtp: number | null;
  readonly nonFinite: number;
}

// ---- The standard signal (event_script.h) --------------------------------------------------------------------------------

export type SignalEvent = { readonly frame: number; readonly kind: 'on' | 'off' | 'play'; readonly note: number; readonly velocity: number };
export interface Signal {
  readonly events: readonly SignalEvent[];
  /** The signal lasts at least this long before the tail starts. */
  readonly untilFrame: number;
}

/** No Pattern: the chord C3-E3-G3 at velocity 100 held 2 s. With a Pattern: Play, 4 bars of 4 beats at the Patch's tempo. */
export function standardSignal(hasPattern: boolean, tempoBpm: number, sampleRate = SAMPLE_RATE): Signal {
  if (hasPattern) return { events: [{ frame: 0, kind: 'play', note: 0, velocity: 0 }], untilFrame: Math.round(((4 * 4 * 60) / tempoBpm) * sampleRate) };
  const release = Math.round(2 * sampleRate);
  const chord = [48, 52, 55];
  return {
    events: [...chord.map((note) => ({ frame: 0, kind: 'on' as const, note, velocity: 100 })), ...chord.map((note) => ({ frame: release, kind: 'off' as const, note, velocity: 0 }))],
    untilFrame: release,
  };
}

/** The Patch's own tempo clamped to the render tool's 40..240, and whether it has a Pattern. */
export const signalFor = (patch: PatchJson, sampleRate = SAMPLE_RATE): Signal =>
  // Omitted keys are the defaults (Init: no Pattern, 120 BPM), as the render tool reads a partial Patch.
  standardSignal((patch.pattern?.mode ?? 'off') !== 'off', Number.isFinite(patch.tempo) ? Math.min(240, Math.max(40, patch.tempo)) : 120, sampleRate);

// ---- Rendering (render.h) -------------------------------------------------------------------------------------------------

/** Lets the caller yield to the event loop between slices of work; a no-op in tests. */
export type Pause = () => Promise<void>;
const SLICE_MS = 12;

/** Renders `signal` through a fresh Core (a fresh instance is what the render tool's `llm_init` gives), then the tail. */
export async function renderSignal(module: WebAssembly.Module, patch: PatchJson, signal: Signal, pause?: Pause): Promise<Stereo> {
  const core = new Core(module, SAMPLE_RATE);
  if (core.loadPatch(0, encodePatchJson(definition, patch)) !== 0) throw new Error('the core rejected the Patch');
  core.seed(0);
  core.allNotesOff();
  const lastEvent = signal.events.reduce((m, e) => Math.max(m, e.frame), 0);
  const tailStart = Math.max(lastEvent, signal.untilFrame);
  const end = tailStart + Math.round(TAIL_MAX_SECONDS * SAMPLE_RATE);
  const threshold = Math.pow(10, TAIL_SILENCE_DBFS / 20);
  const window = Math.floor(TAIL_SILENCE_SECONDS * SAMPLE_RATE);
  let left = new Float32Array(Math.min(end, 1 << 20));
  let right = new Float32Array(left.length);
  const l = new Float32Array(RENDER_BLOCK);
  const r = new Float32Array(RENDER_BLOCK);
  let next = 0;
  let frame = 0;
  let quiet = 0;
  let sliceStart = Date.now();
  while (frame < end) {
    while (next < signal.events.length && signal.events[next]!.frame <= frame) {
      const e = signal.events[next++]!;
      if (e.kind === 'on') core.noteOn(e.note, e.velocity);
      else if (e.kind === 'off') core.noteOff(e.note);
      else core.transport(true);
    }
    let n = Math.min(RENDER_BLOCK, end - frame);
    if (next < signal.events.length) n = Math.min(n, signal.events[next]!.frame - frame);
    core.process(l, r, n);
    if (frame + n > left.length) {
      const grow = (a: Float32Array) => {
        const bigger = new Float32Array(Math.min(end, a.length * 2));
        bigger.set(a);
        return bigger;
      };
      left = grow(left);
      right = grow(right);
    }
    for (let i = 0; i < n; i++) {
      left[frame + i] = l[i]!;
      right[frame + i] = r[i]!;
      // NaN is not low.
      quiet = Math.abs(l[i]!) <= threshold && Math.abs(r[i]!) <= threshold ? quiet + 1 : 0;
    }
    frame += n;
    if (frame >= tailStart && quiet >= window) break;
    if (pause && Date.now() - sliceStart >= SLICE_MS) {
      await pause();
      sliceStart = Date.now();
    }
  }
  return { left: left.subarray(0, frame), right: right.subarray(0, frame) };
}

/** The render tool's report for a Patch on the standard test signal. */
export async function measurePatch(module: WebAssembly.Module, patch: PatchJson, pause?: Pause): Promise<Measurement> {
  return analyze(await renderSignal(module, patch, signalFor(patch), pause));
}

export function analyze(audio: Stereo, sampleRate = SAMPLE_RATE): Measurement {
  let nonFinite = 0;
  const finite = (a: Float32Array) => {
    let out = a;
    for (let i = 0; i < a.length; i++) {
      if (!Number.isFinite(a[i]!)) {
        if (out === a) out = a.slice();
        out[i] = 0;
        nonFinite++;
      }
    }
    return out;
  };
  const clean = { left: finite(audio.left), right: finite(audio.right) };
  const lufs = integratedLoudness(clean, sampleRate);
  const peak = truePeakDbtp(clean);
  return { lufs: Number.isFinite(lufs) ? lufs : null, truePeakDbtp: Number.isFinite(peak) ? peak : null, nonFinite };
}

// ---- BS.1770-4 (loudness.h) -----------------------------------------------------------------------------------------------

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  z1: number;
  z2: number;
}

const kShelf = (fs: number): Biquad => {
  const f0 = 1681.974450955533;
  const g = 3.999843853973347;
  const q = 0.7071752369554196;
  const k = Math.tan((Math.PI * f0) / fs);
  const vh = Math.pow(10, g / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a0 = 1 + k / q + k * k;
  return { b0: (vh + (vb * k) / q + k * k) / a0, b1: (2 * (k * k - vh)) / a0, b2: (vh - (vb * k) / q + k * k) / a0, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0, z1: 0, z2: 0 };
};

const kHighPass = (fs: number): Biquad => {
  const f0 = 38.13547087602444;
  const q = 0.5003270373238773;
  const k = Math.tan((Math.PI * f0) / fs);
  const a0 = 1 + k / q + k * k;
  return { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0, z1: 0, z2: 0 };
};

/** Transposed direct form II, in double precision like the render tool. */
const run = (f: Biquad, x: number): number => {
  const y = f.b0 * x + f.z1;
  f.z1 = f.b1 * x - f.a1 * y + f.z2;
  f.z2 = f.b2 * x - f.a2 * y;
  return y;
};

const blockLoudness = (meanSquareSum: number): number => -0.691 + 10 * Math.log10(meanSquareSum);

/** Integrated loudness in LUFS of a stereo signal; -Infinity when nothing can be measured. */
export function integratedLoudness(audio: Stereo, sampleRate = SAMPLE_RATE): number {
  const frames = Math.min(audio.left.length, audio.right.length);
  const block = Math.round(0.4 * sampleRate);
  const step = Math.round(0.1 * sampleRate);
  if (frames === 0 || frames < block) return -Infinity;
  const prefix = new Float64Array(frames + 1);
  const shelfL = kShelf(sampleRate);
  const shelfR = kShelf(sampleRate);
  const hpL = kHighPass(sampleRate);
  const hpR = kHighPass(sampleRate);
  for (let i = 0; i < frames; i++) {
    const l = run(hpL, run(shelfL, audio.left[i]!));
    const r = run(hpR, run(shelfR, audio.right[i]!));
    prefix[i + 1] = prefix[i]! + l * l + r * r;
  }
  const power: number[] = [];
  for (let start = 0; start + block <= frames; start += step) power.push((prefix[start + block]! - prefix[start]!) / block);
  const gated = (threshold: number): { mean: number; n: number } => {
    let sum = 0;
    let n = 0;
    for (const p of power) if (p > 0 && blockLoudness(p) > threshold) (sum += p), n++;
    return { mean: n > 0 ? sum / n : 0, n };
  };
  const absolute = gated(-70);
  if (absolute.n === 0) return -Infinity;
  const relative = gated(blockLoudness(absolute.mean) - 10);
  return relative.n === 0 ? -Infinity : blockLoudness(relative.mean);
}

const PHASES = 4;
const TAPS_PER_PHASE = 12;
const TAPS = PHASES * TAPS_PER_PHASE;
const CENTRE = TAPS / 2;

const truePeakTaps: number[] = (() => {
  const bessel0 = (x: number) => {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 40; k++) {
      term *= (x / (2 * k)) * (x / (2 * k));
      sum += term;
    }
    return sum;
  };
  const beta = 8;
  const h: number[] = [];
  for (let n = 0; n < TAPS; n++) {
    const x = (n - CENTRE) / PHASES;
    const sinc = Math.abs(x) < 1e-12 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const r = (n - CENTRE) / CENTRE;
    h.push((sinc * bessel0(beta * Math.sqrt(1 - r * r))) / bessel0(beta));
  }
  for (let p = 1; p < PHASES; p++) {
    let sum = 0;
    for (let j = 0; j < TAPS_PER_PHASE; j++) sum += h[j * PHASES + p]!;
    for (let j = 0; j < TAPS_PER_PHASE; j++) h[j * PHASES + p]! /= sum;
  }
  for (let j = 0; j < TAPS_PER_PHASE; j++) if (j * PHASES !== CENTRE) h[j * PHASES] = 0;
  h[CENTRE] = 1;
  return h;
})();

/** True peak in dBTP over both channels (4x oversampling); -Infinity for digital silence. */
export function truePeakDbtp(audio: Stereo): number {
  let peak = 0;
  for (const x of [audio.left, audio.right]) {
    const frames = x.length;
    for (let i = 0; i < frames + TAPS_PER_PHASE - 1; i++) {
      for (let p = 0; p < PHASES; p++) {
        let acc = 0;
        for (let j = 0; j < TAPS_PER_PHASE; j++) {
          if (i < j || i - j >= frames) continue;
          acc += truePeakTaps[j * PHASES + p]! * x[i - j]!;
        }
        peak = Math.max(peak, Math.abs(acc));
      }
    }
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}
