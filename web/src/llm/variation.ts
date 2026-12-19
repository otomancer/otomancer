// One Variation: stream the answer, count progress, and only when the stream is complete map it to the Patch JSON and
// validate it on the LLM path. Nothing partial is ever applied. Retries, fan-out, timeouts and the runaway abort
// belong to ticket 21; this is the single-call path they will wrap.
import { definition, llmToPatch } from '@llm-synth/schema';
import type { PatchJson } from '@llm-synth/schema';
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, LlmErrorKind, LlmRequest, Usage } from './adapter.ts';
import { createProgressParser } from './parser.ts';
import type { Progress } from './parser.ts';
import { validatePatch } from '../validation/validate.ts';
import type { Correction } from '../validation/validate.ts';

/** Why a Variation failed: the adapter's typed errors plus what the answer itself can be wrong about. */
export type FailureClass = LlmErrorKind | 'invalid_json' | 'max_tokens' | 'refusal' | 'runaway';

export interface VariationInput {
  readonly adapter: Adapter;
  readonly request: LlmRequest;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: Progress) => void;
  readonly now?: () => number;
}

export type VariationResult =
  | { readonly ok: true; readonly patch: PatchJson; readonly explanation: string; readonly report: readonly Correction[]; readonly usage: Usage; readonly latencyMs: number }
  | { readonly ok: false; readonly failure: FailureClass; readonly message?: string; readonly usage: Usage; readonly latencyMs: number };

/** An abort (Cancel) is thrown through, not reported as a failure. */
export async function runVariation(input: VariationInput): Promise<VariationResult> {
  const { adapter, request, signal } = input;
  const now = input.now ?? (() => Date.now());
  const started = now();
  const parser = createProgressParser();
  let usage = NO_USAGE;
  let stop: 'end' | 'max_tokens' | 'refusal' | null = null;
  const failed = (failure: FailureClass, message?: string): VariationResult => ({ ok: false, failure, ...(message !== undefined ? { message } : {}), usage, latencyMs: now() - started });

  try {
    for await (const event of adapter.generate(request, signal)) {
      if (event.type === 'text') {
        const progress = parser.push(event.text);
        input.onProgress?.(progress);
      }
      else {
        usage = event.usage;
        stop = event.stopReason;
      }
    }
  } catch (e) {
    if (e instanceof LlmError) return failed(e.kind, e.message);
    throw e;
  }
  if (stop === 'refusal') return failed('refusal');
  if (stop === 'max_tokens') return failed('max_tokens');

  let answer: unknown;
  try {
    answer = JSON.parse(parser.text);
  } catch (e) {
    return failed('invalid_json', (e as Error).message);
  }
  const reasons = (errors: readonly { path: string; reason: string }[]) => errors.map((x) => `${x.path}: ${x.reason}`).join('; ');
  const mapped = llmToPatch(definition, answer, adapter.shape);
  if (!mapped.ok) return failed('invalid_json', reasons(mapped.errors));
  const validated = validatePatch(definition, mapped.patch, 'llm');
  if (!validated.ok) return failed('invalid_json', reasons(validated.errors));
  return { ok: true, patch: validated.patch, explanation: mapped.explanation, report: validated.report, usage, latencyMs: now() - started };
}
