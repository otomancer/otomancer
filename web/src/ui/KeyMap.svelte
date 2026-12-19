<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { keyLabel } from '../state/keyLabels.ts';
  import type { LayoutMapLike } from '../state/keyLabels.ts';
  import { LOWER_ROW, UPPER_ROW, noteForCode } from '../state/keyMap.ts';

  // The ⌨ overlay (docs/input.md, Layout labels and IME): the full key map and the shortcuts. It has no shortcut of its own.
  let { layout, octave, onclose }: { layout: LayoutMapLike | null; octave: number; onclose: () => void } = $props();

  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (note: number) => `${NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
  const rows = $derived([
    { title: t(m.keymap_upper_row), codes: UPPER_ROW },
    { title: t(m.keymap_lower_row), codes: LOWER_ROW },
  ]);
  const shortcuts: { keys: string; label: () => string }[] = [
    { keys: 'Space', label: () => t(m.shortcut_space) },
    { keys: 'Enter', label: () => t(m.shortcut_enter) },
    { keys: 'Esc', label: () => t(m.shortcut_escape) },
    { keys: '-', label: () => t(m.shortcut_mode) },
    { keys: '1', label: () => t(m.shortcut_latch) },
    { keys: '↑ / ↓', label: () => t(m.shortcut_octave) },
    { keys: 'Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, Ctrl+Y', label: () => t(m.shortcut_undo) },
    { keys: 'Shift+Backspace', label: () => t(m.shortcut_panic) },
  ];

  // Esc closes the innermost layer only: the key map takes the key, so an armed Macro stays armed.
  function closeOnEscape(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    onclose();
  }

  let dialog: HTMLDivElement | undefined = $state();
  $effect(() => dialog?.focus());
</script>

<div class="keymap" role="dialog" aria-modal="true" aria-label={t(m.keymap_title)} data-testid="keymap" tabindex="-1" bind:this={dialog} onkeydown={closeOnEscape}>
  <h3>{t(m.keymap_title)}</h3>
  <p class="note">{t(m.keymap_octave_note, { offset: octave })}</p>
  {#each rows as row (row.title)}
    <h4>{row.title}</h4>
    <ul class="row">
      {#each row.codes as code (code)}
        <li><kbd>{keyLabel(code, layout)}</kbd> {noteName(noteForCode(code, octave) ?? 0)}</li>
      {/each}
    </ul>
  {/each}
  <h4>{t(m.keymap_shortcuts)}</h4>
  <dl>
    {#each shortcuts as s (s.keys)}
      <dt><kbd>{s.keys}</kbd></dt>
      <dd>{s.label()}</dd>
    {/each}
  </dl>
  <button type="button" data-testid="keymap-close" onclick={onclose}>{t(m.keymap_close)}</button>
</div>

<style>
  .keymap {
    position: fixed;
    inset: 10% 15%;
    overflow: auto;
    z-index: 10;
    background: #1d2029;
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    padding: 1rem 1.25rem;
  }
  h3,
  h4 {
    margin: 0.5rem 0 0.25rem;
  }
  .note {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    list-style: none;
    padding: 0;
    margin: 0;
  }
  kbd {
    background: #2b2f3b;
    border-radius: 3px;
    padding: 0.05rem 0.4rem;
    font-family: inherit;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.25rem 1rem;
    margin: 0 0 1rem;
  }
  dd {
    margin: 0;
  }
</style>
