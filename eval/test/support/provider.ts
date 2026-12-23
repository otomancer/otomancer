// A scripted provider at the network seam: answers `fetch` with a Responses API or Chat Completions stream built from
// what the request asked for. No network, no key.
import { definition, initPatch, patchToLlm } from '@otomancer/schema';
import type { LlmShape, PatchJson } from '@otomancer/schema';
import type { StreamFetch } from '../../../web/src/llm/adapter.ts';
import { DIRECTIONS } from '../../../web/src/llm/compose.ts';
import { withParam } from '../../../web/src/state/params.ts';

export const IMAGE_READING = 'Cold light on dark water, a slow swell with a sharp white edge.';
export const EXPLANATION = 'Two soft tables are layered and detuned a little, then rounded off with a low filter so that the chords swell in slowly.';

export interface Asked {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly user: string;
  /** 0-3: the direction asked for. */
  readonly direction: number;
  readonly refinement: boolean;
  /** The Reference image of the request, as sent: its data URL. */
  readonly image?: string;
}

/** A valid Patch that differs by direction, so that Variations are some distance apart. */
export function patchFor(direction: number): PatchJson {
  const base = initPatch(definition);
  const patch = withParam(withParam(base, 'filter.cutoff', 600 * 2 ** direction), 'oscA.table', ['soft-pad', 'choir', 'saw-sync', 'vowels'][direction]!);
  return { ...patch, name: 'Soft Glow', macros: patch.macros.map((m, i) => ({ ...m, name: ['Glow', 'Halo', 'Sway', 'Swell'][i]! })) };
}

export function answer(patch: PatchJson, shape: LlmShape = 'arrays', options: { explanation?: string; refinement?: boolean; imageReading?: string } = {}): string {
  const view = patchToLlm(definition, patch, shape, options.explanation ?? EXPLANATION);
  const first = options.imageReading !== undefined ? { imageReading: options.imageReading } : {};
  return JSON.stringify(options.refinement ? { changesMacros: false, changesPattern: false, ...view } : { ...first, ...view });
}

export type Reply = { readonly text: string } | { readonly status: number; readonly body: string };

const stream = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(text));
      c.close();
    },
  });

export function scriptedProvider(script: (asked: Asked, n: number) => Reply = (a) => ({ text: answer(patchFor(a.direction), 'arrays', { refinement: a.refinement, ...(a.image !== undefined ? { imageReading: IMAGE_READING } : {}) }) })) {
  const calls: Asked[] = [];
  const fetchFn: StreamFetch = async (url, init) => {
    const sent = JSON.parse(init.body) as { input: { content: string | { type: string; text?: string; image_url?: string }[] }[] };
    const content = sent.input.at(-1)!.content;
    const user = typeof content === 'string' ? content : content.find((p) => p.type === 'input_text')!.text!;
    const image = typeof content === 'string' ? undefined : content.find((p) => p.type === 'input_image')!.image_url;
    const asked: Asked = { url, headers: init.headers, body: init.body, user, ...(image !== undefined ? { image } : {}), direction: DIRECTIONS.findIndex((d) => user.includes(d.text)), refinement: user.startsWith('Refine the current Patch') };
    calls.push(asked);
    const reply = script(asked, calls.length - 1);
    if ('status' in reply) return { status: reply.status, headers: { get: () => null }, body: null, text: async () => reply.body };
    const events = [
      { type: 'response.output_text.delta', delta: reply.text },
      { type: 'response.completed', response: { usage: { input_tokens: 5000, output_tokens: 1000, input_tokens_details: { cached_tokens: 4000 } } } },
    ];
    return { status: 200, headers: { get: () => null }, body: stream(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')), text: async () => '' };
  };
  return { fetchFn, calls };
}
