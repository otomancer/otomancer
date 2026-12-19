// The committed Markdown report of a run.
import { DEFAULT_MODEL, isProvider } from '../../web/src/providers/models.ts';
import { BARS, LOUDNESS_FALLBACK_OUTSIDE, atLeast, isFullRun, percent } from './metrics.ts';
import type { Metrics } from './metrics.ts';
import type { RunInfo } from './types.ts';

const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];

const listed = (counts: Readonly<Record<string, number>>): string => Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';

const seconds = (ms: number | null): string => (ms === null ? 'not measured' : `${(ms / 1000).toFixed(1)} s`);
const distance = (d: number | null): string => (d === null ? 'not measured' : d.toFixed(4));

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
  const outsideText = outside === null ? 'not measured' : `${(100 * outside).toFixed(1)} % outside the window`;
  const loudnessWithheld = withheld ?? unsent;
  const loudness =
    loudnessWithheld !== null
      ? `not judged (${loudnessWithheld}); ${outsideText}`
      : outside === null
        ? outsideText
        : `${outsideText}, ${outside > LOUDNESS_FALLBACK_OUTSIDE + 1e-9 ? '**triggered**' : 'not triggered'} (more than ${Math.round(100 * LOUDNESS_FALLBACK_OUTSIDE)} %)`;

  const needed = atLeast(BARS.selectable.success);
  const fallback = !run.unconstrained
    ? `not judged: run again with --unconstrained. Calls that fell back in this run: ${m.unconstrainedCalls}`
    : withheld !== null
      ? `not judged (${withheld}): success after retry in forced unconstrained mode ${percent(m.successAfterRetry)}`
      : `${(m.successAfterRetry.share ?? 0) >= BARS.selectable.success ? 'pass' : 'fail'}: success after retry in forced unconstrained mode ${percent(m.successAfterRetry)}, needs ${needed}`;

  return [
    `- Directions: Variations are ${distance(d.meanPairwise)} apart on average against a noise floor of ${distance(d.noiseFloor)}; ${percent(d.aboveNoise)} of Generations are above their own. "Clearly distinct" needs blind listening (ticket 28).`,
    ...directions,
    `- Runaway aborts: ${m.attemptFailures.runaway ?? 0}. Attempts that reached the output cap: ${m.attemptFailures.max_tokens ?? 0} (a runaway the whitespace rule missed would be here). Whether an aborted answer would have been valid cannot be seen from a run.`,
    `- One automatic retry: ${retry}; ${retryWithheld !== null ? `not judged (${retryWithheld})` : `with one retry the model ${reaches ? 'reaches' : 'does not reach'} the bar of ${atLeast(BARS.default.success)}`}.`,
    `- Schema-rejection fallback: ${fallback}.`,
    `- Loudness fallback: ${loudness}.`,
    `- Refinement: Variations with a restored (undeclared) Macro or Pattern change: ${percent(m.refinementRestores)}. The keyword baseline needs blind listening (ticket 28).`,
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
    `Started ${run.startedAt}.${run.unconstrained ? ' **Every call was forced into unconstrained JSON mode.**' : ''}${run.partial ? ' **Partial run: only some Prompts.**' : ''}${run.complete ? '' : ' **Incomplete: the run stopped early or is still going.**'}`,
    '',
    `## Default bar: ${m.bars.default.verdict}`,
    '',
    ...table(['criterion', 'bar', 'measured', 'status'], m.bars.default.criteria.map((c) => [c.name, c.target, c.measured, c.status])),
    '',
    `## Selectable bar: ${m.bars.selectable}`,
    '',
    `Success after retry ${atLeast(BARS.selectable.success)}: ${percent(m.successAfterRetry)}.`,
    '',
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
        ['loudness in −18 LUFS ± 6', percent(m.loudnessInWindow)],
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
