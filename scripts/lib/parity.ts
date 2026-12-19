// Native <-> WASM parity: the same Patch, event script and sample rate rendered by the native core and by the WASM
// build run in Node (not in the worklet), compared as a residual relative to the signal (docs/testing.md).
import { readFileSync } from 'node:fs';
import { definition, encodePatchJson } from '../../schema/src/index.ts';
import { Core } from '../../web/src/engine/core.ts';
import { wasmPath } from './render.ts';

/** The limit of docs/testing.md, Native <-> WASM parity: `sinf`/`expf` differ between glibc and Emscripten. */
export const PARITY_LIMIT_DB = -80;

export interface Stereo {
  left: Float32Array;
  right: Float32Array;
}

/**
 * Energy of the difference relative to the energy of `reference`, in dB: 10 log10(sum (a-b)^2 / sum a^2) over both
 * channels. -Infinity when identical. Throws when the signals differ in length or the reference is silent, because a
 * residual relative to nothing proves nothing.
 */
export function residualDb(reference: Stereo, other: Stereo): number {
  if (reference.left.length !== other.left.length || reference.right.length !== other.right.length) {
    throw new Error(`renders differ in length: ${reference.left.length} vs ${other.left.length} frames`);
  }
  let signal = 0;
  let diff = 0;
  for (const channel of ['left', 'right'] as const) {
    const a = reference[channel];
    const b = other[channel];
    for (let i = 0; i < a.length; i++) {
      signal += a[i]! * a[i]!;
      const d = a[i]! - b[i]!;
      diff += d * d;
    }
  }
  if (signal === 0) throw new Error('the reference render is silent: the residual is meaningless');
  return 10 * Math.log10(diff / signal);
}

/**
 * The worst residual over consecutive windows of `windowFrames`, in dB: each window's difference energy relative to
 * the energy a window of the whole signal has on average, so a short divergence is not diluted by the rest of the
 * render (the aggregate `residualDb` would hide it). Same throwing rules as `residualDb`.
 */
export function worstWindowResidualDb(reference: Stereo, other: Stereo, windowFrames = 4096): number {
  residualDb(reference, other); // validates lengths and a non-silent reference
  const frames = reference.left.length;
  let signal = 0;
  for (const channel of ['left', 'right'] as const) for (const v of reference[channel]) signal += v * v;
  const perWindow = signal * (windowFrames / frames);
  let worst = 0;
  for (let start = 0; start < frames; start += windowFrames) {
    const end = Math.min(frames, start + windowFrames);
    let diff = 0;
    for (const channel of ['left', 'right'] as const) {
      for (let i = start; i < end; i++) {
        const d = reference[channel][i]! - other[channel][i]!;
        diff += d * d;
      }
    }
    worst = Math.max(worst, diff);
  }
  return 10 * Math.log10(worst / perWindow);
}

/** Reads the 32-bit float stereo WAV that `llm_render --out` writes. */
export function readWavFloat32(path: string): Stereo & { sampleRate: number } {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.readUInt16LE(20) !== 3 || b.readUInt16LE(22) !== 2 || b.readUInt16LE(34) !== 32) {
    throw new Error(`${path}: not a 32-bit float stereo WAV`);
  }
  const frames = b.readUInt32LE(40) / 8;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = b.readFloatLE(44 + i * 8);
    right[i] = b.readFloatLE(48 + i * 8);
  }
  return { left, right, sampleRate: b.readUInt32LE(24) };
}

export interface ResolvedScript {
  events: ResolvedEvent[];
  frames: number;
  block: number;
}

interface ResolvedEvent {
  frame: number;
  kind: 'on' | 'off' | 'play' | 'stop';
  note: number;
  velocity: number;
}

/**
 * Parses the resolved script `llm_render --write-script` writes: exact frames, `until @frames` = the render length
 * and `block N` = the frames per process call, so the block size has a single source, the native tool.
 */
export function parseResolvedScript(text: string): ResolvedScript {
  const events: ResolvedEvent[] = [];
  let frames = -1;
  let block = -1;
  for (const raw of text.split('\n')) {
    const t = raw.trim().split(/\s+/);
    if (t[0] === '') continue;
    if (t[0] === 'block') block = Number(t[1]);
    else if (t[0] === 'until' && t[1]?.startsWith('@')) frames = Number(t[1].slice(1));
    else if (t[0]?.startsWith('@') && (t[1] === 'on' || t[1] === 'off' || t[1] === 'play' || t[1] === 'stop')) {
      events.push({ frame: Number(t[0].slice(1)), kind: t[1], note: Number(t[2] ?? 0), velocity: Number(t[3] ?? 0) });
    } else throw new Error(`not a resolved script line: ${raw}`);
  }
  if (frames < 0) throw new Error('the resolved script has no "until @frames" line');
  if (!(block >= 1)) throw new Error('the resolved script has no "block N" line');
  return { events, frames, block };
}

let wasmModule: WebAssembly.Module | undefined;

/** Renders a resolved script with the WASM core, with the native tool's block splitting (the script's block size, split at events). */
export function renderWasm(patch: unknown, scriptText: string, sampleRate: number, seed = 0): Stereo {
  wasmModule ??= new WebAssembly.Module(readFileSync(wasmPath));
  const { events, frames, block } = parseResolvedScript(scriptText);
  const core = new Core(wasmModule, sampleRate);
  if (core.loadPatch(0, encodePatchJson(definition, patch)) !== 0) throw new Error('the WASM core rejected the Patch');
  core.seed(seed);
  core.allNotesOff();
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  let next = 0;
  for (let frame = 0; frame < frames; ) {
    while (next < events.length && events[next]!.frame <= frame) {
      const e = events[next++]!;
      if (e.kind === 'on') core.noteOn(e.note, e.velocity);
      else if (e.kind === 'off') core.noteOff(e.note);
      else core.transport(e.kind === 'play');
    }
    let n = Math.min(block, frames - frame);
    if (next < events.length) n = Math.min(n, events[next]!.frame - frame);
    core.process(left.subarray(frame, frame + n), right.subarray(frame, frame + n), n);
    frame += n;
  }
  return { left, right };
}
