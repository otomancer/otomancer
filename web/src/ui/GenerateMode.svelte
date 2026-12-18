<script lang="ts">
  import type { EngineHost, EngineSnapshot } from '../engine/engineHost.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import EditTable from './EditTable.svelte';
  import Keyboard from './Keyboard.svelte';

  let {
    host,
    store,
    state,
    snapshot,
  }: { host: EngineHost; store: PatchStore; state: PatchStore['state']; snapshot: EngineSnapshot } = $props();
</script>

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
      <button type="button" role="tab" aria-selected="true">{t(m.edit_tab)}</button>
    </div>
    <EditTable {store} patch={state.patch} {snapshot} />
    <Keyboard {host} status={snapshot.status} />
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
    border-bottom: 2px solid #7fd1ae;
    padding: 0.25rem 0.5rem;
  }
</style>
