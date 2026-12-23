# UI layout and interaction flow — v1 (draft)

Status: decided in *UI layout and interaction flow* by reacting to a throwaway prototype (variant D). Builds on [Application architecture v1](architecture.md) and [Patch schema v1](patch-schema.md). The prototype fixes layout and flows, not visual style.

## Two modes

The app has two modes over one shared state. Each mode suits a different job.

- **Generate mode**: designing a sound. It is conversation-first: Prompt, Generation, Variations, Refinement and Explanation, with the full editor next to them. It is the default at start-up.
- **Perform mode**: playing a sound. It is instrument-first: Macros, Morph, Pattern, visualizations and a large keyboard. The parameter editor is not shown.

A mode switch is always visible in the top bar; its shortcut is `-` ([Input mapping v1](input.md#shortcuts)). Switching mode changes only the view. It never interrupts sound or state: the current Patch, Macro positions, the running Pattern, the Morph state, held and latched notes, and the Prompt text being typed all stay as they are. A future plugin build will likely open in Perform mode. That is recorded as a constraint here, not specified.

## Shared top bar

The top bar appears in both modes. From left to right, after the app's name:

- the mode switch;
- the Patch name with its provenance, taken from the Library entry: the Prompt and model of a Generation, "Refinement: …", the parents of a Capture, Factory, Imported, or a saved edit;
- a marker when the Patch is edited and unsaved;
- live indicators: "▶ Pattern" while the Pattern runs, "⇄ Morph n %" while Morph is engaged;
- undo/redo, favourite, Save, Share (one toggle, "include provenance", off by default; see [Library](library.md#share-via-url));
- the keyboard-focus indicator ("keys → notes" / "keys → typing") and the MIDI indicator ([Input mapping v1](input.md#access-and-devices));
- Settings.

In Perform mode the Patch name is flanked by ◀ ▶, which step through the Library under the rail's active filter, and a Library button opens a drawer.

## Generate mode

The screen has three columns.

1. **Library rail.** It holds "+ New sound", search, and filters (All, History, Favourites, Factory, Captured, Imported, Saved). Each row has a favourite star, a "use as Morph B" button (shown while Morph is engaged) and Share. Import and Export sit at the bottom. Clicking a row loads that Patch (one undo step). A row can be renamed in place; its sound and provenance never change ([Library](library.md#library-entry)). Search covers name, Prompt, Explanation and Macro names.
2. **Thread.** Each turn is one Generation: the user's Prompt or Refinement, tagged "New sound" or "Refine · <Patch>", then the result.
   - **While the Generation runs**, each Variation card shows streaming progress: "engine n/83", then Macros → Pattern → Explanation ([Generation contract](generation-contract.md#streaming-and-progress)). Audio keeps playing and the current Patch is untouched until a Variation completes.
   - **On failure**, the turn shows an error with Retry. Nothing changes.
   - **On success**, the turn shows:
     - the Variations as cards: name, the four Macro names, Osc A table, Pattern mode and tempo, and a procedural cover (see *Visualizations*);
     - the Explanation of the chosen Variation;
     - any validation report (clamped or truncated values, a level correction with the loudness before and after);
     - for a Refinement, the list of changed parameters (before → after);
     - buttons for Favourite and "Morph with current".
   - **Choosing a Variation**: the first Variation to complete is loaded, unless the user has already picked another card ([Generation contract](generation-contract.md#variations)). Clicking another card auditions it by making it current. Applying the Generation is one undo step, and switching between its Variations adds no further steps. Every Variation is kept in the Library as history.
   - **Composer**: a New sound / Refine "<current Patch>" toggle, a Prompt box, an **Add an image** button, a Variations count (1–4) and Generate/Refine. Enter sends and Esc leaves the box.
   - **Reference image** ([Reference image](reference-image.md#attaching-an-image)): a file picker, paste and drag and drop (the Plugin window has the picker only) attach one image, shown as a thumbnail with Remove and a one-line disclosure naming the provider. Generate needs a Prompt, an image or both. A second image replaces the first; while the composer is set to Refine, attaching is not offered and an attached image is kept, not sent. Attaching, replacing and removing are announced. A file dropped elsewhere on the page never navigates away. An image turn shows its thumbnail in the thread and the **Image reading** on each card; a model that refuses the image gives a card with "Change model" and, with a Prompt, "Generate from the text alone".
3. **Design panel.** From top to bottom:
   - the 4 Macro knobs, each with *edit* and *assign* (🎯), next to a mini scope and a level meter;
   - the Macro editor when open: rename, list of targets with bipolar amount sliders and remove buttons, a target count out of 8;
   - tabs **Edit · Pattern · Morph**;
   - the on-screen keyboard.

**Edit** is a table of all 83 parameters. Each row has the id and its one-line meaning (from the schema), a base-value control (slider, select or toggle), the value, and the **effective** value (base plus Macro offsets) when it differs. Dots mark the Macros that target the parameter. The table has search over id and meaning, group filters, and "changed only" (differs from default or has a Macro offset).

**Assigning a Macro target**: arm a Macro (🎯), then move any `float` parameter. The movement becomes that Macro's offset and the parameter's base stays put. Armed controls are outlined in the Macro's colour, a banner names the armed Macro, and Esc or Done disarms it. Moving a non-float parameter while armed is refused with a message.

**Pattern tab**: Play/Stop, Latch, tempo, tempo lock; mode (`off`/`arp`/`sequence`/`drone`); root, chord, order, octaves, division, swing. The step editor shows one lane at a time (velocity, gate, probability, offset) as bars you drag, plus step count −/+ (1–16).

**Morph tab**: engage with A set to the current Patch; pick B from the Library or a Variation, or generate it from a Prompt ("Generate B"); move the position; Capture (to the Library); Leave, which keeps what is heard. A summary line says how many parameters glide, which ones switch at 50 %, and whether the Pattern switches.

While Morph is engaged, the editor is read-only and shows blended values, and undo is suspended. A banner offers Capture and Leave.

## Perform mode

The layout has no editor. In order:

- **Prompt bar** (Enter opens it as a sheet): the same New/Refine toggle, Variations count and Generate. The Prompt sheet has the same image attachment as the composer. The Variations of the last turn appear as pads A–D, with its Explanation. The result also lands in the Generate-mode thread, which keeps the history in one place. Esc closes the sheet.
- **Macros**: four large knobs with their names, each with a "MIDI learn" button. Targets are edited only in Generate mode.
- **Visualizations**: a large oscilloscope, a spectrum and a level meter.
- **Morph**: an ON/OFF control, pad A (current Patch), a crossfader for the position, and pad B. Tapping B opens a picker (Library or "describe B…"). Capture and Leave are next to the crossfader.
- **Pattern**: mode, Play/Stop, Latch, tempo and lock, division, swing, the lane selector and the step editor.
- **Keyboard**: larger than in Generate mode, with mod wheel, octave −/+, Vel, Panic, the ⌨ key map and the focus indicator.

## Computer keyboard and focus

The computer keyboard plays notes. Whether a key plays or types depends on the mode, and that rule is decided:

- **Generate mode**: keys play notes unless the focus is in a text field. Esc leaves the field.
- **Perform mode**: keys play notes except while the Prompt sheet is open or a text field has the focus (the Library drawer's search and rename, "describe B…"), where they type, as [Input mapping v1](input.md#focus-on-non-text-controls) sets for every text field.
- An indicator in the top bar always shows which way the keys currently go ("keys → notes" / "keys → typing").

Note keys, shortcuts, MIDI, Panic, Latch and focus on non-text controls are specified in [Input mapping v1](input.md), decided by *MIDI and computer-keyboard mapping*. The prototype's "/" for the Prompt and Tab for the mode were replaced: "/" is a note key, and Tab keeps moving focus.

## Visualizations

- An oscilloscope, a spectrum and a level meter come from the AnalyserNode (per architecture). They are small in Generate mode and large in Perform mode.
- Variation cards and Library rows carry a **procedural cover** drawn from the Patch's own Engine values: the two tables set the colours; Osc A position and cutoff place a disc and Osc B level sizes it; reverb rings it; resonance and attack shape a wave; noise speckles it; tone tilt sets the brightness. Names, Macros, Pattern and Tempo do not take part. No image model is involved, so no image provider is needed in v1.

## Engine and provider states

- **Engine loading**: an overlay covers the instrument area while wavetables are generated. Prompt entry and the Library already work. Notes are refused with a message.
- **Engine stopped**: a banner says the Patch is safe and offers "Restart engine".
- **No API key**: a banner says Generation is off while factory Patches, editing and the Library still work, with "Add key", which opens Settings › Providers ([API keys and privacy v1](privacy.md#connecting-a-provider)).
- **No model chosen**: the same banner for a saved endpoint that has no model yet, with "Choose a model", which opens Settings › Providers.

## Out of v1 UI

- A separate screen per function (prototype variant C). That structure suits a consumer product, not this instrument.
- A hardware-style faceplate with every parameter as a knob (variant B's module panels).
- Prompt-derived images made by an image model.
