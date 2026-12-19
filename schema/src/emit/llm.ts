import { LLM_SHAPES, llmJsonSchema } from '../llmShape.ts';
import type { Definition } from '../types.ts';

/** Both LLM-facing JSON Schemas (`arrays`, `fixed`), for inspection and for the CI freshness check. */
export function emitLlmSchemas(def: Definition): string {
  return `${JSON.stringify(Object.fromEntries(LLM_SHAPES.map((s) => [s, llmJsonSchema(def, s)])), null, 2)}\n`;
}
