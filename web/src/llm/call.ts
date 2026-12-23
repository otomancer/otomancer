// One Variation call with its policy ([Generation contract v1, Failure handling](../../../docs/generation-contract.md#failure-handling)):
// the automatic retry and the schema-rejection fallback wrapped around `runVariation`.
//
// - Retried once: invalid JSON, runaway, `max_tokens`, refusal, timeout, network error, rate limit (after retry-after).
// - Not retried: `auth`, `schema_rejected` and `image_rejected` (the model takes no image; no fallback either).
// - A rejected schema is not a failure yet: the call is made again in unconstrained JSON mode (free, not the retry) and
//   the caller is told so it can remember the model. A rejection in that mode too is final.
import { NO_USAGE } from './adapter.ts';
import type { PatchJson } from '@otomancer/schema';
import type { Adapter, LlmRequest, Usage } from './adapter.ts';
import { runVariation } from './variation.ts';
import type { FailureClass, Limits, VariationResult } from './variation.ts';
import type { Progress } from './parser.ts';

export type CallResult = VariationResult & {
  /** Automatic retries used (0 or 1). */
  readonly retries: number;
  /** The call ended up in unconstrained JSON mode. */
  readonly unconstrained: boolean;
};

export interface CallInput {
  readonly adapter: Adapter;
  readonly makeRequest: (unconstrained: boolean) => LlmRequest;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: Progress) => void;
  /** Start in unconstrained mode (a remembered model, or the debug flag). */
  readonly unconstrained?: boolean;
  /** The schema was rejected and the call switched to unconstrained mode. `lasting`: worth remembering for the model. */
  readonly onFallback?: (lasting: boolean) => void;
  readonly limits?: Limits;
  /** Every attempt as it ends, including one that is then retried or falls back (the evaluation counts them). */
  readonly onAttempt?: (result: VariationResult) => void;
  /** A Refinement: see `VariationInput.refinement`. */
  readonly refinement?: { readonly base: PatchJson };
  /** Waits `ms`, throwing the platform's `AbortError` when `signal` fires. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const RETRIED: ReadonlySet<FailureClass> = new Set(['invalid_json', 'runaway', 'max_tokens', 'refusal', 'timeout', 'network', 'rate_limit']);
const DEFAULT_RETRY_WAIT_MS = 1000;
export const MAX_RETRY_WAIT_MS = 30_000;

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** An abort (Cancel) is thrown through, as in `runVariation`. */
export async function runCall(input: CallInput): Promise<CallResult> {
  const sleep = input.sleep ?? sleepFor;
  let unconstrained = input.unconstrained === true;
  let retries = 0;
  const started = Date.now();
  let usage: Usage = NO_USAGE;
  for (;;) {
    const result = await runVariation({
      adapter: input.adapter,
      request: input.makeRequest(unconstrained),
      signal: input.signal,
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      ...(input.limits ? { limits: input.limits } : {}),
      ...(input.refinement ? { refinement: input.refinement } : {}),
    });
    input.onAttempt?.(result);
    // Every attempt costs tokens, so the record's usage is the sum, like `latencyMs` which spans all attempts.
    usage = { inputTokens: usage.inputTokens + result.usage.inputTokens, cachedInputTokens: usage.cachedInputTokens + result.usage.cachedInputTokens, outputTokens: usage.outputTokens + result.usage.outputTokens };
    const done = (): CallResult => ({ ...result, usage, latencyMs: Date.now() - started, retries, unconstrained });
    if (result.ok) return done();
    if (result.failure === 'schema_rejected' && !unconstrained) {
      unconstrained = true;
      input.onFallback?.(!result.passing);
      continue;
    }
    if (!RETRIED.has(result.failure) || retries >= 1) return done();
    retries++;
    if (result.failure === 'rate_limit') await sleep(Math.min(result.retryAfterMs ?? DEFAULT_RETRY_WAIT_MS, MAX_RETRY_WAIT_MS), input.signal);
  }
}
