// The app's level correction: `correctLevel` over the WASM core, measured one Patch at a time on the main thread in
// slices of a few milliseconds, so the page stays responsive and the audio (the AudioWorklet's own thread) is not
// touched. Each measurement has a time budget; a Patch that does not finish in it is shown as it is.
import type { PatchJson } from '@otomancer/schema';
import { correctLevel } from './level.ts';
import type { LevelResult } from './level.ts';
import { measurePatch } from './measure.ts';
import type { Measurement } from './measure.ts';

/**
 * The budget of one Patch's correction: two measurements (before, and after the change). Measured in Node on this core,
 * one measurement of a Pattern Patch (4 bars plus the tail, 0.8-1.1 M frames) takes about 0.7 s: 0.2-0.45 s to render,
 * 0.3 s for the BS.1770 and true-peak analysis, 55 ms to start the core. A Patch therefore takes about 1.5 s and the
 * slowest Pattern (48 BPM) about 2.5 s, against a median Variation latency of 10 s. The limit is a safety for a slow
 * computer, not the expected time.
 */
export const LEVEL_BUDGET_MS = 6000;

export interface MeterDeps {
  /** The compiled core; loaded on the first use. */
  readonly loadModule: () => Promise<WebAssembly.Module>;
  readonly budgetMs?: number;
  /** Test seam: the measurement itself. */
  readonly measure?: (module: WebAssembly.Module, patch: PatchJson, pause: () => Promise<void>) => Promise<Measurement>;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Returns the function `fanOut` takes as `levelling`. Patches queue, so each one has the whole budget to itself. */
export function createLevelling(deps: MeterDeps): (patch: PatchJson) => Promise<LevelResult> {
  let module: Promise<WebAssembly.Module> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const budget = deps.budgetMs ?? LEVEL_BUDGET_MS;
  const measure = deps.measure ?? measurePatch;

  const run = async (patch: PatchJson): Promise<LevelResult> => {
    const started = Date.now();
    const expired = () => Date.now() - started > budget;
    try {
      module ??= deps.loadModule();
      const compiled = await module;
      const pause = async () => {
        await yieldToEventLoop();
        if (expired()) throw new Error('the level measurement ran out of time');
      };
      const result = await correctLevel(patch, async (p) => {
        try {
          return await measure(compiled, p, pause);
        } catch {
          return null;
        }
      });
      return expired() ? { patch, correction: null } : result;
    } catch {
      module = null; // a failed load is tried again next time
      return { patch, correction: null };
    }
  };

  return (patch) => {
    const result = queue.then(() => run(patch));
    queue = result.catch(() => undefined);
    return result;
  };
}
