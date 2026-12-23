# Otomancer

A playable synthesizer whose sound is generated from a free-text description: a language model translates the description into settings for a fixed synthesis engine.

## Language

**Prompt**:
The free-text description of a sound the user wants, e.g. "lunar landscape with alien squirrels".
_Avoid_: query, description, input text

**Reference image**:
An image the user attaches to a Generation to inspire its sound, with or without a Prompt; where the two disagree, the Prompt wins. It suggests mood, matter, light and movement; it is not read as technical data, such as a screenshot of another synthesizer.
_Avoid_: attachment, photo, visual prompt

**Image reading**:
What one Variation took from the Reference image, in a sentence or two of mood, matter, light and movement; it never identifies or describes the people shown. It stands for the image wherever the image itself is not kept or sent, such as in Provenance and in a Refinement.
_Avoid_: caption, description, image analysis

**Patch**:
The named, complete set of parameter values for the Engine; what is loaded and played.
_Avoid_: preset, timbre, sound, config

**Engine**:
The fixed synthesis architecture whose settings a Patch supplies; the same on every target.
_Avoid_: synth, architecture, model

**Patch schema**:
The versioned definition of every Patch parameter: its id, type, range, unit, curve, default and meaning.
_Avoid_: preset format, parameter list

**Generation**:
The record binding a Prompt, a Reference image or both, or a Refinement instruction, to the Variations produced from it, with the model, date and Patch-schema version used.
_Avoid_: spell, result, output

**Macro**:
One of the four performance controls stored in every Patch, named after the Prompt's imagery, that shifts several Patch parameters at once, each by its own amount relative to the Patch's values.
_Avoid_: knob, meta-parameter, smart control

**Pattern**:
The musical behaviour stored in every Patch — arpeggio, sequence, drone, or off — that plays the Patch by itself or from held notes, in time with the Tempo. Loading a Patch never starts it, and neither does a Plugin host's transport, which only gives it the timing.
_Avoid_: sequence (as a general term), loop, scene

**Tempo**:
The speed, in beats per minute, that Patterns and tempo-synced LFOs and delay follow; stored in each Patch and overridden by an external clock or by the user's tempo lock.
_Avoid_: BPM (as a name), clock speed

**Note set**:
The notes a running Pattern works on: the keys held (or latched), or, when none are, the chord stored in the Pattern.
_Avoid_: chord (for held keys), input notes

**Latch**:
The runtime performance switch that keeps released keys held until a new key is played after all were released, which starts a fresh set; it feeds the Note set when a Pattern runs and holds the notes otherwise. Not stored in any Patch.
_Avoid_: hold (as a name), sustain (that is the pedal)

**Refinement**:
A follow-up instruction ("darker", "more squirrels") applied to a Patch — usually one from a Generation, but also a captured, factory or hand-edited one — producing a new Generation.
_Avoid_: edit, tweak, iteration

**Variation**:
One of the 1–4 alternative Patches a Generation produces from the same Prompt or instruction, each with its own Explanation, for the user to choose from.
_Avoid_: candidate, alternative, take

**Morph**:
A live blend between two Patches, A and B, set by a Morph position from 0 (all A) to 1 (all B): continuous settings glide, discrete settings switch halfway. The LLM plays no part in it; B may come from any source, including a new Generation.
_Avoid_: crossfade, interpolation, morph between Prompts

**Morph position**:
The runtime control, 0–1, that sets how far a Morph has moved from A towards B; not stored in any Patch.
_Avoid_: morph amount, blend knob

**Capture**:
Freezing what a Morph currently sounds like into a new, ordinary Patch that remembers its two parent Patches and the Morph position.
_Avoid_: snapshot, bake, render

**Explanation**:
The LLM's account of why it chose a Patch's settings, attached to one Variation of a Generation.
_Avoid_: rationale, description

**Factory Patch**:
A Patch that ships with the app, read-only, with a curated Prompt and Explanation; a few of them also serve the LLM as worked examples.
_Avoid_: preset, default sound, built-in

**Library**:
The user's collection of Library entries — every Variation kept as history, favourites, captured, imported, saved and factory Patches — together with the record of each Generation. The web app and the Plugin each keep their own Library, shared by every Plugin instance on the machine; entries move between the two only by export, import and share URLs.
_Avoid_: bank, collection, preset browser

**Library entry**:
One Patch in the Library with its origin — a Variation of a Generation, a Capture, a factory Patch, an imported Patch, or a saved edit — and its provenance: the Prompt and the story that produced it. Its sound and provenance never change once stored (saving an edit makes a new entry); only its name and favourite mark can.
_Avoid_: preset, item, slot

**Provenance**:
Where a Library entry's sound came from, frozen as text when the entry is made: the Prompt, the Image reading and any Refinement instructions, the Explanation and model, or the parents of a Capture, or the Patch a saved edit started from.
_Avoid_: history, lineage, metadata

**Generate mode**:
The app's view for designing a sound: the Generation thread, the Library and the full parameter editor. It is the default at start-up.
_Avoid_: edit mode, design view, studio

**Perform mode**:
The app's view for playing a sound: large Macros, Morph, Pattern and keyboard, with no parameter editor. Switching between modes never interrupts sound or state.
_Avoid_: live mode, play view, stage mode

**UI language**:
The language the app shows its interface and factory text in — English, Italian, French, Spanish, German, Japanese or Simplified Chinese. It does not decide the language of what the LLM writes, which follows the Prompt or the Refinement instruction.
_Avoid_: locale, app language

**Plugin**:
Otomancer built as an instrument that a Plugin host loads (CLAP, VST3). It takes notes and returns stereo audio; it never processes incoming audio or sends notes out.
_Avoid_: VST (as a general name), extension, native app, standalone

**Plugin host**:
The DAW, or other program, that loads the Plugin, sends it notes, Tempo and transport, and saves its state with the project.
_Avoid_: host (alone, it is ambiguous), DAW (as the general term)
