# Evaluation run: gpt-6.2-sol

| promptSetVersion | contractVersion | schemaVersion | provider | model | effort |
|---|---|---|---|---|---|
| 1 | c1-e7a4fab0 | 1 | openai | gpt-6.2-sol | low |

Started 2026-12-20T12:50:34.503Z.

## Default bar: pass

| criterion | bar | measured | status |
|---|---|---|---|
| success after retry | ≥ 98 % | 100.0 % (192/192) | pass |
| loudness in window | ≥ 90 % | 93.2 % (179/192) | pass |
| language, per language | ≥ 95 % | en 100.0 % (144/144), it 100.0 % (8/8), fr 100.0 % (8/8), es 100.0 % (8/8), de 100.0 % (8/8), ja 100.0 % (8/8), zh-Hans 100.0 % (8/8) | pass |
| usable | ≥ 60 % | 61.4 % (108/176) | pass |
| mean fit | ≥ nearest-neighbour baseline + 0.5 | 3.34 against 2.50 (38 Generations) | pass |
| median latency per Variation | ≤ 20 s | 11.2 s | pass |

## Selectable bar: pass

Success after retry ≥ 90 %: 100.0 % (192/192).

## Blind listening

220 of 220 items scored. Stress Prompts are not listened to.

|  | model | baseline | Generations |
|---|---|---|---|
| mean fit, new Prompts (nearest-neighbour) | 3.34 | 2.50 | 38 |
| mean fit, Refinements (keyword rules) | 3.38 | 3.17 | 6 |

Usable: 61.4 % (108/176) of Variations. Clearly distinct: 90.9 % (40/44) of Generations.
Factory Patches with a curated Prompt for the nearest-neighbour baseline: 24 of 24 needed for a verdict.

## Automatic metrics

| metric | value |
|---|---|
| Variations | 192 |
| success after retry | 100.0 % (192/192) |
| success on the first attempt | 100.0 % (192/192) |
| failed Variations by class | none |
| failed attempts by class | none |
| corrections | none; 0.0 % (0/192) of Variations |
| non-silent | 99.5 % (191/192) |
| no clipping | 100.0 % (192/192) |
| no NaN | 100.0 % (192/192) |
| loudness in −18 LUFS ± 6, with the level correction | 93.2 % (179/192) |
| loudness in −18 LUFS ± 6, without it (as the model made them) | 51.6 % (99/192) |
| Variations the level correction changed | 47.9 % (92/192) |
| language en | 100.0 % (144/144) |
| language it | 100.0 % (8/8) |
| language fr | 100.0 % (8/8) |
| language es | 100.0 % (8/8) |
| language de | 100.0 % (8/8) |
| language ja | 100.0 % (8/8) |
| language zh-Hans | 100.0 % (8/8) |
| mean distance between Variations | 0.6006 |
| noise floor | 0.3251 |
| latency per Variation, median / p90 | 11.2 s / 14.3 s |
| tokens, Variations | 1667168 input (1041111 cached), 177152 output |
| tokens, noise-floor repeats | 416144 input (416000 cached), 44873 output |
| cost estimate | $3.6184, repeats included, from the given prices |

Calls that failed without a final event (timeout, runaway, network) report no tokens, so tokens and cost are lower bounds.

## Contract levers

- Directions: Variations are 0.6006 apart on average against a noise floor of 0.3251; 93.8 % (45/48) of Generations are above their own. Clearly distinct by ear: 90.9 % (40/44) of Generations, pass (needs ≥ 80 %).
  - timbre: 0.5775 from Variation 1 against a noise floor of 0.3251 (48 Generations), clears the noise floor
  - movement: 0.6273 from Variation 1 against a noise floor of 0.3251 (48 Generations), clears the noise floor
  - space: 0.4443 from Variation 1 against a noise floor of 0.3251 (48 Generations), clears the noise floor
- Runaway aborts: 0. Attempts that reached the output cap: 0 (a runaway the whitespace rule missed would be here). Whether an aborted answer would have been valid cannot be seen from a run.
- One automatic retry: success 100.0 % (192/192) without it, 100.0 % (192/192) with it; with one retry the model reaches the bar of ≥ 98 %.
- Schema-rejection fallback: not judged: run again with --unconstrained. Calls that fell back in this run: 0.
- Loudness correction: 48.4 % outside the window without it (51.6 % (99/192) inside); the correction changed 47.9 % (92/192) of the Variations; 6.8 % outside the window with the correction. The default bar uses the corrected figure; the correction is needed (more than 10 % outside without it).
- Refinement: Variations with a restored (undeclared) Macro or Pattern change: 0.0 % (0/24). Mean fit 3.38 against 3.17 for the keyword baseline (6 Generations).
- Leading design intent field: not judged, it needs an A/B of two contractVersions and blind listening.
- Mid-tier vs cheap: not judged, it needs the runs of both tiers and blind listening.
