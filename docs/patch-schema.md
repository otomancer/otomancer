# Patch schema — v1 (draft)

Status: draft from *Synthesis engine architecture and Patch schema*. Revised after *Engine sound prototype* was listened to; any revision before the first public release of the app stays `schemaVersion: 1` (decided at spec handoff: the schema freezes at release, not when the spec ships).

This document describes the schema; per *Application architecture and module boundaries* ([architecture](architecture.md#patch-schema-as-single-source)) the single source is a machine-readable definition in `schema/`, from which the JSON Schema given to the LLM, the manual editor metadata, TS types, validation and the core's binary layout are generated, and this file is generated from it or checked against it. Every row has an id, type, range, unit, curve, default and a one-line meaning (the meaning becomes the JSON Schema `description`).

## Engine at a glance

Per voice: **Osc A** and **Osc B** (wavetable, B phase-modulates A) + **Noise** → **Filter** (state-variable, continuous LP→BP→HP morph, 12/24 dB) → **Amp** (Amp Env) → pan.
Modulation: **Amp Env**, **Mod Env**, **LFO1** (per voice), **LFO2** (global), **Drift** (per-voice slow random), hardwired routes (Mod Env→cutoff, velocity→amp/cutoff, keytrack→cutoff) plus **6 modulation slots**.
Global effects, fixed order: **Drive → Chorus → Delay → Reverb → Tone**, then a fixed output limiter (not a parameter).

Rates: oscillators, FM, filter, Amp Env and effects run per sample; modulation slots, Mod Env, LFOs and parameter changes are evaluated every 32 samples with linear smoothing on amplitude, cutoff and wavetable position, and on Macro positions and the Morph position (so 7-bit MIDI CCs do not zipper; [Input mapping v1](input.md#bindings-and-midi-learn)).

## Container

```json
{
  "schemaVersion": 1,
  "name": "Lunar Squirrels",
  "tempo": 72,
  "engine": { "voice": {…}, "oscA": {…}, "oscB": {…}, "noise": {…}, "filter": {…},
              "ampEnv": {…}, "modEnv": {…}, "lfo1": {…}, "lfo2": {…},
              "mod": [ {…} × 6 ], "fx": { "drive": {…}, "chorus": {…}, "delay": {…}, "reverb": {…}, "tone": {…} } },
  "macros":  [ { "name": "Squirrel chatter", "value": 0, "targets": [ { "param": "lfo1.rate", "amount": 45 }, … ] } × 4 ],
  "pattern": { "mode": "arp", "root": 48, "chord": [0, 7, 12, 15], "order": "up-down", "octaves": 2,
               "division": "1/16", "swing": 20,
               "steps": [ { "offset": 0, "velocity": 90, "gate": 50, "probability": 100 }, … ] }
}
```

- Closed key set, fixed key order (as listed below). Unknown keys are rejected, never remapped.
- `mod` is always exactly 6 slots; an unused slot is `{ "source": "none", "destination": "none", "amount": 0 }`.
- Enum values are stable lowercase strings in JSON; integer indices exist only in the core's binary blob.
- Prompt, model, date and Explanation are not in the Patch. They belong to the Generation and are copied as provenance into the Library entry, beside the Patch ([Library](library.md#library-entry)).

## Conventions

- **Units are real**: Hz, ms, s, dB, st (semitones), ct (cents), oct (octaves), % (0–100 or −100…+100 for bipolar amounts).
- **Curve** says how the normalized 0–1 position maps to the range: `lin`, `log` (equal ratio per step; used for times and frequencies; needs a minimum above 0), `log0` (for times whose range starts at 0: `v = max · (2^(10x) − 1) / (2^10 − 1)`, so x = 0 gives exactly 0 and the rest behaves like `log`), `int` (integer steps), `—` for enums/bools. Macros and Morph work in this normalized space.
- **Continuous over enum** wherever it costs little; enums only for inherently categorical choices.
- Out-of-range values are clamped by the app and reported; they are never silently remapped to another key.

## Parameters (83)

### voice (6)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `voice.mode` | enum | `poly`, `mono`, `legato` | — | — | `poly` | Polyphonic, monophonic retriggering, or monophonic without retrigger on overlapping notes. |
| `voice.glide` | float | 0–2000 | ms | log0 | 0 | Portamento time between notes (mono/legato; in poly, slides from the last note played). |
| `voice.level` | float | −24…+6 | dB | lin | −14 | Overall Patch loudness before effects. |
| `voice.bendRange` | int | 0–24 | st | int | 2 | Pitch-bend range up and down. |
| `voice.drift` | float | 0–30 | ct | lin | 3 | Slow random per-voice pitch wander, for analog-like life. |
| `voice.panSpread` | float | 0–100 | % | lin | 20 | How far successive voices are spread across the stereo field. |

Init's `voice.level` default is −14 dB, not 0: it is what puts Init at −18 LUFS ± 1 on the standard loudness test signal (see [Factory Patches, Loudness reference](factory-patches.md#loudness-reference)); at 0 dB Init measured about −4 LUFS and clipped.

### oscA (7)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `oscA.table` | enum | see [Wavetables](#wavetables) | — | — | `basic-shapes` | Wavetable the oscillator reads. |
| `oscA.position` | float | 0–100 | % | lin | 50 | Position within the wavetable (how the table morphs is listed per table). |
| `oscA.octave` | int | −3…+3 | oct | int | 0 | Octave offset. |
| `oscA.semitone` | int | −12…+12 | st | int | 0 | Semitone offset. |
| `oscA.fine` | float | −50…+50 | ct | lin | 0 | Fine tuning; small opposite offsets on A and B thicken the sound. |
| `oscA.level` | float | 0–100 | % | lin | 80 | Level into the filter. 0 = off. |
| `oscA.fm` | float | 0–100 | % | lin | 0 | How strongly Osc B phase-modulates Osc A: bells, metallic and FM tones. |

### oscB (6)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `oscB.table` | enum | see [Wavetables](#wavetables) | — | — | `basic-shapes` | Wavetable the oscillator reads. |
| `oscB.position` | float | 0–100 | % | lin | 50 | Position within the wavetable. |
| `oscB.octave` | int | −3…+3 | oct | int | 0 | Octave offset (−1 gives a sub-oscillator). |
| `oscB.semitone` | int | −12…+12 | st | int | 0 | Semitone offset (+7 a fifth, +12 an octave; ratios matter for FM). |
| `oscB.fine` | float | −50…+50 | ct | lin | 7 | Fine tuning. |
| `oscB.level` | float | 0–100 | % | lin | 0 | Level into the filter (Osc B can modulate A with level 0). |

### noise (2)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `noise.level` | float | 0–100 | % | lin | 0 | Noise level into the filter. |
| `noise.color` | float | −100…+100 | % | lin | 0 | Spectral tilt: −100 dark/rumbling, 0 white, +100 thin/hissy. |

### filter (7)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `filter.cutoff` | float | 20–20000 | Hz | log | 12000 | Cutoff / centre frequency. |
| `filter.resonance` | float | 0–100 | % | lin | 10 | Emphasis at the cutoff; near 100 it rings. |
| `filter.morph` | float | 0–100 | % | lin | 0 | Response: 0 low-pass, 50 band-pass, 100 high-pass, continuous in between. |
| `filter.slope` | enum | `12db`, `24db` | — | — | `12db` | Gentle or steep filter. |
| `filter.keytrack` | float | 0–100 | % | lin | 50 | How much cutoff follows the played note (100 = fully). |
| `filter.envAmount` | float | −8…+8 | oct | lin | 0 | How far Mod Env moves the cutoff. |
| `filter.velocity` | float | −4…+4 | oct | lin | 0 | How far note velocity moves the cutoff. |

### ampEnv (5)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `ampEnv.attack` | float | 0.5–20000 | ms | log | 5 | Fade-in time. |
| `ampEnv.decay` | float | 1–20000 | ms | log | 300 | Time to fall to sustain. |
| `ampEnv.sustain` | float | 0–100 | % | lin | 80 | Level held while the key is down. |
| `ampEnv.release` | float | 1–30000 | ms | log | 300 | Fade-out after key release. |
| `ampEnv.velocity` | float | 0–100 | % | lin | 50 | How much velocity affects loudness. |

### modEnv (4)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `modEnv.attack` | float | 0.5–20000 | ms | log | 5 | Rise time. |
| `modEnv.decay` | float | 1–20000 | ms | log | 500 | Time to fall to sustain. |
| `modEnv.sustain` | float | 0–100 | % | lin | 0 | Held level. |
| `modEnv.release` | float | 1–30000 | ms | log | 500 | Fall time after release. |

### lfo1 — per voice (6)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `lfo1.shape` | enum | `sine`, `triangle`, `saw`, `square`, `sample-hold`, `smooth-random` | — | — | `sine` | Waveform. |
| `lfo1.rate` | float | 0.01–50 | Hz | log | 4 | Speed when not synced. |
| `lfo1.sync` | bool | — | — | — | false | Lock speed to the tempo (uses `division`). |
| `lfo1.division` | enum | see [Divisions](#divisions) | — | — | `1/4` | Synced speed. |
| `lfo1.retrigger` | bool | — | — | — | true | Restart the cycle on each note. |
| `lfo1.fadeIn` | float | 0–10000 | ms | log0 | 0 | Time for the LFO to reach full depth after note-on (delayed vibrato). |

### lfo2 — global (4)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `lfo2.shape` | enum | same as `lfo1.shape` | — | — | `triangle` | Waveform. |
| `lfo2.rate` | float | 0.01–50 | Hz | log | 0.1 | Speed when not synced; shared by all voices, for slow coherent movement. |
| `lfo2.sync` | bool | — | — | — | false | Lock speed to the tempo. |
| `lfo2.division` | enum | see [Divisions](#divisions) | — | — | `4/1` | Synced speed. |

### mod — 6 slots (18)

Each slot `mod[i]`, i = 0…5:

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `mod[i].source` | enum | `none`, `amp-env`, `mod-env`, `lfo1`, `lfo2`, `drift`, `velocity`, `note`, `mod-wheel`, `note-random` | — | — | `none` | What moves the destination. |
| `mod[i].destination` | enum | see table below | — | — | `none` | What is moved. |
| `mod[i].amount` | float | −100…+100 | % | lin | 0 | Depth and direction; 100 % = the destination's full scale. |

Sources: `amp-env`, `mod-env`, `velocity`, `mod-wheel`, `note-random` (fixed random value per note) are unipolar 0…1; `lfo1`, `lfo2`, `drift` are bipolar −1…+1; `note` is bipolar around middle C (C4 = 0, ±5 octaves = ±1).

| destination | full scale at amount ±100 % |
|---|---|
| `none` | — |
| `osc-a-pitch`, `osc-b-pitch` | ±24 st |
| `osc-a-position`, `osc-b-position` | ±100 % of the table |
| `osc-a-level`, `osc-b-level`, `noise-level` | ±100 % |
| `fm` | ±100 % of `oscA.fm` range |
| `filter-cutoff` | ±8 oct |
| `filter-resonance`, `filter-morph` | ±100 % |
| `pan` | full left/right |
| `amp` | ±100 % gain (tremolo) |
| `lfo1-rate` | ±4 oct (÷16…×16) |

### fx (18)

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `fx.drive.amount` | float | 0–100 | % | lin | 0 | Saturation of the summed voices. |
| `fx.drive.mix` | float | 0–100 | % | lin | 100 | Dry/wet. |
| `fx.chorus.rate` | float | 0.05–5 | Hz | log | 0.5 | Ensemble movement speed. |
| `fx.chorus.depth` | float | 0–100 | % | lin | 40 | Ensemble movement depth. |
| `fx.chorus.mix` | float | 0–100 | % | lin | 0 | Dry/wet; widens and thickens. |
| `fx.delay.time` | float | 1–2000 | ms | log | 375 | Echo time when not synced. |
| `fx.delay.sync` | bool | — | — | — | false | Lock echo time to the tempo. |
| `fx.delay.division` | enum | `1/32` … `1/2` of [Divisions](#divisions) | — | — | `1/8D` | Synced echo time; capped at 2000 ms (the `fx.delay.time` maximum) at slow tempos. |
| `fx.delay.feedback` | float | 0–95 | % | lin | 35 | Amount of repeats. |
| `fx.delay.damping` | float | 0–100 | % | lin | 30 | How much each repeat loses brightness. |
| `fx.delay.pingPong` | bool | — | — | — | true | Alternate repeats left/right. |
| `fx.delay.mix` | float | 0–100 | % | lin | 0 | Dry/wet. |
| `fx.reverb.size` | float | 0–100 | % | lin | 50 | Apparent space size. |
| `fx.reverb.decay` | float | 0.2–30 | s | log | 2.5 | Tail length. |
| `fx.reverb.damping` | float | 0–100 | % | lin | 40 | High-frequency absorption; higher is darker. |
| `fx.reverb.preDelay` | float | 0–250 | ms | log0 | 10 | Gap before the tail starts. |
| `fx.reverb.mix` | float | 0–100 | % | lin | 0 | Dry/wet. |
| `fx.tone.tilt` | float | −6…+6 | dB | lin | 0 | Final tilt EQ: negative darker, positive brighter. |

## Macros

Decided in *Macro model*.

`macros` is always an array of exactly **4** Macros:

| field | type | range | meaning |
|---|---|---|---|
| `name` | string | 1–24 characters, UTF-8 | Evocative label named after the Prompt's imagery. Empty in a Patch with no Macros; the UI shows "Macro n". |
| `value` | float | 0–1 | Current Macro position. **Not in the LLM-facing schema**: the app writes 0 on a fresh Generation and keeps the user's position across Refinements. |
| `targets` | array | 0–8 items | What the Macro moves. |
| `targets[j].param` | enum | any `float` parameter id above, including `mod[i].amount`; no `int`, enum or bool | Parameter moved. Unique within one Macro. |
| `targets[j].amount` | float | −100…+100 % | Offset at `value = 1`, as a fraction of the parameter's normalized 0–1 space. |

- **Relative**: the values in `engine` are the base. Effective normalized value = `clamp01(base + Σ amount/100 · value)` over every Macro targeting the parameter, then mapped back through the parameter's curve. Linear, with no per-target curve.
- Macro offsets set the resting value; modulation slots and hardwired routes add on top of it per voice. Macros are global, evaluated at control rate, and are not modulation sources.
- A duplicate `param` within one Macro is rejected, like an unknown key, on import, share URL and factory Patches. LLM output is repaired instead: the duplicate is dropped and reported (see [Generation contract](generation-contract.md#validation-and-repair)). A Macro with no targets is valid and inert.
- MIDI learn bindings (CC → Macro slot, defaults CC 16–19) are an app setting, not part of the Patch ([Input mapping v1](input.md#bindings-and-midi-learn)).
- Binary blob: 4 Macros × 8 target slots, unused slots padded with a `none` target.

## Tempo

Decided in *Pattern model*.

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `tempo` | float | 40–240 | BPM | lin | 120 | Speed for Patterns, synced LFOs and synced delay. |

- Top-level field of the Patch (outside `engine` and `pattern`), because synced LFOs and delay use it even when no Pattern plays. Written by the LLM.
- An external clock (plugin host, later MIDI clock on hardware) always overrides it. The app's **tempo lock** setting (default off) keeps the current tempo when another Patch is loaded.
- v1 web uses the internal clock only. The core receives clock data through an interface (tempo, beat position, transport running) so that host sync and hardware MIDI clock need no core change. A Plugin host's transport gives a Pattern only its timing (tempo, beat position, start on the division grid): it never starts or stops one.
- Not a Macro target.

## Pattern

Decided in *Pattern model*. Every Patch has exactly one `pattern`; `mode: off` disables it.

| id | type | range | unit | curve | default | meaning |
|---|---|---|---|---|---|---|
| `pattern.mode` | enum | `off`, `arp`, `sequence`, `drone` | — | — | `off` | Arpeggiate the note set, play the step sequence on it, hold it as a drone, or nothing. Choose `off` unless the Prompt implies motion, rhythm or a drone. The LLM-facing schema has no `off`: it uses `pattern: null` instead ([Generation contract](generation-contract.md#llm-facing-shape)). |
| `pattern.root` | int | 24–96 | MIDI note | int | 48 | Root of the stored chord, used when the Pattern runs with no keys held. |
| `pattern.chord` | array of int | 1–6 items, each 0–24 | st | — | `[0]` | Stored chord as intervals above `root`, in play order. Unique values. |
| `pattern.order` | enum | `up`, `down`, `up-down`, `as-played`, `random` | — | — | `up` | Arp note order. `as-played` follows key order, or `chord` order for the stored chord. |
| `pattern.octaves` | int | 1–4 | oct | int | 1 | Octave span the arp climbs through. |
| `pattern.division` | enum | `1/32` … `1/1` of [Divisions](#divisions) | — | — | `1/16` | Length of one step. |
| `pattern.swing` | float | 0–100 | % | lin | 0 | Delay of every second step: 0 straight, 100 triplet feel. |
| `pattern.steps` | array | 1–16 items | — | — | one default step | The steps, in order; the array length is the Pattern length. |
| `steps[k].offset` | int | −24…+24 | st | int | 0 | Transposition of the step's note(s). In `arp` it adds to the arpeggiated note (usually 0). |
| `steps[k].velocity` | float | 0–100 | % | lin | 100 | Step velocity; 0 is a rest. Multiplied by the key's velocity (100 % with no key). |
| `steps[k].gate` | float | 1–200 | % | lin | 50 | Note length as a share of the step. Above 100 the note ties into the next step (and glides in `legato`). |
| `steps[k].probability` | float | 0–100 | % | lin | 100 | Chance the step plays: the generative element. |

**Note set** — what a running Pattern plays on: the keys held (or latched, or held by the sustain pedal); when none are, and the Pattern was started with Play, the stored chord (`root` + `chord`).

| mode | behaviour | uses steps |
|---|---|---|
| `off` | Keys play normally; Play does nothing. | no |
| `arp` | Each step plays the next note of the note set (in `order`, across `octaves`), shifted by the step's `offset`. | yes |
| `sequence` | Each step plays **every** note of the note set, shifted by the step's `offset` (one key = classic sequence, a chord = parallel chords). | yes |
| `drone` | Play holds the stored chord until Stop; movement comes from LFOs, Drift and effects. Keys play normally on top of it. | no |

Starting and stopping:

- Loading a Patch never starts the Pattern; it starts only from a gesture.
- **Keys, no Play**: `arp` and `sequence` start at step 1 on the first key and stop when the last key is released (subject to Latch and sustain).
- **Play/Stop** (app transport): the step clock runs freely on the stored chord; keys pressed while it runs replace the note set on the grid, and releasing them returns to the stored chord. With an external clock (Plugin host), Play in Perform mode still starts it; the host's own transport does not.
- **Latch** is a runtime performance control, not stored in the Patch. It works in every mode: with `arp`/`sequence` it holds the Note set, with `off`/`drone` it holds played notes ([Input mapping v1](input.md#holding-notes-keys-sustain-pedal-and-latch)).
- On Stop, or when the note set empties, sounding notes enter their release; they are not cut.

Engine rules:

- Pattern notes go through the same voice allocation as keys, so `voice.mode`, glide and voice stealing apply (in `mono`/`legato` a chord collapses to the last triggered note). Drone voices count against polyphony.
- Steps start on the 32-sample control tick (≤ ~0.7 ms jitter at 48 kHz); a tempo change takes effect from the next step.
- `probability` and `random` order use an RNG that is not stored in the Patch and is reseeded on every start. The core API accepts a seed so tests can make Patterns deterministic.
- Pattern fields are not Macro targets.
- A duplicate value in `chord` is rejected by validation, like a duplicate Macro target (LLM output: dropped and reported).
- With `mode: off` the Patch still holds a minimal valid Pattern (one default step, `chord: [0]`), which the app ignores. The LLM does not write it: in the LLM-facing shape `pattern` is `null` for off, and the mapping fills in the minimal Pattern ([Generation contract](generation-contract.md#llm-facing-shape)). On Refinement the Pattern is kept unless the instruction concerns rhythm, movement or the Pattern: the LLM declares `changesPattern`, and the app restores an undeclared change.
- Binary blob: `chord` padded to 6 and `steps` padded to 16 slots, each with a stored length.

## Morph

Decided in *Morph semantics*. Morph is not stored in the Patch; it blends two whole Patches, A and B, by a runtime **Morph position** 0–1, inside the core. The LLM plays no part in it.

| field kind | live blend at position p | Capture |
|---|---|---|
| `float` (engine, `mod[i].amount` when routing matches, `tempo`) | linear in the parameter's normalized space | interpolated value |
| `int`, enum, bool | A's value below 50 %, B's above (small hysteresis around 50 %) | dominant side |
| `mod[i]` whose `source` or `destination` differs | amount A.amount → 0 over 0–50 %, routing switches at 50 %, amount 0 → B.amount over 50–100 % | dominant side's routing, faded amount |
| `pattern` (whole) | switches as one unit at 50 %, at the next step boundary when running; step counter wraps to the new length | dominant side |
| `macros` | each side's effective normalized values (base + its own Macro offsets) are computed, then blended; Macro knob n moves both sides with one shared position | per slot: union of both sides' targets, amounts interpolated (missing = 0), dominant side's name, live position as `value`; over 8 targets keeps the 8 largest \|amount\| and reports |
| `name` | — | default "<A> × <B>", editable |

- The side that is heard for discrete settings changes to B when the smoothed position passes 0.5 and back to A below 0.49 (a hysteresis of 0.01, so a position resting at 0.5 does not flutter). At exactly 0.5 the side that was already heard stays.
- The Morph position is smoothed at control rate like a Macro position (about 20 ms). Engaging starts at position 0; the core also has an immediate setter, for restoring a saved state and for tests that need a known history.
- Discrete switches reach sounding voices on the next control tick through the same path as a manual edit made while playing.
- `tempo` blends continuously; the tempo lock and an external clock override it as they do on Patch load.
- The core recomputes blended values at control rate only when the position, either Patch or a Macro changes.
- Morph position is never modulated in v1 (no Macro or LFO target); it is MIDI-learnable as an app setting.
- A Macro target that would be added with an amount of exactly 0 (a target that exists on one side only, at position 0 or 1) is left out of a Capture; the report counts only targets dropped because a slot had more than 8.
- A captured Patch is ordinary: it can be edited, refined and exported. Small differences from the live sound caused by per-side clamping of Macro offsets are accepted.

## Divisions

Ordered: `1/32`, `1/16T`, `1/16`, `1/16D`, `1/8T`, `1/8`, `1/8D`, `1/4T`, `1/4`, `1/4D`, `1/2`, `1/1`, `2/1`, `4/1`, `8/1` (T = triplet, D = dotted; `n/1` = n bars). Divisions follow the [Tempo](#tempo).

## Wavetables

32 tables × 32 frames × 2048 samples, mip-mapped, generated at startup from procedural recipes in the core (no asset files). `position` sweeps 0 → 100 % across the frames as described. Names are the enum values. The list was judged by ear in *Engine sound prototype* and kept as is; that prototype's procedural recipes were the starting point for the core's.

| enum | position 0 → 100 % |
|---|---|
| `basic-shapes` | sine → triangle → saw → square (50 % ≈ saw) |
| `pulse-width` | square → narrow pulse |
| `saw-sync` | saw → hard-sync sweep (classic sync lead) |
| `sine-fold` | sine → increasingly wavefolded |
| `harmonics` | fundamental only → saw-like full spectrum (brightness) |
| `hollow` | odd harmonics only, few → many (clarinet-like) |
| `drawbar` | organ registrations, soft → full |
| `vowels` | formants a → e → i → o → u |
| `choir` | breathy vocal formants, closed → open |
| `soft-pad` | warm low harmonics, gently brightening |
| `strings` | string-like spectrum, mellow → bright |
| `brass` | brass formant, soft → blaring |
| `reed` | woodwind/reed, soft → buzzy |
| `pluck` | bright → dull (sweep with Mod Env for plucks) |
| `glass` | sparse high partials, clear → icy |
| `bell` | bell partial set, soft strike → hard strike |
| `chime` | high bright partials, sparse → dense |
| `metallic` | dense clangorous partials |
| `fm-1-1` | 2-op FM 1:1, index 0 → high |
| `fm-1-2` | 2-op FM 1:2, index 0 → high |
| `fm-1-3` | 2-op FM 1:3, index 0 → high |
| `fm-feedback` | single-op feedback FM, sine → noisy saw |
| `phase-distortion` | resonant phase-distortion sweep |
| `resonant-sweep` | spectral peak moving up through the harmonics |
| `comb` | comb-filtered saw, notch spacing sweeping |
| `airy` | weak fundamental, upper partials only (breath, air) |
| `sub` | strong fundamental + octave, clean → slightly driven |
| `growl` | bass formants, closed → open (talking bass) |
| `digital` | stepped, bit-reduced shapes, mild → harsh |
| `noise-band` | random-phase band of partials (pitched noise), narrow → wide |
| `chaos` | seeded random harmonic sets, morphing frame to frame |
| `spectral-swell` | partials fading in from top to bottom (evolving pad) |

## Not in the Patch (fixed by the engine or the app)

- Maximum polyphony: compile-time per target (web 16, Daisy Seed3 8 — to be measured).
- Voice stealing: oldest released voice first, then oldest; 2–5 ms fade.
- Output limiter: fixed, non-parametric.
- Master volume: an app control.
- Control-rate interval (32 samples), smoothing times, wavetable recipes, gain staging inside the voice.
- Engine response constants, settled in *Engine sound prototype*:
  - `oscA.fm` at 100 % is a phase-modulation index of 2π rad (one cycle of Osc A's phase per unit of Osc B output);
  - implementation constants of the oscillators and sources (ticket 05, not from the prototype):
  - Osc A and Osc B read their tables with cubic interpolation inside a frame and linear interpolation between neighbouring frames; the mip level is chosen per note so that no harmonic is above Nyquist (mip *m* holds the first 256 >> *m* harmonics in 2048 >> *m* samples). The tables take about 17 MB of static storage (on the Daisy Seed they must live in the 64 MB external SDRAM, to be confirmed on the board) and are generated by FFT from per-table recipes. Every frame is normalized to a peak of 1, so a position sweep changes timbre, not level. The mip level follows Osc A's own pitch, so strong FM can still alias. The factory FM Patches' 48 kHz loudness includes that aliasing (midnight-chandelier about 7.7 LU and sporelight-planet about 2.8 LU louder than an alias-free reference); FM oversampling is deliberately not done (Daisy cost, and it would change every FM Patch), and midnight-chandelier still moves 2.4 LU between 192 and 384 kHz;
  - `noise.level` 100 % is uniform white noise with the same peak as a table. `noise.color` tilts it with a one-pole low-pass (−100 % reaches 80 Hz) or high-pass (+100 % reaches 12 kHz); 0 % is unfiltered, and the RMS level is kept constant across colours. The noise level is independent of the sample rate (the gain carries sqrt(rate / 48 kHz), exactly 1 at 48 kHz), so its density per Hz is the same at every rate. Each voice has its own noise generator;
  - `voice.drift` is white noise through two one-pole low-passes at 0.15 Hz, per voice, scaled to swing about ± the parameter value in cents (clamped to it);
  - envelope attack is an RC-shaped rise (towards 1.3, stopping at 1), so it is fast at first and then slows; `attack` is the time to reach full level;
  - envelope `decay` is the time to fall to sustain: an exponential fall that has closed all but 0.1 % (−60 dB) of the distance from full level to the sustain level after `decay`, where the stage ends; `release` is the time to fall by 60 dB (to silence);
  - `filter.resonance` 0–100 % maps exponentially to Q 0.5–25; the 24 dB slope is two cascaded stages, the first with a fixed low Q (1/√2);
  - the filter is a trapezoidal-integrator state-variable filter; `filter.morph` crossfades low-pass (0) → band-pass (50) → high-pass (100), the band-pass scaled so that its centre has unity gain at any resonance. The cutoff in octaves is `keytrack · (pitch − C4) / 12 + envAmount · Mod Env + velocity · velocity (0–1)`, clamped to 20 Hz … min(20 kHz, 0.45 · sample rate) and smoothed linearly at control rate. Keytrack follows the gliding pitch, not the bend;
  - `voice.glide` is linear in semitones over the glide time (the whole distance takes that long). Poly glides from the last note played; mono and legato glide from where the voice is;
  - mono keeps the keys held (last note wins): the voice retriggers both envelopes from their current level on every new note, and also returns to the previous held key, with a retrigger, when the sounding key is released. Legato does the same without restarting the envelopes while a key is down; with nothing held a new note starts the envelopes. Releasing the last key releases the voice;
  - `voice.panSpread`: each new voice gets a fixed pan position from a golden-ratio sequence (successive notes land on different, mostly opposite sides), scaled by the spread, with an equal-power law that leaves a centred voice at unity gain;
  - the mod wheel arrives as a normalized 0…1 value (`llm_mod_wheel`); pitch bend arrives as a normalized −1…+1 value (`llm_pitch_bend`) and moves every voice by that fraction of `voice.bendRange` semitones;
  - modulation (ticket 08), all evaluated every 32 samples; every destination is smoothed linearly over the next interval (the oscillator phase increment included, so vibrato is not stepped):
    - **LFO shapes**, bipolar −1…+1: `sine` and `triangle` start at 0 and rise; `saw` rises from −1 to +1; `square` is +1 for the first half of the cycle, then −1; `sample-hold` holds a random value for each cycle; `smooth-random` joins random values with a smoothstep curve. Random values come from a per-LFO integer generator, so every target agrees;
    - **LFO1** is per voice. With `retrigger` on, its cycle restarts at phase 0 with each note (a mono or legato voice restarts it exactly when it restarts its envelopes); with it off, a new voice joins a free-running clock of LFO1 at the clock's phase, and the voice's random shapes still draw their own values. `fadeIn` is a linear ramp of the LFO1 output from 0 to full depth over that time, restarting with the cycle. **LFO2** is global, free-running from engine start, and never restarts;
    - **Synced LFOs** run one cycle per division at the Patch `tempo` (the Divisions list gives the beats: `1/4` is 1 beat, `1/4D` 1.5, `1/4T` 2/3, `n/1` is 4n); free rates ignore the tempo. Rates are capped at 1000 Hz;
    - **Sources**: `amp-env` and `mod-env` are the envelope values, `velocity` is 0…1, `note` is the gliding pitch (not the bend) with C4 = 0 and ±60 semitones = ±1 (clamped), `mod-wheel` is set with `llm_mod_wheel` (0…1, clamped, NaN ignored, kept across notes), `note-random` is drawn once per note (also for a note a mono voice takes over), `drift` is the Drift wander of the voice (±1, independent of `voice.drift`, which only scales the pitch effect);
    - **Slots add**: every slot with a source and a destination contributes source × amount; contributions to one destination sum, in units of its full scale, on top of the Patch value, the hardwired routes and the Macro offsets, and the result is clamped to the destination's range where it has one. Percentage destinations (`osc-*-level`, `noise-level`, `fm`, `filter-resonance`, `filter-morph`) add percentage points to the parameter; positions add a fraction of the table; `filter-cutoff` adds octaves to the same sum as keytrack, `envAmount` and `velocity`; `pan` adds to the voice's own pan position (±1 is hard left or right), equal power; `amp` is a gain of 1 + value, clamped to 0…2; pitch adds cents to the oscillator's tuning. `lfo1-rate` scales LFO1's rate by 2^(4 · value) and sees LFO1's own previous output, one interval late, if LFO1 feeds it;
  - dry/wet `mix` is equal-power for chorus, delay and reverb (gains cos and sin of `mix` · 90°), and linear for drive; a mix of 0 is exactly the dry signal;
  - effects (ticket 07), all in-house, with no DaisySP module adopted; parameter changes are ramped over each 32-sample control interval:
    - **Drive**: a `tanh` saturator with 0–30 dB of pre-gain (`amount`), compensated by the square root of that gain; `amount` 0 is a bypass whatever the mix;
    - **Chorus**: two modulated taps per channel around 10 ms, swinging up to ±5 ms (`depth`), the channels a quarter period apart; the wet signal is the two taps summed at −3 dB each;
    - **Delay**: a stereo line, smoothed time changes (about 4 Hz glide), a one-pole low-pass in the feedback path (`damping` 0 % ≈ transparent, 100 % ≈ 800 Hz). Ping-pong feeds the mono sum of the input into the left line and crosses the feedback, so repeats alternate L, R, L… The synced time is the division in beats at the Patch `tempo` (a free `fx.delay.time` ignores both), capped at 2000 ms;
    - **Reverb**: mono pre-delay, then an FDN of 8 lines (Householder feedback matrix, mutually prime lengths of about 23–57 ms at `size` 50 %, scaled 0.35× to 1.65× over `size`), with a slowly modulated read position per line, a one-pole damping low-pass per line and a per-line gain that gives −60 dB after `decay`. Left and right take alternate lines. The 4-line lite option (`-DLLM_REVERB_LINES=4`) keeps every other line;
    - **Tone**: the signal split by a one-pole low-pass at 1 kHz; the low band gets −`tilt` dB and the high band +`tilt` dB, so the response tilts by 2 · `tilt` dB between the extremes; 0 is exactly transparent.
  - the **output limiter** is a lookahead brick-wall limiter with a −1 dBFS ceiling (headroom for inter-sample peaks), 1.5 ms lookahead (the whole output is delayed by that much), 100 ms release and a final clamp to ±1. Non-finite samples are silenced at the input of the effects, so one bad sample cannot poison a feedback path.
- No automatic loudness normalization in the core. Consistent loudness across Patches comes from factory Patches and the few-shot set being levelled to a common reference (−18 LUFS, [Factory Patches, Loudness reference](factory-patches.md#loudness-reference)), and is checked offline (*Test and evaluation strategy*).
- Tempo lock and Latch: app/runtime controls (see [Tempo](#tempo) and [Pattern](#pattern)).
- MIDI learn bindings for Macros and for the Morph position: app settings; default map CC 16–19 (Macros) and CC 20 (Morph position), which is also the fixed map for plugin and hardware builds.
- Morph position and the second Morph Patch: runtime state (see [Morph](#morph)).

## Versioning rule

- The rule applies from the first released schema: `schemaVersion: 1` freezes at the app's first public release. Until then, during implementation, v1 is a draft and is edited in place, since no user Patches exist yet.
- `schemaVersion` is an integer; **every** change to a released schema increments it.
- The app ships a chain of pure migrations N → N+1 (TypeScript); a Patch is migrated to the current version before it reaches the core. The core knows only the current version.
- A new parameter gets a default that **preserves the sound** of older Patches.
- Removed ids are never reused.
- The core's flat binary Patch (for hardware delivery) carries the same version number; its layout is generated from the schema definition (see [architecture](architecture.md#ts--core-boundary)).
- The binary layout is **append-only** across versions ([ADR 0003](adr/0003-plugin-state-json-plus-append-only-blob.md)): a new version may only add fields at the end, each with its schema default. `schema/layout-history.json` records the layout of every `schemaVersion` (written by `pnpm generate`, committed). The generator fails the build when the definition reorders, removes or retypes a recorded field, adds one anywhere but the end, or changes the layout without raising `schemaVersion`. The core loads a blob of an older `schemaVersion`, which is shorter, by filling the appended fields with their defaults (`llm_load_patch_sized`); a longer blob, or one from a newer `schemaVersion`, is rejected. A change that alters the meaning of an existing field, rather than adding one, still needs a C++ migration of the blob, and the generator makes such a change fail.

## Implementation notes

- DaisySP (MIT modules only, vendored; the LGPL submodule is not used): Svf, Adsr, OnePole, Chorus, DelayLine, Overdrive, WhiteNoise, Limiter. As built, no DaisySP module is vendored yet: the filter, envelopes, noise and the whole effects chain are written in-house, since each needed behaviour DaisySP's version does not give (exact response shapes, a limiter that guarantees full scale). A `ctest` check keeps the LGPL submodule out of the tree.
- Written in-house: wavetable oscillator with phase modulation and mip-maps; 8-line modulated FDN reverb (4-line "lite" option on small targets, `LLM_REVERB_LINES`); Drift; the lookahead output limiter.
- Every adopted module's cost is measured on the Daisy as part of the test strategy.
