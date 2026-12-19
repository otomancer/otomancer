// The few-shot set ([Factory Patches v1, Few-shot set](../../../docs/factory-patches.md#few-shot-set)): four factory
// Patches, listed in `content/few-shot.json`, rendered here into (Prompt, LLM-facing JSON) pairs in either shape from the
// same Patch JSON. The set is always English, so the cached prefix is identical for every user. Changing a Patch, its
// Prompt, its Explanation or the list changes `contractVersion` (it is derived from these pairs).
import { definition, patchToLlm } from '@llm-synth/schema';
import type { LlmShape } from '@llm-synth/schema';
import { fewShotSlugs, loadFactory } from '../factory/factory.ts';

/** The user message of a few-shot pair is the same template as a real request, in the faithful direction. */
export type UserMessage = (prompt: string) => string;

const cache = new Map<LlmShape, { user: string; assistant: string }[]>();

/**
 * The (Prompt, LLM-facing JSON) pairs for a shape, in fixed order so the prefix is byte-stable. Built once per shape
 * and user-message template: the factory Patches are validated on the first call, and a bad one throws a clear error then.
 */
export function fewShotPairs(shape: LlmShape, userMessage: UserMessage = (p) => p): { user: string; assistant: string }[] {
  const answers = (cache.get(shape) ?? build(shape));
  return answers.map((a) => ({ user: userMessage(a.user), assistant: a.assistant }));
}

function build(shape: LlmShape): { user: string; assistant: string }[] {
  const factory = loadFactory();
  const built = fewShotSlugs.map((slug) => {
    const entry = factory.find((e) => e.id === `factory:${slug}`);
    if (entry?.prompt === undefined || entry.explanation === undefined) throw new Error(`few-shot slug ${slug} is not a factory Patch with a Prompt and an Explanation`);
    return { user: entry.prompt, assistant: JSON.stringify(patchToLlm(definition, entry.patch, shape, entry.explanation)) };
  });
  cache.set(shape, built);
  return built;
}
