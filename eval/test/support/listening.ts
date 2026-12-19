// A throwaway run made by the harness itself (scripted provider, native render tool) and a factory set of copies of
// one Patch. Nothing here is real output.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, initPatch } from '@llm-synth/schema';
import { runEvaluation } from '../../src/run.ts';
import { scriptedProvider } from './provider.ts';

export const ONLY = ['pad-concrete-1', 'pad-concrete-2', 'refine-darker', 'stress-vague'];

export async function fixtureRun() {
  const root = mkdtempSync(join(tmpdir(), 'llm-listen-'));
  const { dir } = await runEvaluation(
    { provider: 'openai', model: 'fixture-model', runsDir: root, only: ONLY, noiseFloor: false },
    { fetchFn: scriptedProvider().fetchFn, env: { OPENAI_API_KEY: 'sk-test-fixture' } },
  );
  const read = <T>(path: string): T => JSON.parse(readFileSync(join(dir, path), 'utf8')) as T;
  return { dir, read, text: (p: string) => readFileSync(join(dir, p), 'utf8'), drop: () => rmSync(root, { recursive: true, force: true }) };
}

/** `count` factory Patches with a curated Prompt, and an embedding under which `factory:p1` is nearest to all. */
export function factory(count: number) {
  const entries = Array.from({ length: count }, (_, i) => ({ id: `factory:p${i + 1}`, patch: initPatch(definition), prompt: `curated ${i + 1}` }));
  const embed = async (texts: readonly string[]) => texts.map((t) => (t === 'curated 1' || !t.startsWith('curated') ? [1, 0] : [0, 1]));
  return { entries, embed, embeddingModel: 'fake-embedding' };
}
