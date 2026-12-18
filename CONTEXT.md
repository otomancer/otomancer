# LLM Synth

A playable synthesizer whose sound is generated from a free-text description: a language model translates the description into settings for a fixed synthesis engine.

## Language

**Prompt**:
The free-text description of a sound the user wants, e.g. "lunar landscape with alien squirrels".
_Avoid_: query, description, input text

**Patch**:
The complete set of parameter values for the synth's fixed engine architecture; what is loaded and played.
_Avoid_: preset, timbre, sound, config

**Generation**:
The record binding a Prompt to the Patch produced from it, with the model, date and Patch-schema version used.
_Avoid_: spell, result, output

**Macro**:
A control created together with a Patch, named after the Prompt's imagery, that moves several Patch parameters at once.
_Avoid_: knob, meta-parameter, smart control

**Pattern**:
A generated musical behaviour — arpeggio, sequence or drone — that plays a Patch by itself or from held notes.
_Avoid_: sequence (as a general term), loop, scene

**Refinement**:
A follow-up instruction ("darker", "more squirrels") applied to an existing Generation, producing a new Generation.
_Avoid_: edit, tweak, iteration

**Variation**:
One of several alternative Patches produced from the same Prompt for the user to choose from.
_Avoid_: candidate, alternative, take

**Morph**:
A continuous blend between two Patches.
_Avoid_: crossfade, interpolation

**Explanation**:
The LLM's account of why it chose a Patch's settings, attached to its Generation.
_Avoid_: rationale, description

**Library**:
The user's collection of saved Generations: history, favourites, imported and factory Patches.
_Avoid_: bank, collection, preset browser
