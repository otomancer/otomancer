# Evaluation run: gpt-6.2-sol

| promptSetVersion | contractVersion | schemaVersion | provider | model | effort |
|---|---|---|---|---|---|
| 1 | c1-e7a4fab0 | 1 | openai | gpt-6.2-sol | low |

Started 2026-12-20T13:13:06.380Z. **Every call was forced into unconstrained JSON mode.**

## Default bar: not judged

| criterion | bar | measured | status |
|---|---|---|---|
| success after retry | ≥ 98 % | 100.0 % (192/192) | not judged |
| loudness in window | ≥ 90 % | 95.8 % (184/192) | not judged |
| language, per language | ≥ 95 % | en 100.0 % (144/144), it 100.0 % (8/8), fr 100.0 % (8/8), es 100.0 % (8/8), de 100.0 % (8/8), ja 100.0 % (8/8), zh-Hans 100.0 % (8/8) | not judged |
| usable | ≥ 60 % | needs blind listening (pnpm eval:listen) | not judged |
| mean fit | ≥ nearest-neighbour baseline + 0.5 | needs blind listening (pnpm eval:listen) | not judged |
| median latency per Variation | ≤ 20 s | 11.3 s | not judged |

## Selectable bar: pass

Success after retry ≥ 90 %: 100.0 % (192/192).

## Automatic metrics

| metric | value |
|---|---|
| Variations | 192 |
| success after retry | 100.0 % (192/192) |
| success on the first attempt | 99.5 % (191/192) |
| failed Variations by class | none |
| failed attempts by class | timeout 1 |
| corrections | none; 0.0 % (0/192) of Variations |
| non-silent | 100.0 % (192/192) |
| no clipping | 100.0 % (192/192) |
| no NaN | 100.0 % (192/192) |
| loudness in −18 LUFS ± 6, with the level correction | 95.8 % (184/192) |
| loudness in −18 LUFS ± 6, without it (as the model made them) | 47.4 % (91/192) |
| Variations the level correction changed | 52.6 % (101/192) |
| language en | 100.0 % (144/144) |
| language it | 100.0 % (8/8) |
| language fr | 100.0 % (8/8) |
| language es | 100.0 % (8/8) |
| language de | 100.0 % (8/8) |
| language ja | 100.0 % (8/8) |
| language zh-Hans | 100.0 % (8/8) |
| mean distance between Variations | 0.6075 |
| noise floor | 0.3043 |
| latency per Variation, median / p90 | 11.3 s / 14.4 s |
| tokens, Variations | 1656992 input (1023326 cached), 178902 output |
| tokens, noise-floor repeats | 413600 input (413456 cached), 44698 output |
| cost estimate | $3.6473, repeats included, from the given prices |

Calls that failed without a final event (timeout, runaway, network) report no tokens, so tokens and cost are lower bounds.

## Contract levers

- Directions: Variations are 0.6075 apart on average against a noise floor of 0.3043; 100.0 % (48/48) of Generations are above their own. "Clearly distinct" needs blind listening (pnpm eval:listen).
  - timbre: 0.5509 from Variation 1 against a noise floor of 0.3043 (48 Generations), clears the noise floor
  - movement: 0.6310 from Variation 1 against a noise floor of 0.3043 (48 Generations), clears the noise floor
  - space: 0.4666 from Variation 1 against a noise floor of 0.3043 (48 Generations), clears the noise floor
- Runaway aborts: 0. Attempts that reached the output cap: 0 (a runaway the whitespace rule missed would be here). Whether an aborted answer would have been valid cannot be seen from a run.
- One automatic retry: success 99.5 % (191/192) without it, 100.0 % (192/192) with it; not judged (unconstrained mode is not what the app sends).
- Schema-rejection fallback: pass: success after retry in forced unconstrained mode 100.0 % (192/192), needs ≥ 90 %.
- Loudness correction: not judged (unconstrained mode is not what the app sends); 52.6 % outside the window without it (47.4 % (91/192) inside); the correction changed 52.6 % (101/192) of the Variations; 4.2 % outside the window with the correction.
- Refinement: Variations with a restored (undeclared) Macro or Pattern change: 0.0 % (0/24). The keyword baseline needs blind listening (pnpm eval:listen).
- Leading design intent field: not judged, it needs an A/B of two contractVersions and blind listening.
- Mid-tier vs cheap: not judged, it needs the runs of both tiers and blind listening.
