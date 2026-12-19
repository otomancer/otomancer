// The committed Markdown report of a run.
import { percent } from './metrics.ts';
import type { Metrics } from './metrics.ts';
import type { RunInfo } from './types.ts';

const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];

const listed = (counts: Readonly<Record<string, number>>): string => Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';

const seconds = (ms: number | null): string => (ms === null ? 'not measured' : `${(ms / 1000).toFixed(1)} s`);
const distance = (d: number | null): string => (d === null ? 'not measured' : d.toFixed(4));

/** The open levers of the Generation contract, as far as one run can judge them (docs/testing.md, Contract levers). */
function levers(run: RunInfo, m: Metrics): string[] {
  const { distinctness: d } = m;
  const directions = Object.entries(d.directions).map(([id, x]) =>
    d.noiseFloor === null ? `  - ${id}: ${distance(x)}, no noise floor measured` : `  - ${id}: ${distance(x)} from Variation 1, ${x > d.noiseFloor ? 'clears the noise floor' : 'does not clear the noise floor: replace it (bumps contractVersion)'}`,
  );
  const fallback = run.unconstrained
    ? `${run.partial || !run.complete ? 'not judged (partial run)' : (m.successAfterRetry.share ?? 0) >= 0.9 ? 'pass' : 'fail'}: success after retry in forced unconstrained mode ${percent(m.successAfterRetry)}, needs ≥ 90 % (on the provider's default model)`
    : `not judged: run again with --unconstrained. Calls that fell back in this run: ${m.unconstrainedCalls}`;
  const outside = m.loudnessInWindow.share === null ? null : 1 - m.loudnessInWindow.share;
  return [
    `- Directions: Variations are ${distance(d.meanPairwise)} apart on average against a noise floor of ${distance(d.noiseFloor)}; ${percent(d.aboveNoise)} of Generations are above their own. "Clearly distinct" needs blind listening (ticket 28).`,
    ...directions,
    `- Runaway aborts: ${m.attemptFailures.runaway ?? 0}. Attempts that reached the output cap: ${m.attemptFailures.max_tokens ?? 0} (a runaway the whitespace rule missed would be here). Whether an aborted answer would have been valid cannot be seen from a run.`,
    `- One automatic retry: success ${percent(m.successFirstTry)} without it, ${percent(m.successAfterRetry)} with it (bar ≥ 98 %).`,
    `- Schema-rejection fallback: ${fallback}.`,
    `- Loudness fallback: ${outside === null ? 'not measured' : `${(100 * outside).toFixed(1)} % outside the window, ${outside > 0.1 ? '**triggered**' : 'not triggered'} (more than 10 % on the default model)`}.`,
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
    `Success after retry ≥ 90 %: ${percent(m.successAfterRetry)}.`,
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
