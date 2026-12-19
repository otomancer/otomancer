// A run directory made ready for blind listening, and the scores brought back into its report.
import { randomBytes, randomInt } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PatchJson } from '@llm-synth/schema';
import { loadFactory } from '../../web/src/factory/factory.ts';
import type { FactoryEntry } from '../../web/src/factory/factory.ts';
import { chainAfter } from '../../web/src/llm/refine.ts';
import { MIN_BASELINE_PATCHES, curated, keywordRefine, nearestNeighbour } from './baseline.ts';
import type { Embedder } from './embed.ts';
import { checkScores, summarizeListening } from './listening.ts';
import type { ListenKey, ListenManifest, Origin } from './listening.ts';
import { summarize } from './metrics.ts';
import { loadPromptSet } from './promptSet.ts';
import { renderReport } from './report.ts';
import { render } from './run.ts';
import type { PromptResult, RenderResult, RunInfo } from './types.ts';

export interface ListenDeps {
  readonly embed: Embedder;
  /** Written to the run, so a report says which embedding chose its neighbours. */
  readonly embeddingModel: string;
  /** The factory set; the bundled one by default. */
  readonly entries?: readonly FactoryEntry[];
}

type BaselineRecord = { readonly render: RenderResult } & ({ readonly kind: 'nearest-neighbour'; readonly factory: string; readonly similarity: number } | { readonly kind: 'keyword'; readonly rules: readonly string[] });

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const opaque = () => randomBytes(8).toString('hex');

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export async function prepareListening(dir: string, deps: ListenDeps): Promise<{ generations: number; items: number; candidates: number }> {
  if (existsSync(join(dir, 'listening.json'))) throw new Error('this run already has scores in listening.json; delete it to start a new session');
  const run = readJson<RunInfo>(join(dir, 'run.json'));
  const set = loadPromptSet();
  if (run.identity.promptSetVersion !== set.promptSetVersion) throw new Error(`the run used Prompt set ${run.identity.promptSetVersion}, this checkout has ${set.promptSetVersion}`);
  // Stress Prompts are not listened to, and a Generation with no Variation that succeeded has nothing to compare.
  const results = readJson<{ prompts: PromptResult[] }>(join(dir, 'results.json')).prompts.filter((p) => p.category !== 'stress' && p.variations.some((v) => v.outcome === 'ok'));

  const entries = deps.entries ?? loadFactory();
  const candidates = curated(entries).length;
  const neighbours = await nearestNeighbour(results.filter((p) => p.category !== 'refinement'), entries, deps.embed);

  rmSync(join(dir, 'listen'), { recursive: true, force: true });
  rmSync(join(dir, 'baselines'), { recursive: true, force: true });
  for (const sub of ['listen', 'baselines', 'renders']) mkdirSync(join(dir, sub), { recursive: true });

  /** The render of `<id>`, made again from its Patch if the run's audio is not here (it is not committed). */
  const audioOf = (id: string, patchFile: string): string => {
    const wav = join(dir, 'renders', `${id}.wav`);
    if (!existsSync(wav)) render(readJson<{ patch: PatchJson }>(join(dir, patchFile)).patch, wav);
    return wav;
  };
  const copy = (wav: string): string => {
    const name = `${opaque()}.wav`;
    copyFileSync(wav, join(dir, 'listen', name));
    return name;
  };

  const baselines: Record<string, BaselineRecord> = {};
  const keyItems: Record<string, ListenKey['items'][string]> = {};
  const keyGenerations: Record<string, ListenKey['generations'][string]> = {};
  const generations: ListenManifest['generations'][number][] = [];

  for (const prompt of results) {
    const source = set.prompts.find((p) => p.id === prompt.id)?.source;
    const sounds: { origin: Origin; id: string; wav: string }[] = prompt.variations.flatMap((v) => (v.outcome === 'ok' ? [{ origin: 'model' as const, id: v.id, wav: audioOf(v.id, `patches/${v.id}.json`) }] : []));
    const variations = sounds.map((s) => s.wav);

    const id = `${prompt.id}_baseline`;
    const wav = join(dir, 'renders', `${id}.wav`);
    const add = (origin: Origin, patch: PatchJson, provenance: object, record: object) => {
      writeJson(join(dir, 'baselines', `${prompt.id}.json`), { patch, provenance });
      baselines[prompt.id] = { ...(record as { kind: 'keyword'; rules: string[] }), render: render(patch, wav) };
      sounds.push({ origin, id, wav });
    };
    let reference: string | undefined;
    if (prompt.category === 'refinement') {
      if (!source) throw new Error(`the Prompt set has no starting Patch for ${prompt.id}`);
      const { patch, rules } = keywordRefine(source.patch, prompt.text);
      add('keyword', patch, chainAfter({ entryId: null, ...source }, prompt.text), { kind: 'keyword', rules });
      const start = join(dir, 'renders', `${prompt.id}_start.wav`);
      render(source.patch, start);
      reference = copy(start);
    } else {
      const near = neighbours.get(prompt.id);
      if (near) add('nearest-neighbour', near.entry.patch, { prompt: near.entry.prompt }, { kind: 'nearest-neighbour', factory: near.entry.id, similarity: near.similarity });
    }

    const items = shuffled(sounds).map((s) => {
      const key = opaque();
      keyItems[key] = { generation: prompt.id, origin: s.origin, id: s.id };
      return { key, audio: copy(s.wav) };
    });
    const distinct = variations.length > 1 ? shuffled(variations).map(copy) : [];
    keyGenerations[prompt.id] = { refinement: prompt.category === 'refinement', askDistinct: distinct.length > 0 };
    generations.push({ id: prompt.id, text: prompt.text, ...(reference ? { reference } : {}), items, distinct });
  }

  const session = opaque();
  writeJson(join(dir, 'baselines.json'), { embedding: neighbours.size > 0 ? deps.embeddingModel : null, candidates, required: MIN_BASELINE_PATCHES, prompts: baselines });
  writeJson(join(dir, 'listen-key.json'), { session, items: keyItems, generations: keyGenerations, baseline: { candidates, required: MIN_BASELINE_PATCHES } } satisfies ListenKey);
  writeJson(join(dir, 'listen', 'listen.json'), { session, generations: shuffled(generations) } satisfies ListenManifest);
  return { generations: generations.length, items: Object.keys(keyItems).length, candidates };
}

/** Checks the page's scores file, keeps it as `listening.json` and writes the run's metrics and report again with it. */
export function importScores(dir: string, value: unknown): void {
  const key = readJson<ListenKey>(join(dir, 'listen-key.json'));
  const scores = checkScores(value, key);
  const run = readJson<RunInfo>(join(dir, 'run.json'));
  const { prompts } = readJson<{ prompts: PromptResult[] }>(join(dir, 'results.json'));
  const metrics = summarize(run, prompts, summarizeListening(key, scores));
  writeJson(join(dir, 'listening.json'), scores);
  writeJson(join(dir, 'metrics.json'), metrics);
  writeFileSync(join(dir, 'report.md'), renderReport(run, metrics));
}
