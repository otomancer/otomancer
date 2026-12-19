<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { encodeShare, exportPatch } from '../library/transfer.ts';
  import type { Provenance } from '../library/entry.ts';
  import type { PatchJson } from '@llm-synth/schema';
  import { download, fileNameFor } from './download.ts';

  let { patch, provenance, onclose, base = '' }: { patch: PatchJson; provenance: Provenance | null; onclose: () => void; base?: string } = $props();

  // One toggle, off by default for privacy (docs/library.md, Share via URL). It covers the link and the file.
  let withProvenance = $state(false);
  let link = $state('');
  let copied = $state(false);
  const carried = $derived(withProvenance ? (provenance ?? {}) : undefined);
  $effect(() => {
    const current = carried;
    const current_patch = patch;
    copied = false;
    void encodeShare(current_patch, current).then((fragment) => (link = `${base}#${fragment}`));
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
    } catch {
      // the link stays selectable in the field
    }
  }
</script>

<div class="panel" role="dialog" aria-label={t(m.share_title)} data-testid="share-dialog">
  <h2>{t(m.share_title)}</h2>
  <label class="toggle">
    <input type="checkbox" data-testid="share-provenance" bind:checked={withProvenance} />
    {t(m.share_provenance)}
  </label>
  <input type="text" readonly class="link" data-testid="share-link" aria-label={t(m.share_link_label)} value={link} onfocus={(e) => e.currentTarget.select()} />
  <p class="note">{t(m.share_note)}</p>
  <div class="actions">
    <button type="button" data-testid="share-copy" onclick={() => void copy()}>{copied ? t(m.share_copied) : t(m.share_copy)}</button>
    <button type="button" data-testid="share-download" onclick={() => download(fileNameFor(patch.name), exportPatch(patch, carried))}>{t(m.share_download)}</button>
    <button type="button" onclick={onclose}>{t(m.settings_close)}</button>
  </div>
</div>

<style>
  .panel {
    margin: 0.5rem 1rem;
    padding: 0.75rem 1rem;
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    background: #1d2029;
  }
  h2 {
    margin: 0 0 0.4rem;
    font-size: 1rem;
  }
  .toggle {
    display: block;
    margin-bottom: 0.5rem;
  }
  .link {
    width: 100%;
    box-sizing: border-box;
    background: #14161c;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font: inherit;
  }
  .note {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
  }
  button {
    background: #14161c;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
</style>
