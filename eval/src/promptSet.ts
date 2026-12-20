// The frozen Prompt set, `eval/prompts.json`, with the starting Patch of each Refinement read in.
import { readFileSync } from 'node:fs';
import type { PatchJson } from '@otomancer/schema';

export type Category = 'english' | 'language' | 'refinement' | 'stress';

/** A Refinement's fixed starting point. */
export interface StartingPatch {
  /** The label name the user would see. */
  readonly name: string;
  readonly patch: PatchJson;
  /** With no `prompt`, the Patch-with-no-Prompt path is taken. */
  readonly provenance: { readonly prompt?: string; readonly refinements?: readonly string[] };
}

export interface EvalPrompt {
  readonly id: string;
  readonly category: Category;
  /** The UI-language code of the text: the language the answer's texts must follow. */
  readonly language: string;
  readonly text: string;
  readonly family?: string;
  readonly style?: string;
  readonly stress?: string;
  readonly source?: StartingPatch;
}

export interface PromptSet {
  readonly promptSetVersion: number;
  readonly prompts: readonly EvalPrompt[];
}

const DIR = new URL('../', import.meta.url);
const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, DIR), 'utf8'));

export function loadPromptSet(): PromptSet {
  const set = json('prompts.json') as { promptSetVersion: number; prompts: (Omit<EvalPrompt, 'source'> & { source?: string })[] };
  return {
    promptSetVersion: set.promptSetVersion,
    prompts: set.prompts.map(({ source, ...p }) => (source === undefined ? p : { ...p, source: json(source) as StartingPatch })),
  };
}
