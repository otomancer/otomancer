<script lang="ts">
  import type { Draft } from './draft.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { ImageError, prepareImage } from '../image/prepare.ts';
  import type { PreparedImage } from '../image/prepare.ts';

  // The Prompt composer (docs/ui.md, Generate mode). A toggle chooses New sound or Refine "<current Patch>"; while Morph is
  // engaged the same two are "Generate B" and "Refine B", and the result goes to B. Enter sends and Esc leaves the box (the
  // keyboard controller blurs a text field on Esc). While an IME is composing, Enter commits the text and must not send.
  let {
    running,
    off,
    ongenerate,
    onrefine,
    imageTarget = null,
    image = $bindable(null),
    paste = true,
    drop = true,
    oncancel,
    onaddkey,
    refineName,
    morph,
    draft = $bindable(),
  }: {
    /** What is typed and chosen; the app's, so both modes share it and a mode switch keeps it. */
    draft: Draft;
    running: boolean;
    /** Why Generation is unavailable, or null. */
    off: 'nokey' | 'nomodel' | null;
    ongenerate: (prompt: string, count: number, image?: PreparedImage) => void;
    /** Where an image would go: the provider's name, whether it is a server on this computer, and whether it takes images. Without it (the Prompt sheet) no image is offered. */
    imageTarget?: { readonly name: string; readonly local: boolean; readonly images: boolean } | null;
    /** The Reference image attached for the next new sound: the prepared copy, never the original file. */
    image?: PreparedImage | null;
    /** Paste, and drag and drop, attach an image. The Plugin's window offers the first only where it works in its webview (Windows), and never the second (docs/plugin-window.md, Images). */
    paste?: boolean;
    drop?: boolean;
    onrefine: (instruction: string, count: number) => void;
    /** The label name of the Patch Refine would start from (B while Morph is engaged); null when there is none yet. */
    refineName: string | null;
    /** Morph is engaged: the composer targets B. */
    morph: boolean;
    oncancel: () => void;
    onaddkey: () => void;
  } = $props();

  const refining = $derived(draft.mode === 'refine');
  // With a Prompt, an image, or both; Refine needs its instruction, and an attached image waits for the next new sound.
  let preparing = $state(false);
  let problem = $state<'svg' | 'undecodable' | null>(null);
  let status = $state('');
  let picker = $state<HTMLInputElement | null>(null);
  let attachButton = $state<HTMLButtonElement | null>(null);
  let dragging = $state(false);
  /** An image can be attached now: the Generate side, a provider that takes images, and nothing being prepared or generated. */
  const offered = $derived(!refining && imageTarget != null && imageTarget.images && !running && !preparing);
  const hasText = $derived(draft.text.trim() !== '');
  const canSend = $derived(
    off === null && !running && !preparing && (refining ? hasText && refineName !== null : (hasText || image !== null) && (image === null || imageTarget?.images === true)),
  );

  function send() {
    if (!canSend) return;
    if (refining) onrefine(draft.text, draft.count);
    else {
      ongenerate(draft.text, draft.count, image ?? undefined);
      image = null;
    }
    draft.text = '';
  }
  async function attach(file: File | undefined) {
    if (!file) return;
    problem = null;
    preparing = true;
    status = t(m.image_preparing);
    try {
      const replacing = image !== null;
      image = await prepareImage(file);
      status = t(replacing ? m.image_replaced : m.image_attached, { name: file.name });
    } catch (e) {
      // A file that fails leaves any earlier image as it was; nothing has been sent.
      problem = e instanceof ImageError ? e.problem : 'undecodable';
      status = '';
    } finally {
      preparing = false;
      if (picker) picker.value = '';
    }
  }
  function remove() {
    image = null;
    problem = null;
    status = t(m.image_removed);
    // The Remove button goes away with the image: keep the keyboard where it was working.
    queueMicrotask(() => attachButton?.focus());
  }
  const carriesFiles = (dt: DataTransfer | null) => dt != null && Array.from(dt.types).includes('Files');
  /** A pasted file is an image to attach, unless the clipboard also carries text (a copy from a document): then it is text. */
  function onpaste(e: ClipboardEvent) {
    const dt = e.clipboardData;
    if (!offered || !dt || dt.files.length === 0 || dt.getData('text/plain') !== '') return;
    e.preventDefault();
    void attach(dt.files[0]);
  }
  function ondragover(e: DragEvent) {
    if (!carriesFiles(e.dataTransfer)) return;
    // A file never navigates the page away; it is welcome here only while an image can be attached.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = offered ? 'copy' : 'none';
    dragging = offered;
  }
  function ondrop(e: DragEvent) {
    dragging = false;
    if (!carriesFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (offered) void attach(e.dataTransfer!.files[0]);
  }
  /** Draws the prepared copy, scaled down; a canvas needs no `img-src` in the CSP. */
  function thumbnail(node: HTMLCanvasElement, source: PreparedImage) {
    const draw = (s: PreparedImage) => {
      const scale = Math.min(1, 96 / Math.max(s.width, s.height));
      node.width = Math.max(1, Math.round(s.width * scale));
      node.height = Math.max(1, Math.round(s.height * scale));
      node.getContext('2d')?.drawImage(s.canvas, 0, 0, node.width, node.height);
    };
    draw(source);
    return { update: draw };
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send();
  }
</script>

<form class="composer" class:dragging onpaste={paste ? onpaste : undefined} ondragover={drop ? ondragover : undefined} ondrop={drop ? ondrop : undefined} ondragleave={() => (dragging = false)} onsubmit={(e) => (e.preventDefault(), send())}>
  <div class="mode" role="radiogroup" aria-label={t(m.composer_mode)}>
    <button type="button" role="radio" data-testid="mode-new" aria-checked={!refining} onclick={() => (draft.mode = 'new')}>{morph ? t(m.composer_generate_b) : t(m.composer_mode_new)}</button>
    <button type="button" role="radio" data-testid="mode-refine" aria-checked={refining} onclick={() => (draft.mode = 'refine')}>
      {morph ? t(m.composer_mode_refine_b, { name: refineName ?? '…' }) : t(m.composer_mode_refine, { name: refineName ?? '…' })}
    </button>
  </div>
  <label for="prompt-composer">{refining ? t(m.composer_label_refine) : t(m.composer_label)}</label>
  <textarea
    id="prompt-composer"
    data-prompt-composer
    data-testid="prompt-composer"
    rows="3"
    placeholder={refining ? t(m.composer_placeholder_refine) : t(m.composer_placeholder)}
    bind:value={draft.text}
    {onkeydown}
  ></textarea>
  {#if !refining && imageTarget}
    <div class="image" data-testid="image-row">
      <input bind:this={picker} type="file" accept="image/*" hidden data-testid="image-input" onchange={(e) => void attach(e.currentTarget.files?.[0])} />
      {#if image}
        <span role="img" aria-label={t(m.image_alt)} data-testid="image-thumbnail"><canvas class="thumb" use:thumbnail={image}></canvas></span>
        <p class="note-image" data-testid="image-disclosure">{imageTarget.local ? t(m.image_disclosure_local) : t(m.image_disclosure_cloud, { provider: imageTarget.name })}</p>
        <button type="button" data-testid="image-remove" onclick={remove}>{t(m.image_remove)}</button>
      {/if}
      <button type="button" data-testid="image-attach" bind:this={attachButton} disabled={!imageTarget.images || running || preparing} onclick={() => picker?.click()}>{t(m.image_attach)}</button>
      {#if !imageTarget.images}<p class="note" data-testid="image-unsupported">{t(m.image_unsupported)}</p>{/if}
      {#if problem}<p class="note" role="alert" data-testid="image-error">{problem === 'svg' ? t(m.image_error_svg) : t(m.image_error_undecodable)}</p>{/if}
      <p class="visually-hidden" role="status" data-testid="image-status">{status}</p>
    </div>
  {/if}
  {#if off !== null}
    <p class="note" data-testid="composer-nokey">
      {off === 'nokey' ? t(m.composer_nokey) : t(m.composer_nomodel)}
      <button type="button" onclick={onaddkey}>{off === 'nokey' ? t(m.nokey_add) : t(m.nomodel_choose)}</button>
    </p>
  {:else if morph}
    <p class="note" data-testid="composer-morph">{refining && refineName === null ? t(m.composer_morph_no_b) : t(m.composer_morph)}</p>
  {/if}
  <div class="actions">
    <label class="count">{t(m.composer_variations)}
      <select data-testid="variations-count" bind:value={draft.count} disabled={running}>
        {#each [1, 2, 3, 4] as n (n)}<option value={n}>{n}</option>{/each}
      </select>
    </label>
    {#if running}
      <button type="button" data-testid="cancel-generation" onclick={oncancel}>{t(m.composer_cancel)}</button>
    {/if}
    <button type="submit" data-testid="generate" disabled={!canSend}>{refining ? t(m.composer_refine) : morph ? t(m.composer_generate_b) : t(m.composer_generate)}</button>
  </div>
</form>

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin-top: 0.75rem;
  }
  label {
    font-size: 0.85rem;
    color: #9aa1b2;
  }
  textarea {
    resize: vertical;
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.4rem 0.5rem;
    font: inherit;
  }
  .composer.dragging {
    outline: 2px dashed #7fd1ae;
    outline-offset: 4px;
  }
  .mode {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
  }
  .mode button[aria-checked='true'] {
    border-color: #7fd1ae;
  }
  .note {
    margin: 0;
    font-size: 0.85rem;
    color: #e6b54f;
  }
  .count {
    margin-right: auto;
    display: flex;
    gap: 0.4rem;
    align-items: center;
  }
  select {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.3rem;
  }
  .image {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .thumb {
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    background: #fff;
  }
  .note-image {
    margin: 0;
    font-size: 0.8rem;
    color: #9aa1b2;
    flex: 1 1 10rem;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
  }
  button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
  button[type='submit']:not(:disabled) {
    border-color: #7fd1ae;
  }
</style>
