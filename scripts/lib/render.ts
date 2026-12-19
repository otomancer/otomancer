// Shared by the render tool scripts: finds the native `llm_render`, runs it on a Patch and collects the Patches to check.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { definition, encodePatchJson, initPatch } from '../../schema/src/index.ts';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const nativeRender = join(root, 'build/core/llm_render');
export const wasmPath = join(root, 'build/wasm/llm_synth_core.wasm');

/** The loudness reference of the factory ([Factory Patches, Loudness reference](../../docs/factory-patches.md#loudness-reference)). */
export const LOUDNESS_TARGET_LUFS = -18;
export const LOUDNESS_TOLERANCE_LU = 1;

export interface RenderReport {
  lufs: number | null;
  truePeakDbtp: number | null;
  nonSilent: boolean;
  nonFinite: number;
  seconds: number;
  frames: number;
  sampleRate: number;
  seed: number;
  passed?: boolean;
  failures?: string[];
}

export interface NativeResult {
  status: number;
  stdout: string;
  stderr: string;
  report?: RenderReport;
}

/** Runs the native render CLI on a Patch (any JSON object in the Patch container shape; omitted keys are defaults). */
export function runNative(patch: unknown, args: string[] = []): NativeResult {
  if (!existsSync(nativeRender)) throw new Error(`${nativeRender} is missing: run "pnpm test:core" (or build the core) first`);
  const dir = mkdtempSync(join(tmpdir(), 'llm-render-'));
  try {
    const blobPath = join(dir, 'patch.bin');
    writeFileSync(blobPath, new Uint8Array(encodePatchJson(definition, patch)));
    const r = spawnSync(nativeRender, ['--patch-blob', blobPath, ...args], { encoding: 'utf8' });
    let report: RenderReport | undefined;
    try {
      report = JSON.parse(r.stdout) as RenderReport;
    } catch {
      /* usage error: no report */
    }
    return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr, report };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface NamedPatch {
  name: string;
  patch: unknown;
}

const jsonFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => join(dir, f)) : [];

/** A file in the "Patch with provenance" shape has its `patch` unwrapped; a bare Patch is returned as is. */
export function unwrapPatch(json: unknown): unknown {
  return (json as { patch?: unknown }).patch ?? json;
}

export const defaultPatchDirs = [join(root, 'core/tests/patches'), join(root, 'content/factory')];

/**
 * Every Patch the render checks and the parity test cover:
 *  - Init, generated from the schema definition;
 *  - the fixtures in core/tests/patches/*.json (core/tests/patches/negative/ is for tests that expect failure);
 *  - the factory Patches in content/factory/*.json once they exist (ticket 09); a missing directory is fine.
 * Throws when no Patch file is found in any directory: a checker that covers only Init has lost its inputs.
 */
export function checkedPatches(dirs: string[] = defaultPatchDirs): NamedPatch[] {
  const patches: NamedPatch[] = [{ name: 'init', patch: initPatch(definition) }];
  for (const dir of dirs) {
    for (const file of jsonFiles(dir)) {
      const name = `${basename(dir) === 'factory' ? 'factory' : 'fixture'}:${basename(file, '.json')}`;
      patches.push({ name, patch: unwrapPatch(JSON.parse(readFileSync(file, 'utf8'))) });
    }
  }
  if (patches.length === 1) throw new Error(`no Patch file found in ${dirs.join(', ')}: the render checks would cover only Init`);
  return patches;
}
