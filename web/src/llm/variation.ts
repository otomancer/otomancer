// One Variation: stream the answer, count progress, and only when the stream is complete map it to the Patch JSON and
// validate it on the LLM path. Nothing partial is ever applied. The call's own limits live here (the runaway abort and
// the two time limits); retries, fan-out and the schema fallback wrap it in `call.ts` and `state/generation.ts`.
import { definition, llmToPatch } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, LlmErrorKind, LlmRequest, Usage } from './adapter.ts';
import { createProgressParser } from './parser.ts';
import type { Progress } from './parser.ts';
import { restoreUndeclared } from './refine.ts';
import { validatePatch } from '../validation/validate.ts';
import type { Correction } from '../validation/validate.ts';

/** Why a Variation failed: the adapter's typed errors plus what the answer itself can be wrong about. */
export type FailureClass = LlmErrorKind | 'invalid_json' | 'max_tokens' | 'refusal' | 'runaway';

/** [Generation contract v1, Failure handling](../../../docs/generation-contract.md#failure-handling). */
export interface Limits {
  /** No first token (answer text or `activity`) within this time fails the call as `timeout`. */
  readonly firstTokenMs: number;
  /** The whole call, from start to the final event. */
  readonly totalMs: number;
}
export const LIMITS: Limits = { firstTokenMs: 15_000, totalMs: 60_000 };
/** More than this many consecutive whitespace characters outside a JSON string abort the call as a runaway. */
export const RUNAWAY_WHITESPACE = 64;

export interface VariationInput {
  readonly adapter: Adapter;
  readonly request: LlmRequest;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: Progress) => void;
  readonly now?: () => number;
  readonly limits?: Limits;
  /** A Refinement: the answer carries `changesMacros` / `changesPattern`, and `base` is the Patch that was sent. */
  readonly refinement?: { readonly base: PatchJson };
}

export type VariationResult =
  | { readonly ok: true; readonly patch: PatchJson; readonly explanation: string; readonly imageReading?: string; readonly report: readonly Correction[]; readonly changesMacros?: boolean; readonly changesPattern?: boolean; readonly usage: Usage; readonly latencyMs: number }
  | { readonly ok: false; readonly failure: FailureClass; readonly message?: string; readonly providerText?: string; readonly passing?: boolean; readonly retryAfterMs?: number; readonly usage: Usage; readonly latencyMs: number };

/** A model asked for plain JSON may still wrap it in a Markdown code fence. */
const unfenced = (text: string): string => /^\s*```(?:json)?[ \t]*\n([\s\S]*?)\n?```\s*$/.exec(text)?.[1] ?? text;

/** An abort (Cancel) is thrown through, not reported as a failure. */
export async function runVariation(input: VariationInput): Promise<VariationResult> {
  const { adapter, request, signal } = input;
  const now = input.now ?? (() => Date.now());
  const started = now();
  const parser = createProgressParser();
  let usage = NO_USAGE;
  let stop: 'end' | 'max_tokens' | 'refusal' | null = null;
  const limits = input.limits ?? LIMITS;
  // The call runs on its own signal, so a limit can abort it without looking like a Cancel.
  const own = new AbortController();
  let limit: 'timeout' | 'runaway' | null = null;
  const abortFor = (why: 'timeout' | 'runaway') => {
    limit ??= why;
    own.abort();
  };
  const onCancel = () => own.abort(signal.reason);
  if (signal.aborted) onCancel();
  else signal.addEventListener('abort', onCancel, { once: true });
  let firstToken: ReturnType<typeof setTimeout> | undefined = setTimeout(() => abortFor('timeout'), limits.firstTokenMs);
  const total = setTimeout(() => abortFor('timeout'), limits.totalMs);
  const failed = (failure: FailureClass, message?: string, retryAfterMs?: number, providerText?: string): VariationResult => ({ ok: false, failure, ...(message !== undefined ? { message } : {}), ...(providerText !== undefined ? { providerText } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}), usage, latencyMs: now() - started });

  try {
    for await (const event of adapter.generate(request, own.signal)) {
      if (event.type !== 'done') {
        // Thinking counts as a first token; only the total limit bounds it.
        clearTimeout(firstToken);
        firstToken = undefined;
      }
      if (event.type === 'text') {
        const progress = parser.push(event.text);
        input.onProgress?.(progress);
        if (parser.longestWhitespaceRun > RUNAWAY_WHITESPACE) {
          abortFor('runaway');
          break;
        }
      } else if (event.type === 'done') {
        usage = event.usage;
        stop = event.stopReason;
      }
    }
    if (limit !== null) return failed(limit);
  } catch (e) {
    if (signal.aborted) throw e;
    if (limit !== null) return failed(limit);
    if (e instanceof LlmError) return { ...failed(e.kind, e.message, e.retryAfterMs, e.providerText), ...(e.passing ? { passing: true } : {}) };
    throw e;
  } finally {
    clearTimeout(firstToken);
    clearTimeout(total);
    signal.removeEventListener('abort', onCancel);
  }
  if (stop === 'refusal') return failed('refusal');
  if (stop === 'max_tokens') return failed('max_tokens');

  let answer: unknown;
  try {
    answer = JSON.parse(unfenced(parser.text));
  } catch (e) {
    return failed('invalid_json', (e as Error).message);
  }
  const reasons = (errors: readonly { path: string; reason: string }[]) => errors.map((x) => `${x.path}: ${x.reason}`).join('; ');
  const refinement = input.refinement;
  const mapped = llmToPatch(definition, answer, adapter.shape, { refinement: refinement !== undefined, image: request.image !== undefined });
  if (!mapped.ok) return failed('invalid_json', reasons(mapped.errors));
  // Refinement: keep the live Macro positions, and undo Macro and Pattern changes that were not declared.
  const kept = refinement ? restoreUndeclared(refinement.base, mapped.patch, { changesMacros: mapped.changesMacros === true, changesPattern: mapped.changesPattern === true }) : null;
  const validated = validatePatch(definition, kept ? kept.patch : mapped.patch, 'llm');
  if (!validated.ok) return failed('invalid_json', reasons(validated.errors));
  return {
    ok: true,
    patch: validated.patch,
    explanation: mapped.explanation,
    ...(mapped.imageReading !== undefined ? { imageReading: mapped.imageReading } : {}),
    report: kept ? [...validated.report, ...kept.restored] : validated.report,
    ...(mapped.changesMacros !== undefined ? { changesMacros: mapped.changesMacros, changesPattern: mapped.changesPattern } : {}),
    usage,
    latencyMs: now() - started,
  };
}
