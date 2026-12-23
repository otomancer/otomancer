// The blind matching test (docs/reference-image.md, Release bar; docs/testing.md, Blind matching test): from each of 12
// images alone, with no Prompt, 2 Variations on one model, through the code that ships. Whether a sound depends on its
// image is then judged by ear (`matchingListen.ts`). This file is the run and its report.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import type { LlmRequest, StreamFetch } from '../../web/src/llm/adapter.ts';
import type { CallResult } from '../../web/src/llm/call.ts';
import { DIRECTIONS, CONTRACT_VERSION, IMAGE_CONTRACT_VERSION } from '../../web/src/llm/compose.ts';
import { fanOut } from '../../web/src/llm/fanOut.ts';
import { generationRecord, variationRecord } from '../../web/src/llm/record.ts';
import type { GenerationRecord, VariationRecord } from '../../web/src/llm/record.ts';
import type { FailureClass, Limits } from '../../web/src/llm/variation.ts';
import type { LevelResult } from '../../web/src/loudness/level.ts';
import { writeJson } from './files.ts';
import { loadMatchingImages } from './matchingImages.ts';
import type { MatchingImage } from './matchingImages.ts';
import { BARS, atLeast } from './metrics.ts';
import type { Share } from './metrics.ts';
import type { ImagePreparer } from './prepareImage.ts';
import { redactor } from './redact.ts';
import { connect, costOf, render, scrubbed, wasmLevelling } from './run.ts';
import type { RunOptions } from './run.ts';
import type { Price, RenderResult } from './types.ts';

/** The release bar: sounds out of this many whose image the listener picks out of 4. */
export const MATCHING_BAR = { correct: 12, of: 24 } as const;
/** Chance with 4 choices. */
export const CHANCE = 0.25;
/** Variations per image: the faithful one (Direction 1) and one other. */
export const VARIATIONS_PER_IMAGE = 2;

export interface MatchingOptions {
  readonly provider: string;
  readonly model: string;
  readonly effort?: LlmRequest['effort'];
  readonly baseUrl?: string;
  readonly price?: Price;
  /** Only these image ids: a partial run, judged against no bar. */
  readonly only?: readonly string[] | undefined;
  readonly runsDir: string;
}

export interface MatchingDeps {
  readonly fetchFn: StreamFetch;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Makes the 768 px JPEG; `chromiumPreparer()` runs the app's own module. */
  readonly preparer: ImagePreparer;
  readonly images?: readonly MatchingImage[];
  readonly levelling?: (patch: PatchJson) => Promise<LevelResult>;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
  readonly limits?: Limits;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface MatchingRun {
  readonly matchingFormat: 1;
  readonly identity: { readonly contractVersion: string; readonly imageContractVersion: string; readonly schemaVersion: number; readonly provider: string; readonly model: string; readonly effort: string; readonly longSide: 768 };
  readonly partial: boolean;
  readonly price: Price | null;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly complete: boolean;
}

export type MatchingVariation = {
  readonly variation: number;
  readonly direction: string;
  readonly retries: number;
  readonly attemptFailures: readonly FailureClass[];
  readonly costEstimate: number | null;
} & ({ readonly outcome: 'failed'; readonly failure: FailureClass } | { readonly outcome: 'ok'; readonly id: string; readonly imageReading: string; readonly render: RenderResult });

/** `results.json`. */
export interface MatchingResults {
  readonly images: readonly { readonly id: string; readonly variations: readonly MatchingVariation[] }[];
}

export type MatchingVerdict = 'pass' | 'fail' | 'pending' | 'not judged';

/** `metrics.json`. */
export interface MatchingMetrics {
  readonly matching: {
    /** Variations that succeeded, retry included, of those asked for. */
    readonly success: Share;
    readonly successVerdict: MatchingVerdict;
    readonly retries: number;
    readonly failures: Readonly<Record<string, number>>;
    /** The listener's picks; `null` until `pnpm eval:match scores`. */
    readonly score: { readonly correct: number; readonly total: number } | null;
    readonly verdict: MatchingVerdict;
  };
}

/** Which of the three other Directions image `n` gets, so that each gets a third of the images. */
export const otherDirection = (n: number): number => 1 + (n % 3);

export function summarizeMatching(run: MatchingRun, results: MatchingResults, score: MatchingMetrics['matching']['score'] = null): MatchingMetrics {
  const all = results.images.flatMap((i) => i.variations);
  const ok = all.filter((v) => v.outcome === 'ok').length;
  const failures: Record<string, number> = {};
  for (const v of all) if (v.outcome === 'failed') failures[v.failure] = (failures[v.failure] ?? 0) + 1;
  const success: Share = { ok, total: all.length, share: all.length > 0 ? ok / all.length : null };
  const judged = run.complete && !run.partial;
  let verdict: MatchingVerdict = 'pending';
  if (!judged) verdict = 'not judged';
  else if (score) verdict = score.total === MATCHING_BAR.of ? (score.correct >= MATCHING_BAR.correct ? 'pass' : 'fail') : 'not judged';
  return {
    matching: {
      success,
      successVerdict: !judged ? 'not judged' : (success.share ?? 0) >= BARS.selectable.success ? 'pass' : 'fail',
      retries: all.reduce((n, v) => n + v.retries, 0),
      failures,
      score,
      verdict,
    },
  };
}

export function renderMatchingReport(run: MatchingRun, metrics: MatchingMetrics): string {
  const { matching: m } = metrics;
  const { identity: id } = run;
  const lines = [
    '# Blind matching test',
    '',
    `${id.provider} ${id.model}, effort ${id.effort}. Image contract ${id.imageContractVersion}, contract ${id.contractVersion}, schema ${id.schemaVersion}; images prepared at ${id.longSide} px.`,
    `Started ${run.startedAt}${run.finishedAt ? `, finished ${run.finishedAt}` : ''}.${run.complete ? '' : ' Not complete.'}${run.partial ? ' This is a partial run (--only): it is judged against no bar.' : ''}`,
    '',
    '## Generation',
    '',
    `Success after retry: ${m.success.ok} of ${m.success.total} (${m.success.share === null ? 'not measured' : `${(100 * m.success.share).toFixed(1)} %`}), needs ${atLeast(BARS.selectable.success)}: ${m.successVerdict}. Automatic retries: ${m.retries}.`,
    `Failures: ${Object.entries(m.failures).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`,
    '',
    '## Matching',
    '',
    m.score
      ? `Matching score: ${m.score.correct} of ${m.score.total} (${Math.round((100 * m.score.correct) / Math.max(1, m.score.total))} %), needs ${MATCHING_BAR.correct} of ${MATCHING_BAR.of} (chance gives ${CHANCE * 100} %).`
      : 'Matching score: pending (needs the listener: `pnpm eval:match prepare`, the listening page, `pnpm eval:match scores`).',
    `Verdict: ${m.verdict}${m.score && m.verdict === 'not judged' && !run.partial ? ` (the bar is ${MATCHING_BAR.of} sounds; ${m.score.total} were heard)` : ''}`,
    '',
  ];
  return lines.join('\n');
}

export async function runMatching(options: MatchingOptions, deps: MatchingDeps): Promise<{ dir: string }> {
  const images = deps.images ?? loadMatchingImages();
  const unknown = (options.only ?? []).filter((id) => !images.some((i) => i.id === id));
  if (unknown.length > 0) throw new Error(`no such image: ${unknown.join(', ')}`);
  const chosen = options.only ? images.filter((i) => options.only!.includes(i.id)) : images;
  const adapter = connect(options, deps);
  const redact = redactor(deps.env);
  const log = (line: string) => deps.log?.(line);
  const levelling = deps.levelling ?? wasmLevelling();
  const now = deps.now ?? (() => new Date());
  const effort = options.effort ?? 'low';
  let remembered = false;

  let info: MatchingRun = {
    matchingFormat: 1,
    identity: { contractVersion: CONTRACT_VERSION, imageContractVersion: IMAGE_CONTRACT_VERSION, schemaVersion: definition.schemaVersion, provider: options.provider, model: options.model, effort, longSide: 768 },
    partial: chosen.length < images.length,
    price: options.price ?? null,
    startedAt: now().toISOString(),
    complete: false,
  };
  const base = join(options.runsDir, `${info.startedAt.slice(0, 10)}_${options.model.replace(/[^A-Za-z0-9._-]+/g, '-')}_matching`);
  let dir = base;
  for (let n = 2; ; n++) {
    try {
      mkdirSync(join(dir, 'patches'), { recursive: true });
      mkdirSync(join(dir, 'renders'));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      dir = `${base}-${n}`;
    }
  }
  const records: GenerationRecord[] = [];
  const results: { id: string; variations: MatchingVariation[] }[] = [];
  const save = (run: MatchingRun) => {
    const metrics = summarizeMatching(run, { images: results });
    writeJson(join(dir, 'run.json'), run);
    writeJson(join(dir, 'records.json'), records);
    writeJson(join(dir, 'results.json'), { images: results });
    writeJson(join(dir, 'metrics.json'), metrics);
    writeFileSync(join(dir, 'report.md'), renderMatchingReport(run, metrics));
  };

  for (const [n, image] of chosen.entries()) {
    // The position in the full set, not in a partial run, so that `--only` keeps each image's Directions.
    const position = images.indexOf(image);
    const indices = [0, otherDirection(position)];
    const prepared = await deps.preparer.prepare(image.path);
    const attemptFailures = indices.map((): FailureClass[] => []);
    const calls: CallResult[] = [];
    await fanOut(
      {
        adapter,
        model: options.model,
        text: '',
        image: { mediaType: prepared.mediaType, data: prepared.data },
        uiLanguage: 'English',
        effort,
        unconstrained: remembered,
        levelling,
        signal: new AbortController().signal,
        onFallback: (_index, lasting) => {
          if (lasting) remembered = true;
        },
        onAttempt: (index, attempt) => {
          if (!attempt.ok) attemptFailures[indices.indexOf(index)]!.push(attempt.failure);
        },
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        ...(deps.limits ? { limits: deps.limits } : {}),
      },
      indices,
      (index, result) => void (calls[indices.indexOf(index)] = scrubbed(result!, redact)),
    );
    if (calls.some((c) => !c.ok && c.failure === 'auth')) {
      if (n === 0) rmSync(dir, { recursive: true, force: true });
      throw new Error(`${options.provider} rejected the key; the run stopped at image ${image.id}`);
    }
    const variations: MatchingVariation[] = [];
    const recorded: VariationRecord[] = [];
    for (const [i, result] of calls.entries()) {
      const index = indices[i]!;
      const id = `${image.id}_v${index + 1}`;
      const costEstimate = costOf(result.usage, options.price);
      recorded.push(variationRecord(index, result, result.ok ? id : null, costEstimate));
      const common = { variation: index + 1, direction: DIRECTIONS[index]!.id, retries: result.retries, attemptFailures: attemptFailures[i]!, costEstimate };
      if (!result.ok) {
        variations.push({ ...common, outcome: 'failed', failure: result.failure });
        continue;
      }
      const imageReading = result.imageReading ?? '';
      writeJson(join(dir, `patches/${id}.json`), { patch: result.patch, provenance: { imageReading, explanation: result.explanation, provider: options.provider, model: options.model } });
      variations.push({ ...common, outcome: 'ok', id, imageReading, render: render(result.patch, join(dir, `renders/${id}.wav`)) });
    }
    records.push(generationRecord({ id: image.id, createdAt: now().getTime(), text: '', source: null, provider: options.provider, model: options.model, effort, imageContractVersion: IMAGE_CONTRACT_VERSION, variations: recorded }));
    results.push({ id: image.id, variations });
    save(info);
    const failures = calls.flatMap((c) => (c.ok ? [] : [`${c.failure}${c.message ? ` (${c.message})` : ''}`]));
    log(`${n + 1}/${chosen.length} ${image.id}: ${calls.length - failures.length}/${calls.length} ok${failures.length > 0 ? `; ${[...new Set(failures)].join(', ')}` : ''}`);
  }
  info = { ...info, finishedAt: now().toISOString(), complete: true };
  save(info);
  return { dir };
}

export type { RunOptions };
