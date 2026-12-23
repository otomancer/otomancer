// The Generation record ([Generation contract v1, Generation record](../../../docs/generation-contract.md#generation-record)):
// an archive of what was asked and what it cost. An `ok` Variation's Patch lives in its own Library entry; the record
// holds that entry's id. Never recorded: the raw model output, the system prompt text (`contractVersion` identifies it)
// and the API key.
import { definition } from '@otomancer/schema';
import type { Usage } from './adapter.ts';
import type { CallResult } from './call.ts';
import { CONTRACT_VERSION, DIRECTIONS } from './compose.ts';
import type { RefineSource } from './refine.ts';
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
  /** Present only when the Generation had a Reference image. The record holds no image here. */
  readonly imageContractVersion?: string;
  /** Present only for a Generation made from an image: one JPEG (base64, long side 256 px), kept once for all Variations. `text` may be empty. */
  readonly thumbnail?: string;
  readonly variations: readonly VariationRecord[];
}

/** The record of the Variation at `index`. `entryId` names where an `ok` Patch was put; a failed one has none. */
export function variationRecord(index: number, result: CallResult, entryId: string | null, costEstimate: number | null = null): VariationRecord {
  const direction = DIRECTIONS[index]!.id;
  const spent = { usage: result.usage, latencyMs: result.latencyMs, retries: result.retries, costEstimate, ...(result.unconstrained ? { unconstrained: true } : {}) };
  if (!result.ok) return { direction, outcome: { kind: 'failed', failure: result.failure }, validationReport: [], ...spent };
  return {
    direction,
    outcome: { kind: 'ok', entryId: entryId! },
    explanation: result.explanation,
    validationReport: result.report,
    ...(result.changesMacros !== undefined ? { changesMacros: result.changesMacros, changesPattern: result.changesPattern === true } : {}),
    ...spent,
  };
}

export interface GenerationInput {
  readonly id: string;
  readonly createdAt: number;
  /** The Prompt, or the instruction of a Refinement. */
  readonly text: string;
  /** The Patch refined; `null` for a new Generation. */
  readonly source: RefineSource | null;
  readonly provider: string;
  readonly model: string;
  readonly effort: string;
  /** Set for a Generation made from an image. */
  readonly imageContractVersion?: string;
  readonly thumbnail?: string;
  /** In direction order; a Variation that never settled (cancelled) is `undefined`. */
  readonly variations: readonly (VariationRecord | undefined)[];
}

export function generationRecord({ id, createdAt, text, source, provider, model, effort, imageContractVersion, thumbnail, variations }: GenerationInput): GenerationRecord {
  const entryId = source?.entryId;
  const generationId = source?.provenance.links?.generation;
  return {
    id,
    createdAt,
    kind: source ? 'refinement' : 'new',
    text,
    ...(entryId || generationId ? { source: { ...(entryId ? { entryId } : {}), ...(generationId ? { generationId } : {}) } } : {}),
    provider,
    model,
    effort,
    schemaVersion: definition.schemaVersion,
    contractVersion: CONTRACT_VERSION,
    ...(imageContractVersion !== undefined ? { imageContractVersion } : {}),
    ...(thumbnail !== undefined ? { thumbnail } : {}),
    variations: variations.filter((r): r is VariationRecord => r !== undefined),
  };
}
