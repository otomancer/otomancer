<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  // While Morph is engaged (docs/ui.md): the editor is read-only and undo is paused; Capture and Leave are always at hand.
  let { canCapture, busy, oncapture, onleave }: { canCapture: boolean; busy: boolean; oncapture: () => void; onleave: () => void } = $props();
</script>

<div class="banner" data-testid="morph-banner" role="status">
  <span>{t(m.morph_banner)}</span>
  <button type="button" data-testid="morph-banner-capture" disabled={!canCapture || busy} onclick={oncapture}>{t(m.morph_capture)}</button>
  <button type="button" data-testid="morph-banner-leave" disabled={busy} onclick={onleave}>{t(m.morph_leave)}</button>
</div>

<style>
  .banner {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    padding: 0.4rem 0.75rem;
    margin-bottom: 0.5rem;
    background: #2a2540;
    border: 1px solid #5b4fa8;
    border-radius: 4px;
  }
  .banner span {
    flex: 1;
  }
</style>
