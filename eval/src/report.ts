// The committed Markdown report of a run.
import { DEFAULT_MODEL, isProvider } from '../../web/src/providers/models.ts';
import { BARS, LOUDNESS_FALLBACK_OUTSIDE, atLeast, isFullRun, percent, score } from './metrics.ts';
import type { Metrics } from './metrics.ts';
import type { RunInfo } from './types.ts';

const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];

const listed = (counts: Readonly<Record<string, number>>): string => Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';

const seconds = (ms: number | null): string => (ms === null ? 'not measured' : `${(ms / 1000).toFixed(1)} s`);
const distance = (d: number | null): string => (d === null ? 'not measured' : d.toFixed(4));

/** The "clearly distinct" half of the Directions lever. */
function distinctByEar({ listening: l }: Metrics, full: boolean): string {
  if (!l) return '"Clearly distinct" needs blind listening (pnpm eval:listen).';
  const measured = `Clearly distinct by ear: ${percent(l.distinct)} of Generations`;
  if (!full) return `${measured}, not judged (partial or incomplete run).`;
  if (l.distinctAnswered < l.distinctAsked) return `${measured}, not judged (${l.distinctAnswered} of ${l.distinctAsked} Generations answered).`;
  return `${measured}, ${(l.distinct.share ?? 0) >= BARS.distinct ? 'pass' : 'fail'} (needs ${atLeast(BARS.distinct)}).`;
}

function keywordByEar({ listening: l }: Metrics): string {
  if (!l) return 'The keyword baseline needs blind listening (pnpm eval:listen).';
  const { model, baseline, generations } = l.refinementFit;
  return `Mean fit ${score(model)} against ${score(baseline)} for the keyword baseline (${generations} Generations).`;
}

function listened({ listening: l }: Metrics): string[] {
  if (!l) return [];
  const { fit, refinementFit, baseline } = l;
  return [
    '## Blind listening',
    '',
    `${l.rated} of ${l.items} items scored. Stress Prompts are not listened to.`,
    '',
    ...table(
      ['', 'model', 'baseline', 'Generations'],
      [
        ['mean fit, new Prompts (nearest-neighbour)', score(fit.model), score(fit.baseline), String(fit.generations)],
        ['mean fit, Refinements (keyword rules)', score(refinementFit.model), score(refinementFit.baseline), String(refinementFit.generations)],
      ],
    ),
    '',
    `Usable: ${percent(l.usable)} of Variations. Clearly distinct: ${percent(l.distinct)} of Generations.`,
    `Factory Patches with a curated Prompt for the nearest-neighbour baseline: ${baseline.candidates} of ${baseline.required} needed for a verdict.`,
    '',
  ];
}

/** The open levers of the Generation contract, as far as one run can judge them (docs/testing.md, Contract levers). */
function levers(run: RunInfo, m: Metrics): string[] {
  const { distinctness: d } = m;
  const { provider, model } = run.identity;
  const full = isFullRun(run);
  const onDefault = isProvider(provider) && DEFAULT_MODEL[provider] === model;
  /** Why a lever of the default model gets no verdict here, or `null` when it does. */
  const withheld = !full ? 'partial or incomplete run' : !onDefault ? "it is judged on the provider's default model" : null;

  const directions = Object.entries(d.directions).map(([id, x]) => {
    const measured = `  - ${id}: ${distance(x.distance)} from Variation 1 against a noise floor of ${distance(x.noiseFloor)} (${x.generations} Generations)`;
    if (!full) return `${measured}, not judged (partial or incomplete run)`;
    if (x.noiseFloor === null) return `${measured}, not judged (no noise floor)`;
    return `${measured}, ${x.distance > x.noiseFloor ? 'clears the noise floor' : 'does not clear the noise floor: replace it (bumps contractVersion)'}`;
  });

  const retry = `success ${percent(m.successFirstTry)} without it, ${percent(m.successAfterRetry)} with it`;
  const reaches = (m.successAfterRetry.share ?? 0) >= BARS.default.success;
  const unsent = run.unconstrained ? 'unconstrained mode is not what the app sends' : null;
  const retryWithheld = !full ? 'partial or incomplete run' : unsent;

  const outside = m.loudnessInWindow.share === null ? null : 1 - m.loudnessInWindow.share;
  const outsideText = outside === null ? 'not measured' : `${(100 * outside).toFixed(1)} % outside the window with the correction`;
  const rawOutside = m.loudnessUncorrected.share === null ? null : 1 - m.loudnessUncorrected.share;
  const rawText = `${rawOutside === null ? 'not measured' : `${(100 * rawOutside).toFixed(1)} % outside the window`} without it (${percent(m.loudnessUncorrected)} inside); the correction changed ${percent(m.levelled)} of the Variations`;
  const loudnessWithheld = withheld ?? unsent;
  const needsCorrection = rawOutside !== null && rawOutside > LOUDNESS_FALLBACK_OUTSIDE + 1e-9;
  const loudness =
    loudnessWithheld !== null
      ? `not judged (${loudnessWithheld}); ${rawText}; ${outsideText}`
      : `${rawText}; ${outsideText}. The default bar uses the corrected figure; the correction is ${needsCorrection ? 'needed' : 'not needed'} (more than ${Math.round(100 * LOUDNESS_FALLBACK_OUTSIDE)} % outside without it)`;

  const needed = atLeast(BARS.selectable.success);
  const fallback = !run.unconstrained
    ? `not judged: run again with --unconstrained. Calls that fell back in this run: ${m.unconstrainedCalls}`
    : withheld !== null
      ? `not judged (${withheld}): success after retry in forced unconstrained mode ${percent(m.successAfterRetry)}`
      : `${(m.successAfterRetry.share ?? 0) >= BARS.selectable.success ? 'pass' : 'fail'}: success after retry in forced unconstrained mode ${percent(m.successAfterRetry)}, needs ${needed}`;

  return [
    `- Directions: Variations are ${distance(d.meanPairwise)} apart on average against a noise floor of ${distance(d.noiseFloor)}; ${percent(d.aboveNoise)} of Generations are above their own. ${distinctByEar(m, full)}`,
    ...directions,
    `- Runaway aborts: ${m.attemptFailures.runaway ?? 0}. Attempts that reached the output cap: ${m.attemptFailures.max_tokens ?? 0} (a runaway the whitespace rule missed would be here). Whether an aborted answer would have been valid cannot be seen from a run.`,
    `- One automatic retry: ${retry}; ${retryWithheld !== null ? `not judged (${retryWithheld})` : `with one retry the model ${reaches ? 'reaches' : 'does not reach'} the bar of ${atLeast(BARS.default.success)}`}.`,
    `- Schema-rejection fallback: ${fallback}.`,
    `- Loudness correction: ${loudness}.`,
    `- Refinement: Variations with a restored (undeclared) Macro or Pattern change: ${percent(m.refinementRestores)}. ${keywordByEar(m)}`,
    '- Leading design intent field: not judged, it needs an A/B of two contractVersions and blind listening.',
    '- Mid-tier vs cheap: not judged, it needs the runs of both tiers and blind listening.',
  ];
}

export function renderReport(run: RunInfo, m: Metrics): string {
  const id = run.identity;
  const tokens = (t: Metrics['tokens']) => `${t.input} input (${t.cachedInput} cached), ${t.output} output`;
  return [
    `# Evaluation run: ${id.model}`,
    '',
    ...table(['promptSetVersion', 'contractVersion', 'schemaVersion', 'provider', 'model', 'effort'], [[String(id.promptSetVersion), id.contractVersion, String(id.schemaVersion), id.provider, id.model, id.effort]]),
    '',
    `Started ${run.startedAt}.${run.unconstrained ? ' **Every call was forced into unconstrained JSON mode.**' : ''}${run.batch === 'factory' ? ' **Run 0: the factory batch, 20 slot Prompts, automatic metrics only; judged against no bar.**' : ''}${run.partial ? ' **Partial run: only some Prompts.**' : ''}${run.complete ? '' : ' **Incomplete: the run stopped early or is still going.**'}`,
    '',
    `## Default bar: ${m.bars.default.verdict}`,
    '',
    ...table(['criterion', 'bar', 'measured', 'status'], m.bars.default.criteria.map((c) => [c.name, c.target, c.measured, c.status])),
    '',
    `## Selectable bar: ${m.bars.selectable}`,
    '',
    `Success after retry ${atLeast(BARS.selectable.success)}: ${percent(m.successAfterRetry)}.`,
    '',
    ...listened(m),
    '## Automatic metrics',
    '',
    ...table(
      ['metric', 'value'],
      [
        ['Variations', String(m.variations)],
        ['success after retry', percent(m.successAfterRetry)],
        ['success on the first attempt', percent(m.successFirstTry)],
        ['failed Variations by class', listed(m.failureClasses)],
        ['failed attempts by class', listed(m.attemptFailures)],
        ['corrections', `${listed(m.corrections)}; ${percent(m.correctedVariations)} of Variations`],
        ['non-silent', percent(m.nonSilent)],
        ['no clipping', percent(m.noClipping)],
        ['no NaN', percent(m.noNaN)],
        ['loudness in −18 LUFS ± 6, with the level correction', percent(m.loudnessInWindow)],
        ['loudness in −18 LUFS ± 6, without it (as the model made them)', percent(m.loudnessUncorrected)],
        ['Variations the level correction changed', percent(m.levelled)],
        ...Object.entries(m.language).map(([code, s]) => [`language ${code}`, percent(s)]),
        ['mean distance between Variations', distance(m.distinctness.meanPairwise)],
        ['noise floor', distance(m.distinctness.noiseFloor)],
        ['latency per Variation, median / p90', `${seconds(m.latencyMs.median)} / ${seconds(m.latencyMs.p90)}`],
        ['tokens, Variations', tokens(m.tokens)],
        ['tokens, noise-floor repeats', tokens(m.repeatTokens)],
        ['cost estimate', m.cost.total === null ? 'not estimated (no --price given)' : `$${m.cost.total.toFixed(4)}, repeats included, from the given prices`],
      ],
    ),
    '',
    'Calls that failed without a final event (timeout, runaway, network) report no tokens, so tokens and cost are lower bounds.',
    '',
    '## Contract levers',
    '',
    ...levers(run, m),
    '',
  ].join('\n');
}
