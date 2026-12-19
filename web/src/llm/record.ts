// The Generation record ([Generation contract v1, Generation record](../../../docs/generation-contract.md#generation-record)):
// an archive of what was asked and what it cost. An `ok` Variation's Patch lives in its own Library entry; the record
// holds that entry's id. Never recorded: the raw model output, the system prompt text (`contractVersion` identifies it)
// and the API key.
import type { Usage } from './adapter.ts';
import type { FailureClass } from './variation.ts';
import type { Correction } from '../validation/validate.ts';

export interface VariationRecord {
  readonly direction: string;
  readonly outcome: { readonly kind: 'ok'; readonly entryId: string } | { readonly kind: 'failed'; readonly failure: FailureClass };
  readonly explanation?: string;
  readonly validationReport: readonly Correction[];
  /** Refinement only: what the LLM declared. */
  readonly changesMacros?: boolean;
  readonly changesPattern?: boolean;
  readonly usage: Usage;
  readonly latencyMs: number;
  readonly retries: number;
  /** The call ran in unconstrained JSON mode ([Schema-rejection fallback](../../../docs/generation-contract.md#schema-rejection-fallback)). */
  readonly unconstrained?: boolean;
  /** `null`: no price table is known for the model, so none is guessed. */
  readonly costEstimate: number | null;
}

export interface GenerationRecord {
  readonly id: string;
  readonly createdAt: number;
  readonly kind: 'new' | 'refinement';
  /** The Prompt (`new`) or the instruction (`refinement`). */
  readonly text: string;
  /** `refinement` only: the Library entry refined and its parent Generation, when it has them (an unsaved edit has neither). */
  readonly source?: { readonly entryId?: string; readonly generationId?: string };
  readonly provider: string;
  readonly model: string;
  readonly effort: string;
  readonly schemaVersion: number;
  readonly contractVersion: string;
  readonly variations: readonly VariationRecord[];
}
