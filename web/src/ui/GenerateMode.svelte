<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { EngineHost, EngineSnapshot } from '../engine/engineHost.ts';
  import { isTextField } from '../state/undoShortcuts.ts';
  import { escapeLayer } from '../state/escLayers.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { MACRO_MAX_TARGETS } from '../state/macros.ts';
  import type { MacroRefusal } from '../state/macros.ts';
  import EditTable from './EditTable.svelte';
  import MacroPanel from './MacroPanel.svelte';
  import PatternTab from './PatternTab.svelte';
  import { MORPH_TARGET, morphMidi } from '../state/midiBindings.ts';
  import MorphTab from './MorphTab.svelte';
  import MorphBanner from './MorphBanner.svelte';
  import type { Draft } from './draft.ts';
  import type { PreparedImage } from '../image/prepare.ts';
  import Composer from './Composer.svelte';
  import ThreadTurn from './ThreadTurn.svelte';
  import type { GeneratorState } from '../state/generation.ts';
  import type { MorphState } from '../state/morph.ts';
  import Keyboard from './Keyboard.svelte';
  import Visualizations from './viz/Visualizations.svelte';
  import type { HoldState } from '../state/holdState.ts';
  import type { KeyboardInput, KeyboardInputState } from '../state/keyboardInput.ts';
  import type { LayoutMapLike } from '../state/keyLabels.ts';

  let {
    host,
    store,
    state: patchState,
    snapshot,
    hold,
    input,
    inputState,
    layout,
    refusedByKeys,
    onpanic,
    midi,
    onlearn,
    onenablemidi,
    morph,
    onmorphengage,
    onmorphposition,
    onmorphcapture,
    onmorphleave,
    rail,
    thread,
    generationOff,
    refineName,
    imageTarget,
    paste = true,
    drop = true,
    ongenerate,
    onrefine,
    onselectvariation,
    onretryvariation,
    oncancelgeneration,
    onsettings,
    plugin = false,
    keysTo = null,
    draft = $bindable(),
    image = $bindable(null),
  }: {
    draft: Draft;
    host: EngineHost;
    store: PatchStore;
    state: PatchStore['state'];
    snapshot: EngineSnapshot;
    hold: HoldState;
    input: KeyboardInput;
    inputState: KeyboardInputState;
    layout: LayoutMapLike | null;
    refusedByKeys: boolean;
    onpanic: () => void;
    /** MIDI state for the Macros and the keyboard's Enable button; null where WebMIDI is unavailable. */
    midi: { readonly bindings: readonly (number | null)[]; readonly learning: number | null; readonly ghosts: readonly (number | null)[]; readonly enabled: boolean } | null;
    /** Morph (docs/ui.md, Morph tab). */
    morph: MorphState;
    onmorphengage: () => void;
    onmorphposition: (position: number) => void;
    onmorphcapture: () => void;
    onmorphleave: () => void;
    onlearn: (index: number | null) => void;
    onenablemidi: () => void;
    /** The Library rail. */
    rail: Snippet;
    /** The Generations of this session (docs/ui.md, Thread). */
    thread: GeneratorState;
    /** Why the composer cannot send, or null. */
    generationOff: 'nokey' | 'nomodel' | null;
    /** The Patch Refine would start from (B while Morph is engaged), by label name; null when there is none. */
    refineName: string | null;
    ongenerate: (prompt: string, count: number, image?: PreparedImage) => void;
    /** Where a Reference image would go (Generate mode's composer). */
    imageTarget: { readonly name: string; readonly local: boolean; readonly images: boolean };
    /** Paste attaches an image (not offered in the Linux Plugin window), and so does drag and drop (never offered in the Plugin's window). */
    paste?: boolean;
    drop?: boolean;
    onrefine: (instruction: string, count: number) => void;
    onselectvariation: (turnId: string, index: number) => void;
    onretryvariation: (turnId: string, index?: number) => void;
    oncancelgeneration: () => void;
    /** Opens Settings › Providers. */
    onsettings: () => void;
    /** The Plugin's window: no Generation thread or Prompt (they come with Generation), and the computer keyboard is the Plugin host's. */
    plugin?: boolean;
    /** Where the computer keyboard goes; the Plugin's window ignores it. */
    keysTo?: 'notes' | 'typing' | null;
    /** The attached Reference image (the prepared copy). */
    image?: PreparedImage | null;
  } = $props();

  // Arming a Macro (🎯): until Done or Esc, moving a float parameter sets that Macro's offset (docs/ui.md).
  let tab = $state<'edit' | 'pattern' | 'morph'>('edit');
  let armed = $state<number | null>(null);
  let notice = $state('');
  const arm = (index: number | null) => {
    armed = index;
    notice = '';
  };
  // Morph makes the editor read-only: a Macro cannot stay armed.
  $effect(() => {
    if (patchState.morphLocked) arm(null);
  });
  function refused(reason: MacroRefusal, param: string) {
    const index = armed ?? 0;
    const macroName = patchState.patch.macros[index]!.name || t(m.macro_default_name, { n: index + 1 });
    notice = reason === 'full' ? t(m.macro_refused_full, { name: macroName, max: MACRO_MAX_TARGETS }) : t(m.macro_refused_not_float, { param });
  }
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    // Esc closes in layers (docs/input.md): a text field first (the controller blurs it), then armed MIDI learn, then the armed Macro.
    const layer = escapeLayer({ textField: isTextField(e.target as HTMLElement | null), learning: midi?.learning != null, macroArmed: armed !== null });
    if (layer === 'learn') onlearn(null);
    else if (layer === 'macro') arm(null);
  }
</script>

<svelte:window onkeydown={onKey} />

<!-- Generate mode: Library rail, Thread, Design panel (docs/ui.md). -->
<div class="generate">
  {@render rail()}
  <section class="thread" data-testid="thread">
    <h2>{t(m.thread_title)}</h2>
    {#if thread.turns.length === 0}
      <p class="placeholder">{t(m.thread_placeholder)}</p>
    {/if}
    {#each thread.turns as turn (turn.id)}
      <ThreadTurn {turn} {onsettings} onselect={(i) => onselectvariation(turn.id, i)} onretry={(i) => onretryvariation(turn.id, i)} ontextonly={() => ongenerate(turn.text, turn.variations.length)} />
    {/each}
    <Composer bind:draft bind:image {imageTarget} {paste} {drop} running={thread.running} off={generationOff} {refineName} morph={morph.engaged} {ongenerate} {onrefine} oncancel={oncancelgeneration} onaddkey={onsettings} />
  </section>
  <section class="design" data-testid="design-panel">
    <h2>{t(m.design_title)}</h2>
    <div class="tabs" role="tablist">
      <button type="button" role="tab" data-testid="tab-edit" aria-selected={tab === 'edit'} onclick={() => (tab = 'edit')}>{t(m.edit_tab)}</button>
      <button type="button" role="tab" data-testid="tab-pattern" aria-selected={tab === 'pattern'} onclick={() => (tab = 'pattern')}>{t(m.pattern_tab)}</button>
      <button type="button" role="tab" data-testid="tab-morph" aria-selected={tab === 'morph'} onclick={() => (tab = 'morph')}>{t(m.morph_tab)}</button>
    </div>
    {#if morph.engaged}
      <MorphBanner canCapture={morph.b !== null} busy={morph.busy} oncapture={onmorphcapture} onleave={onmorphleave} />
    {/if}
    <div class="macro-row">
      <MacroPanel {store} patch={patchState.patch} {armed} {notice} onarm={arm} {midi} {onlearn} readOnly={patchState.morphLocked} />
      <Visualizations tap={host.output} size="small" />
    </div>
    {#if tab === 'edit'}
      <EditTable {store} patch={patchState.patch} {snapshot} {armed} onrefuse={refused} readOnly={patchState.morphLocked} />
    {:else if tab === 'pattern'}
      <PatternTab {host} {store} patch={patchState.patch} tempo={patchState.tempo} tempoLock={patchState.tempoLock} latch={patchState.latch} {snapshot} readOnly={patchState.morphLocked} />
    {:else}
      <MorphTab
        {morph}
        patchName={patchState.patch.name}
        onengage={onmorphengage}
        onposition={onmorphposition}
        oncapture={onmorphcapture}
        onleave={onmorphleave}
        midi={morphMidi(midi)}
        onlearn={(on) => onlearn(on ? MORPH_TARGET : null)}
      />
    {/if}
    <Keyboard {host} status={snapshot.status} {hold} {input} {inputState} {layout} {refusedByKeys} {onpanic} keysTo={plugin ? null : keysTo} computerKeys={!plugin} midiAvailable={midi !== null} midiEnabled={midi?.enabled ?? false} {onenablemidi} />
  </section>
</div>

<style>
  .generate {
    display: grid;
    grid-template-columns: minmax(10rem, 1fr) minmax(12rem, 2fr) minmax(24rem, 3fr);
    gap: 1rem;
    padding: 1rem;
    align-items: start;
  }
  h2 {
    margin: 0 0 0.5rem;
    font-size: 1rem;
    font-weight: 600;
  }
  .placeholder {
    color: #9aa1b2;
    font-size: 0.9rem;
  }
  .design {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-width: 0;
  }
  /* The visualizations sit beside the Macros where the panel is wide enough, else under them. */
  .macro-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: start;
  }
  .macro-row > :global(.macros) {
    flex: 999 1 28rem;
    min-width: 0;
  }
  .macro-row > :global(.viz) {
    flex: 1 1 9rem;
  }
  .tabs button {
    background: transparent;
    color: inherit;
    border: 0;
    border-bottom: 2px solid transparent;
    padding: 0.25rem 0.5rem;
  }
  .tabs button[aria-selected='true'] {
    border-bottom-color: #7fd1ae;
  }
</style>
