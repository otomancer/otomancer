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

/**
 * Every Patch the render checks and the parity test cover:
 *  - Init, generated from the schema definition;
 *  - the fixtures in core/tests/patches/*.json (core/tests/patches/negative/ is for tests that expect failure);
 *  - the factory Patches in content/factory/*.json once they exist (ticket 09). A file in the "Patch with
 *    provenance" shape has its `patch` unwrapped.
 */
export function checkedPatches(): NamedPatch[] {
  const patches: NamedPatch[] = [{ name: 'init', patch: initPatch(definition) }];
  const dirs = [join(root, 'core/tests/patches'), join(root, 'content/factory')];
  for (const dir of dirs) {
    for (const file of jsonFiles(dir)) {
      const json = JSON.parse(readFileSync(file, 'utf8')) as { patch?: unknown };
      const name = `${dir.endsWith('factory') ? 'factory' : 'fixture'}:${basename(file, '.json')}`;
      // The factory Init file is the same sound as the generated Init: it is rendered once, under its own name.
      patches.push({ name, patch: json.patch ?? json });
    }
  }
  return patches;
}
