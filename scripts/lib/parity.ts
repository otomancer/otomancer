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

interface ResolvedEvent {
  frame: number;
  on: boolean;
  note: number;
  velocity: number;
}

/** Parses the resolved script `llm_render --write-script` writes: exact frames, and `until @frames` = the render length. */
export function parseResolvedScript(text: string): { events: ResolvedEvent[]; frames: number } {
  const events: ResolvedEvent[] = [];
  let frames = -1;
  for (const raw of text.split('\n')) {
    const t = raw.trim().split(/\s+/);
    if (t[0] === '') continue;
    if (t[0] === 'until' && t[1]?.startsWith('@')) frames = Number(t[1].slice(1));
    else if (t[0]?.startsWith('@') && (t[1] === 'on' || t[1] === 'off')) {
      events.push({ frame: Number(t[0].slice(1)), on: t[1] === 'on', note: Number(t[2]), velocity: Number(t[3] ?? 0) });
    } else throw new Error(`not a resolved script line: ${raw}`);
  }
  if (frames < 0) throw new Error('the resolved script has no "until @frames" line');
  return { events, frames };
}

let wasmModule: WebAssembly.Module | undefined;

/** Renders a resolved script with the WASM core, with the same block splitting as the native tool (128 frames, split at events). */
export function renderWasm(patch: unknown, scriptText: string, sampleRate: number): Stereo {
  wasmModule ??= new WebAssembly.Module(readFileSync(wasmPath));
  const { events, frames } = parseResolvedScript(scriptText);
  const core = new Core(wasmModule, sampleRate);
  if (core.loadPatch(0, encodePatchJson(definition, patch)) !== 0) throw new Error('the WASM core rejected the Patch');
  core.allNotesOff();
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const block = 128;
  let next = 0;
  for (let frame = 0; frame < frames; ) {
    while (next < events.length && events[next]!.frame <= frame) {
      const e = events[next++]!;
      if (e.on) core.noteOn(e.note, e.velocity);
      else core.noteOff(e.note);
    }
    let n = Math.min(block, frames - frame);
    if (next < events.length) n = Math.min(n, events[next]!.frame - frame);
    core.process(left.subarray(frame, frame + n), right.subarray(frame, frame + n), n);
    frame += n;
  }
  return { left, right };
}
