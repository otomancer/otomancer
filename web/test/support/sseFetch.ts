// A mock provider for the adapter tests: a streamed `fetch` answer, split into small chunks, with the calls recorded.
import assert from 'node:assert/strict';
import { LlmError } from '../../src/llm/adapter.ts';
import type { Adapter, LlmEvent, LlmRequest, StreamFetch } from '../../src/llm/adapter.ts';

/** Named server-sent events, as Anthropic and Gemini send them (`event:` is the object's `type` or `event_type`). */
export const sse = (...events: object[]): string =>
  events.map((e) => `event: ${(e as { type?: string }).type ?? (e as { event_type?: string }).event_type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

function streamOf(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}

export function respond(status: number, body: string, headers: Record<string, string> = {}, chunk = 7) {
  const calls: { url: string; headers: Record<string, string>; body: string; targetAddressSpace?: string }[] = [];
  const fetchFn: StreamFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body, ...(init.targetAddressSpace ? { targetAddressSpace: init.targetAddressSpace } : {}) });
    return { status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, body: streamOf(body, chunk), text: async () => body };
  };
  return { fetchFn, calls };
}

export async function collect(adapter: Adapter, request: LlmRequest, signal = new AbortController().signal): Promise<LlmEvent[]> {
  const out: LlmEvent[] = [];
  for await (const e of adapter.generate(request, signal)) out.push(e);
  return out;
}

export async function failure(adapter: Adapter, request: LlmRequest): Promise<LlmError> {
  try {
    await collect(adapter, request);
  } catch (e) {
    assert.ok(e instanceof LlmError, String(e));
    return e;
  }
  throw new Error('expected a failure');
}
