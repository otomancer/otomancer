<script lang="ts">
  import type { EngineHost, EngineSnapshot } from '../engine/engineHost.ts';
  import { isTextField } from '../state/undoShortcuts.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { MACRO_MAX_TARGETS } from '../state/macros.ts';
  import type { MacroRefusal } from '../state/macros.ts';
  import EditTable from './EditTable.svelte';
  import MacroPanel from './MacroPanel.svelte';
  import PatternTab from './PatternTab.svelte';
  import Keyboard from './Keyboard.svelte';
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
  } = $props();

  // Arming a Macro (🎯): until Done or Esc, moving a float parameter sets that Macro's offset (docs/ui.md).
  let tab = $state<'edit' | 'pattern'>('edit');
  let armed = $state<number | null>(null);
  let notice = $state('');
  const arm = (index: number | null) => {
    armed = index;
    notice = '';
  };
  function refused(reason: MacroRefusal, param: string) {
    const index = armed ?? 0;
    const macroName = patchState.patch.macros[index]!.name || t(m.macro_default_name, { n: index + 1 });
    notice = reason === 'full' ? t(m.macro_refused_full, { name: macroName, max: MACRO_MAX_TARGETS }) : t(m.macro_refused_not_float, { param });
  }
  function onKey(e: KeyboardEvent) {
    // Esc in a text field leaves the field (docs/ui.md); only otherwise does it disarm.
    if (armed !== null && e.key === 'Escape' && !isTextField(e.target as HTMLElement | null)) arm(null);
  }
</script>

<svelte:window onkeydown={onKey} />

<!-- Generate mode: Library rail, Thread, Design panel (docs/ui.md). The rail and the thread are placeholders for now. -->
<div class="generate">
  <aside class="rail" data-testid="library-rail">
    <h2>{t(m.rail_title)}</h2>
    <p class="placeholder">{t(m.rail_placeholder)}</p>
  </aside>
  <section class="thread" data-testid="thread">
    <h2>{t(m.thread_title)}</h2>
    <p class="placeholder">{t(m.thread_placeholder)}</p>
  </section>
  <section class="design" data-testid="design-panel">
    <h2>{t(m.design_title)}</h2>
    <div class="tabs" role="tablist">
      <button type="button" role="tab" data-testid="tab-edit" aria-selected={tab === 'edit'} onclick={() => (tab = 'edit')}>{t(m.edit_tab)}</button>
      <button type="button" role="tab" data-testid="tab-pattern" aria-selected={tab === 'pattern'} onclick={() => (tab = 'pattern')}>{t(m.pattern_tab)}</button>
    </div>
    <MacroPanel {store} patch={patchState.patch} {armed} {notice} onarm={arm} />
    {#if tab === 'edit'}
      <EditTable {store} patch={patchState.patch} {snapshot} {armed} onrefuse={refused} />
    {:else}
      <PatternTab {host} {store} patch={patchState.patch} tempo={patchState.tempo} tempoLock={patchState.tempoLock} latch={patchState.latch} {snapshot} />
    {/if}
    <Keyboard {host} status={snapshot.status} {hold} {input} {inputState} {layout} {refusedByKeys} {onpanic} />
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
