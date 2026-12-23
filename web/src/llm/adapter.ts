// The adapter interface of the `llm` module ([Generation contract v1, Provider adapters](../../../docs/generation-contract.md#provider-adapters)).
// An adapter is thin: HTTP and auth, the provider's schema dialect, its streaming protocol, cache markers, and the
// mapping of stop reasons and errors. Everything else (composition, fan-out, parsing, validation) is shared code above.
import type { LlmShape } from '@otomancer/schema';

export interface AdapterConfig {
  /** The API root, for example `https://api.openai.com/v1`. */
  readonly baseUrl: string;
  /** Sent in a header, never in the URL or the body. Optional for local runtimes. */
  readonly apiKey?: string;
}

/** One Variation's request, provider-neutral. The prefix (`system`, `examples`) is stable; `user` is the variable part. */
export interface LlmRequest {
  readonly model: string;
  readonly effort: 'low' | 'medium' | 'high';
  readonly system: string;
  /** Few-shot pairs, oldest first. Part of the cached prefix. */
  readonly examples: readonly { readonly user: string; readonly assistant: string }[];
  readonly user: string;
  /**
   * A Reference image for the final user message ([Reference image, Adapters](../../../docs/reference-image.md#adapters)):
   * the prepared JPEG as raw base64, with no `data:` prefix, so each adapter builds its own block. Only an adapter whose
   * `capabilities.images` is true may be given one.
   */
  readonly image?: { readonly mediaType: 'image/jpeg'; readonly data: string };
  /** The LLM-facing JSON Schema for the adapter's shape. */
  readonly schema: Readonly<Record<string, unknown>>;
  readonly schemaName: string;
  /**
   * The provider rejected the schema for this model ([Schema-rejection fallback](../../../docs/generation-contract.md#schema-rejection-fallback)):
   * the adapter asks for plain JSON and leaves `schema` out of the provider's structured-output field. The schema rides in
   * `system` instead, and `validation` runs afterwards.
   */
  readonly unconstrained: boolean;
  readonly maxOutputTokens: number;
  /** Identifies the shared prefix, so the provider can route repeat calls to the same cache. */
  readonly cacheKey: string;
}

export interface Usage {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}

export type StopReason = 'end' | 'max_tokens' | 'refusal';

export type LlmEvent =
  | { readonly type: 'text'; readonly text: string }
  /** The model has started on something that is not the answer (thinking): it satisfies the first-token limit. */
  | { readonly type: 'activity' }
  | { readonly type: 'done'; readonly stopReason: StopReason; readonly usage: Usage };

/**
 * `image_rejected`: the model does not take the Reference image. It is never a rejected schema (no fallback, nothing
 * remembered about the model) and is not retried. `network` includes CORS and every other failure that is not one of
 * the classes above it.
 */
export type LlmErrorKind = 'auth' | 'rate_limit' | 'network' | 'schema_rejected' | 'image_rejected' | 'timeout';

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  /** The provider's wait before a retry, when it gave one. */
  readonly retryAfterMs: number | undefined;
  /** The provider's own words, when it sent any: the only text of an error that is shown, untranslated. */
  readonly providerText: string | undefined;
  /** A `schema_rejected` that may be a passing condition: fall back for this call, remember nothing about the model. */
  readonly passing: boolean;
  constructor(kind: LlmErrorKind, message: string, retryAfterMs?: number, providerText?: string, passing = false) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
    this.providerText = providerText;
    this.passing = passing;
  }
}

/** What a provider does for the call, besides its `shape` (Generation contract v1, Provider adapters). */
export interface Capabilities {
  /** The structured output holds numbers within the schema's `minimum`/`maximum`. */
  readonly rangesEnforced: boolean;
  /** The prefix is cached with markers in the request, or by the provider on its own. */
  readonly caching: 'markers' | 'automatic';
  /** The adapter places a `LlmRequest.image` in the request. */
  readonly images: boolean;
  /** The request field that controls effort. */
  readonly effortField: string;
  /**
   * Whether the provider offers constrained output for this model; without it the call starts in unconstrained JSON
   * mode. A rejection learned at run time is remembered in the settings, not here.
   */
  constrainedOutput(model: string): boolean;
}

export interface Adapter {
  /** The LLM-facing shape this provider needs. */
  readonly shape: LlmShape;
  readonly capabilities: Capabilities;
  /** Streams the answer. Throws an `LlmError`; an abort through `signal` throws the platform's `AbortError`. */
  generate(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
}

/** The slice of `fetch` the adapters use. */
export interface StreamResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}
export type StreamFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal; targetAddressSpace?: 'loopback' },
) => Promise<StreamResponse>;

export const NO_USAGE: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
