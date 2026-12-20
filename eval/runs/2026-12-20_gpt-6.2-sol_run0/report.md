# Evaluation run: gpt-6.2-sol

| promptSetVersion | contractVersion | schemaVersion | provider | model | effort |
|---|---|---|---|---|---|
| 1 | c1-e7a4fab0 | 1 | openai | gpt-6.2-sol | low |

Started 2026-12-20T10:10:09.948Z. **Run 0: the factory batch, 20 slot Prompts, automatic metrics only; judged against no bar.**

## Default bar: not judged

| criterion | bar | measured | status |
|---|---|---|---|
| success after retry | ≥ 98 % | 100.0 % (80/80) | not judged |
| loudness in window | ≥ 90 % | 50.0 % (40/80) | not judged |
| language, per language | ≥ 95 % | en 100.0 % (80/80) | not judged |
| usable | ≥ 60 % | needs blind listening (pnpm eval:listen) | not judged |
| mean fit | ≥ nearest-neighbour baseline + 0.5 | needs blind listening (pnpm eval:listen) | not judged |
| median latency per Variation | ≤ 20 s | 10.5 s | not judged |

## Selectable bar: not judged

Success after retry ≥ 90 %: 100.0 % (80/80).

## Automatic metrics

| metric | value |
|---|---|
| Variations | 80 |
| success after retry | 100.0 % (80/80) |
| success on the first attempt | 100.0 % (80/80) |
| failed Variations by class | none |
| failed attempts by class | none |
| corrections | none; 0.0 % (0/80) of Variations |
| non-silent | 100.0 % (80/80) |
| no clipping | 100.0 % (80/80) |
| no NaN | 100.0 % (80/80) |
| loudness in −18 LUFS ± 6 | 50.0 % (40/80) |
| language en | 100.0 % (80/80) |
| mean distance between Variations | 0.6410 |
| noise floor | not measured |
| latency per Variation, median / p90 | 10.5 s / 14.0 s |
| tokens, Variations | 687636 input (437520 cached), 72469 output |
| tokens, noise-floor repeats | 0 input (0 cached), 0 output |
| cost estimate | not estimated (no --price given) |

Calls that failed without a final event (timeout, runaway, network) report no tokens, so tokens and cost are lower bounds.

## Contract levers

- Directions: Variations are 0.6410 apart on average against a noise floor of not measured; not measured of Generations are above their own. "Clearly distinct" needs blind listening (pnpm eval:listen).
  - timbre: 0.5802 from Variation 1 against a noise floor of not measured (20 Generations), not judged (partial or incomplete run)
  - movement: 0.6591 from Variation 1 against a noise floor of not measured (20 Generations), not judged (partial or incomplete run)
  - space: 0.4771 from Variation 1 against a noise floor of not measured (20 Generations), not judged (partial or incomplete run)
- Runaway aborts: 0. Attempts that reached the output cap: 0 (a runaway the whitespace rule missed would be here). Whether an aborted answer would have been valid cannot be seen from a run.
- One automatic retry: success 100.0 % (80/80) without it, 100.0 % (80/80) with it; not judged (partial or incomplete run).
- Schema-rejection fallback: not judged: run again with --unconstrained. Calls that fell back in this run: 0.
- Loudness fallback: not judged (partial or incomplete run); 50.0 % outside the window.
- Refinement: Variations with a restored (undeclared) Macro or Pattern change: not measured. The keyword baseline needs blind listening (pnpm eval:listen).
- Leading design intent field: not judged, it needs an A/B of two contractVersions and blind listening.
- Mid-tier vs cheap: not judged, it needs the runs of both tiers and blind listening.
