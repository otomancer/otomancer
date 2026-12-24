<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { EngineHost, EngineSnapshot } from '../engine/engineHost.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import type { GeneratorState } from '../state/generation.ts';
  import type { MorphState } from '../state/morph.ts';
  import type { HoldState } from '../state/holdState.ts';
  import type { KeyboardInput, KeyboardInputState } from '../state/keyboardInput.ts';
  import type { LayoutMapLike } from '../state/keyLabels.ts';
  import type { RailItem } from '../library/entry.ts';
  import { isTextField } from '../state/undoShortcuts.ts';
  import { escapeLayer } from '../state/escLayers.ts';
  import { MORPH_TARGET, morphMidi } from '../state/midiBindings.ts';
  import type { KeysTo } from '../state/keyboardController.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import Composer from './Composer.svelte';
  import ThreadTurn from './ThreadTurn.svelte';
  import MacroPanel from './MacroPanel.svelte';
  import MorphBlock from './MorphBlock.svelte';
  import PatternTab from './PatternTab.svelte';
  import Keyboard from './Keyboard.svelte';
  import Visualizations from './viz/Visualizations.svelte';
  import type { Draft } from './draft.ts';
  import type { PreparedImage } from '../image/prepare.ts';

  // Perform mode (docs/ui.md): the Prompt bar and sheet, large Macros, visualizations, Morph, the Pattern strip and a
  // large keyboard. No parameter editor. Everything it shows is the app's state, shared with Generate mode.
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
    items,
    onuseb,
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
    draft = $bindable(),
    image = $bindable(null),
    sheetOpen,
    onopensheet,
    onclosesheet,
    drawerOpen = $bindable(),
    modWheel,
    keysTo,
    plugin = false,
  }: {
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
    midi: { readonly bindings: readonly (number | null)[]; readonly learning: number | null; readonly ghosts: readonly (number | null)[]; readonly enabled: boolean } | null;
    onlearn: (index: number | null) => void;
    onenablemidi: () => void;
    morph: MorphState;
    onmorphengage: () => void;
    onmorphposition: (position: number) => void;
    onmorphcapture: () => void;
    onmorphleave: () => void;
    /** Every Library entry, for the B picker. */
    items: readonly RailItem[];
    onuseb: (id: string) => void;
    /** The Library rail, shown in the drawer. */
    rail: Snippet;
    thread: GeneratorState;
    generationOff: 'nokey' | 'nomodel' | null;
    refineName: string | null;
    ongenerate: (prompt: string, count: number, image?: PreparedImage) => void;
    onrefine: (instruction: string, count: number) => void;
    onselectvariation: (turnId: string, index: number) => void;
    onretryvariation: (turnId: string, index?: number) => void;
    oncancelgeneration: () => void;
    onsettings: () => void;
    draft: Draft;
    /** Where a Reference image would go, as in Generate mode. */
    imageTarget: { readonly name: string; readonly local: boolean; readonly images: boolean };
    /** Paste attaches an image (not offered in the Linux Plugin window), and so does drag and drop (never offered in the Plugin's window). */
    paste?: boolean;
    drop?: boolean;
    /** The attached Reference image (the prepared copy), shared with Generate mode. */
    image?: PreparedImage | null;
    sheetOpen: boolean;
    onopensheet: () => void;
    onclosesheet: () => void;
    drawerOpen: boolean;
    modWheel: { readonly value: number; onchange: (value: number) => void };
    keysTo: KeysTo;
    /** In the Plugin's window: no Prompt bar or sheet (no Generation yet), no tempo lock; the Morph block stays, with B from the Library only. */
    plugin?: boolean;
  } = $props();

  let pickerOpen = $state(false);
  const last = $derived(thread.turns[thread.turns.length - 1]);

  // Esc closes in layers (docs/input.md): the Prompt sheet, then a text field (the controller blurs it), then armed MIDI
  // learn; the B picker and the Library drawer go last.
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing) return;
    const layer = escapeLayer({ sheet: sheetOpen, textField: isTextField(e.target as HTMLElement | null), learning: midi?.learning != null, macroArmed: false });
    if (layer === 'sheet') onclosesheet();
    else if (layer === 'learn') onlearn(null);
    else if (layer === null) {
      if (pickerOpen) pickerOpen = false;
      else drawerOpen = false;
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="perform" data-testid="perform-mode">
  <button type="button" class="bar" data-testid="prompt-bar" aria-expanded={sheetOpen} onclick={() => (sheetOpen ? onclosesheet() : onopensheet())}>
    ✦ {thread.running ? t(m.turn_running) : t(m.perform_prompt_bar)}
  </button>
  {#if sheetOpen}
    <div class="sheet" role="dialog" aria-label={t(m.perform_sheet_title)} data-testid="prompt-sheet">
      <div class="close">
        <button type="button" data-testid="sheet-close" onclick={onclosesheet}>{t(m.perform_sheet_close)}</button>
      </div>
      <Composer bind:draft bind:image {imageTarget} {paste} {drop} running={thread.running} off={generationOff} {refineName} morph={morph.engaged} {ongenerate} {onrefine} oncancel={oncancelgeneration} onaddkey={onsettings} />
      {#if last}
        <ThreadTurn pads turn={last} {onsettings} onselect={(i) => onselectvariation(last.id, i)} onretry={(i) => onretryvariation(last.id, i)} ontextonly={() => ongenerate(last.text, last.variations.length)} />
      {/if}
    </div>
  {/if}

  <div class="row macros-row">
    <div class="plate centred">
      <MacroPanel perform {store} patch={patchState.patch} {midi} {onlearn} readOnly={patchState.morphLocked} />
    </div>
    <div class="plate"><Visualizations tap={host.output} size="large" /></div>
  </div>
  <div class="row">
    <div class="plate">
      <MorphBlock
        {morph}
        patchName={patchState.patch.name}
        {items}
        onengage={onmorphengage}
        onposition={onmorphposition}
        oncapture={onmorphcapture}
        onleave={onmorphleave}
        {onuseb}
        ongenerate={(prompt) => ongenerate(prompt, 1)}
        {generationOff}
        running={thread.running}
        bTurn={last?.target === 'b' ? last : null}
        {onsettings}
        onselect={onselectvariation}
        onretry={onretryvariation}
        ontextonly={(turn) => ongenerate(turn.text, turn.variations.length)}
        bind:draft
        bind:pickerOpen
        midi={morphMidi(midi)}
        onlearn={(on) => onlearn(on ? MORPH_TARGET : null)}
      />
    </div>
    <div class="plate">
      <h3>{t(m.pattern_title)}</h3>
      <PatternTab strip tempoLockable={!plugin} {host} {store} patch={patchState.patch} tempo={patchState.tempo} tempoLock={patchState.tempoLock} latch={patchState.latch} {snapshot} readOnly={patchState.morphLocked} />
    </div>
  </div>
  <Keyboard {host} status={snapshot.status} {hold} {input} {inputState} {layout} {refusedByKeys} {onpanic} octaves={3} {modWheel} keysTo={plugin ? null : keysTo} computerKeys={!plugin} midiAvailable={midi !== null} midiEnabled={midi?.enabled ?? false} {onenablemidi} />

  {#if drawerOpen}
    <div class="drawer" role="dialog" aria-label={t(m.topbar_library)} data-testid="library-drawer">
      <div class="close">
        <button type="button" data-testid="drawer-close" onclick={() => (drawerOpen = false)}>{t(m.perform_drawer_close)}</button>
      </div>
      {@render rail()}
    </div>
  {/if}
</div>

<style>
  .perform {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .bar {
    text-align: left;
    background: #1d2029;
    color: #9aa1b2;
    border: 1px solid #47506a;
    border-radius: 999px;
    padding: 0.5rem 1rem;
    font: inherit;
    cursor: pointer;
  }
  .sheet {
    position: absolute;
    top: 2.8rem;
    left: 50%;
    transform: translateX(-50%);
    width: min(56rem, 100%);
    max-height: 75vh;
    overflow: auto;
    z-index: 20;
    box-sizing: border-box;
    padding: 0.75rem 1rem;
    background: #1a1d24;
    border: 1px solid #47506a;
    border-radius: 0 0 12px 12px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.6);
  }
  .close {
    display: flex;
    justify-content: flex-end;
  }
  .close button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.6rem;
  }
  .row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(28rem, 1fr));
    gap: 0.75rem;
  }
  .macros-row {
    grid-template-columns: minmax(0, 2fr) minmax(16rem, 1fr);
  }
  .plate {
    min-width: 0;
    border: 1px solid #2b2f3b;
    border-radius: 8px;
    padding: 0.6rem 0.75rem;
    background: #181b23;
  }
  .centred {
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  h3 {
    margin: 0 0 0.4rem;
    font-size: 0.95rem;
  }
  .drawer {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    width: min(22rem, 100%);
    overflow: auto;
    z-index: 30;
    box-sizing: border-box;
    padding: 0.75rem;
    background: #15181e;
    border-right: 1px solid #47506a;
    box-shadow: 12px 0 40px rgba(0, 0, 0, 0.6);
  }
</style>
