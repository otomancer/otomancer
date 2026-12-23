// The fan-out of a Generation ([Generation contract v1, Variations](../../../docs/generation-contract.md#variations)):
// one independent call per Variation, in parallel, each in its own direction, with the retry and fallback policy of
// `call.ts`. Shared by the app (`state/generation.ts`) and the evaluation harness, so that what is measured is what
// ships. Each result is handed over as it arrives.
import type { PatchJson } from '@otomancer/schema';
import type { LevelResult } from '../loudness/level.ts';
import type { Adapter, LlmRequest } from './adapter.ts';
import { runCall } from './call.ts';
import type { CallResult } from './call.ts';
import { DIRECTIONS, composeRequest } from './compose.ts';
import type { RefinementInput } from './compose.ts';
import type { Progress } from './parser.ts';
import type { Limits, VariationResult } from './variation.ts';

export interface FanOutInput {
  readonly adapter: Adapter;
  readonly model: string;
  /** The Prompt, or the instruction when `refinement` is given. */
  readonly text: string;
  /** The Patch being refined, as sent. */
  readonly refinement?: RefinementInput;
  readonly effort?: LlmRequest['effort'];
  /** A Reference image for a new sound; `text` may then be empty. */
  readonly image?: NonNullable<LlmRequest['image']>;
  /** The UI language's name in English, for an image with no Prompt. */
  readonly uiLanguage?: string;
  /** Start in unconstrained JSON mode (a remembered model, or the debug flag). */
  readonly unconstrained?: boolean;
  readonly signal: AbortSignal;
  readonly onProgress?: (index: number, progress: Progress) => void;
  /** See `CallInput.onFallback`. */
  readonly onFallback?: (index: number, lasting: boolean) => void;
  /** See `CallInput.onAttempt`. */
  readonly onAttempt?: (index: number, result: VariationResult) => void;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly limits?: Limits;
  /**
   * The level correction ([Test and evaluation strategy, Loudness window](../../../docs/testing.md#loudness-window-where-it-is-enforced)),
   * applied to every Variation that succeeded, a Refinement's too. It must not throw: a measurement that fails leaves the Patch as it is.
   */
  readonly levelling?: (patch: PatchJson) => Promise<LevelResult>;
}

/**
 * Runs the Variations at `indices` (0-3, which is also the direction). `settle` gets each one's result, or `null` when
 * it was cancelled; the promise resolves once all have been settled.
 */
export async function fanOut(input: FanOutInput, indices: readonly number[], settle: (index: number, result: CallResult | null) => Promise<void> | void): Promise<void> {
  const { adapter, model, text, refinement, effort, signal } = input;
  const { image } = input;
  // Never dropped silently: an adapter that places no image would send a text-only request.
  if (image !== undefined && !adapter.capabilities.images) throw new Error('This adapter does not take images');
  const unconstrained = input.unconstrained === true || !adapter.capabilities.constrainedOutput(model);
  await Promise.all(
    indices.map(async (index) => {
      let result: CallResult;
      try {
        result = await runCall({
          adapter,
          makeRequest: (free) => composeRequest({ shape: adapter.shape, model, prompt: text, direction: DIRECTIONS[index]!, unconstrained: free, ...(image ? { image, ...(input.uiLanguage ? { uiLanguage: input.uiLanguage } : {}) } : {}), ...(effort ? { effort } : {}), ...(refinement ? { refinement } : {}) }),
          ...(refinement ? { refinement: { base: refinement.patch } } : {}),
          signal,
          unconstrained,
          onProgress: (progress) => input.onProgress?.(index, progress),
          onFallback: (lasting) => input.onFallback?.(index, lasting),
          onAttempt: (attempt) => input.onAttempt?.(index, attempt),
          ...(input.sleep ? { sleep: input.sleep } : {}),
          ...(input.limits ? { limits: input.limits } : {}),
        });
      } catch (e) {
        if ((e as Error).name !== 'AbortError') throw e;
        return settle(index, null);
      }
      if (result.ok && input.levelling) {
        if (signal.aborted) return settle(index, null);
        const levelled = await input.levelling(result.patch);
        if (signal.aborted) return settle(index, null);
        if (levelled.correction !== null) result = { ...result, patch: levelled.patch, report: [...result.report, levelled.correction] };
      }
      return settle(index, result);
    }),
  );
}
