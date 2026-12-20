// What a run directory holds (docs/testing.md, Run directory). `run.json` is `RunInfo`; `results.json` is
// `{ prompts: PromptResult[] }`; `records.json` is the app's `GenerationRecord[]`; `metrics.json` is `Metrics`.
import type { Usage } from '../../web/src/llm/adapter.ts';
import type { FailureClass } from '../../web/src/llm/variation.ts';
import type { Correction } from '../../web/src/validation/validate.ts';
import type { LanguageCheck } from './language.ts';
import type { Category } from './promptSet.ts';

/** USD per million tokens. */
export interface Price {
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
}

export interface RunInfo {
  readonly runFormat: 1;
  readonly identity: {
    readonly promptSetVersion: number;
    readonly contractVersion: string;
    readonly schemaVersion: number;
    readonly provider: string;
    readonly model: string;
    readonly effort: string;
  };
  /** Every call was forced into unconstrained JSON mode. */
  readonly unconstrained: boolean;
  /** Only some of the Prompt set was asked for. */
  readonly partial: boolean;
  /** `factory`: run 0, the 20 Prompts of the factory batch instead of the Prompt set. It is judged against no bar. */
  readonly batch?: 'factory';
  readonly noiseFloor: boolean;
  readonly price: Price | null;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly complete: boolean;
}

/** The app's level correction on a Variation (a `levelled` entry of its validation report); `render` is of the corrected Patch. */
export interface LevelChange {
  /** The loudness the model's own Patch rendered at, and the one of the corrected Patch, by the app's measurement. */
  readonly lufsBefore: number;
  readonly lufsAfter: number;
  /** `voice.level` in dB. */
  readonly levelBefore: number;
  readonly levelAfter: number;
}

export interface RenderResult {
  /** `null` is -infinity (nothing to measure). */
  readonly lufs: number | null;
  readonly truePeakDbtp: number | null;
  readonly nonFinite: number;
  readonly checks: { readonly nonSilent: boolean; readonly noClipping: boolean; readonly noNaN: boolean; readonly inWindow: boolean };
}

interface VariationBase {
  /** 1-4, in direction order. */
  readonly variation: number;
  readonly direction: string;
  /** The class of every attempt that failed, the retried ones included. */
  readonly attemptFailures: readonly FailureClass[];
  readonly retries: number;
  readonly unconstrained: boolean;
  /** The kind of each validation-report entry, the level correction apart (it is `level` of an ok Variation). */
  readonly corrections: readonly Correction['kind'][];
  readonly usage: Usage;
  readonly latencyMs: number;
  readonly costEstimate: number | null;
}

export type VariationMetrics = VariationBase &
  (
    | { readonly outcome: 'failed'; readonly failure: FailureClass }
    /** `id` names `patches/<id>.json` and `renders/<id>.wav`. */
    | { readonly outcome: 'ok'; readonly id: string; readonly render: RenderResult; readonly level: LevelChange | null; readonly language: LanguageCheck }
  );

export interface PromptResult {
  /** Also the id of its Generation record. */
  readonly id: string;
  readonly category: Category;
  readonly language: string;
  readonly text: string;
  readonly variations: readonly VariationMetrics[];
  /** The repeat of Variation 1, for the noise floor: not part of the Generation. */
  readonly repeat: { readonly ok: boolean; readonly usage: Usage; readonly costEstimate: number | null } | null;
  readonly distinctness: {
    readonly meanPairwise: number | null;
    /** Direction id -> distance from Variation 1. */
    readonly fromFirst: Readonly<Record<string, number>>;
    readonly noise: number | null;
  };
}
