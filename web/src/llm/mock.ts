// The mock adapter, for CI: a scripted stream, so every path above the adapters is tested with no network and no key.
// The script says what the "provider" does, step by step.
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, LlmErrorKind, LlmEvent, StopReason, Usage } from './adapter.ts';
import type { LlmShape } from '@otomancer/schema';

export type MockStep =
  /** A text delta. */
  | { readonly text: string }
  /** Thinking: the model has started, with no text yet. */
  | { readonly activity: true }
  /** Waits (aborting cleanly if the signal fires). */
  | { readonly wait: number }
  /** Fails the call with a typed error. */
  | { readonly error: LlmErrorKind; readonly retryAfterMs?: number }
  /** The final event. A script without one ends the stream with `end` and no usage. */
  | { readonly done: StopReason; readonly usage?: Usage };

export interface MockAdapter extends Adapter {
  /** The requests received, in order. */
  readonly requests: readonly Parameters<Adapter['generate']>[0][];
}

const abortError = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('Aborted', 'AbortError');

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** `scripts` is used one per call, in order; the last one repeats. */
export function createMockAdapter(scripts: readonly (readonly MockStep[])[], shape: LlmShape = 'arrays'): MockAdapter {
  const requests: Parameters<Adapter['generate']>[0][] = [];
  return {
    shape,
    capabilities: { rangesEnforced: true, images: true, caching: 'automatic', effortField: 'none', constrainedOutput: () => true },
    requests,
    async *generate(request, signal): AsyncGenerator<LlmEvent> {
      requests.push(request);
      const script = scripts[Math.min(requests.length - 1, scripts.length - 1)] ?? [];
      let finished = false;
      for (const step of script) {
        if (signal.aborted) throw abortError(signal);
        if ('text' in step) yield { type: 'text', text: step.text };
        else if ('activity' in step) yield { type: 'activity' };
        else if ('wait' in step) await sleep(step.wait, signal);
        else if ('error' in step) throw new LlmError(step.error, `mock ${step.error}`, step.retryAfterMs);
        else {
          finished = true;
          yield { type: 'done', stopReason: step.done, usage: step.usage ?? NO_USAGE };
        }
      }
      if (signal.aborted) throw abortError(signal);
      if (!finished) yield { type: 'done', stopReason: 'end', usage: NO_USAGE };
    },
  };
}

/** A script that streams `json` in chunks of `size` characters and ends normally. */
export function streamScript(json: string, options: { size?: number; usage?: Usage; waitBetween?: number } = {}): MockStep[] {
  const size = options.size ?? 40;
  const steps: MockStep[] = [];
  for (let i = 0; i < json.length; i += size) {
    steps.push({ text: json.slice(i, i + size) });
    if (options.waitBetween) steps.push({ wait: options.waitBetween });
  }
  steps.push({ done: 'end', ...(options.usage ? { usage: options.usage } : {}) });
  return steps;
}
