<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t, fmt } from '../i18n/i18n.svelte.ts';
  import type { Turn, VariationView } from '../state/generation.ts';
  import type { FailureClass } from '../llm/variation.ts';
  import Cover from './Cover.svelte';
  import type { Correction } from '../validation/validate.ts';
  import type { ParamValue } from '../state/params.ts';

  // One turn of the thread (docs/ui.md, Generate mode): the Prompt, then the Variation card while it streams and once it
  // is done, with the Explanation and the validation report. 1-4 cards in direction order; a failed card shows its class
  // and Retry; clicking a finished card makes it the current Patch.
  let {
    turn,
    onsettings,
    onselect,
    onretry,
    ontextonly,
    pads = false,
  }: {
    turn: Turn;
    onsettings: () => void;
    onselect: (index: number) => void;
    onretry: (index?: number) => void;
    /** Generates again from the Prompt alone, as a new turn: offered when a model refuses the image. */
    ontextonly?: () => void;
    /** Perform mode: the Variations as compact pads A-D. */
    pads?: boolean;
  } = $props();

  const ENGINE_VALUES = 83;
  const STAGES = [
    ['macros', m.progress_macros],
    ['pattern', m.progress_pattern],
    ['explanation', m.progress_explanation],
  ] as const;
  const FAILURES: Record<FailureClass, () => string> = {
    invalid_json: m.failure_invalid_json,
    runaway: m.failure_runaway,
    max_tokens: m.failure_max_tokens,
    refusal: m.failure_refusal,
    auth: m.failure_auth,
    rate_limit: m.failure_rate_limit,
    network: m.failure_network,
    schema_rejected: m.failure_schema_rejected,
    image_rejected: m.failure_image_rejected,
    timeout: m.failure_timeout,
  };
  const MODES: Record<string, () => string> = { off: m.pattern_mode_off, arp: m.pattern_mode_arp, sequence: m.pattern_mode_sequence, drone: m.pattern_mode_drone };
  const modeLabel = (mode: string): string => (MODES[mode] ? t(MODES[mode]!) : mode);
  const DIRECTION_LABELS: Record<string, () => string> = {
    faithful: m.direction_faithful,
    timbre: m.direction_timbre,
    movement: m.direction_movement,
    space: m.direction_space,
    register: m.direction_register,
  };
  /** Draws the Generation's thumbnail on a canvas: an `<img>` would need `img-src data:` in the CSP. */
  function drawThumbnail(node: HTMLCanvasElement, base64: string) {
    let current = 0;
    const draw = async (data: string) => {
      const mine = ++current;
      try {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        if (mine === current) {
          node.width = bitmap.width;
          node.height = bitmap.height;
          node.getContext('2d')?.drawImage(bitmap, 0, 0);
        }
        bitmap.close();
      } catch {
        // a thumbnail that cannot be decoded is simply not shown
      }
    };
    void draw(base64);
    return { update: (data: string) => void draw(data) };
  }
  const directionLabel = (id: string): string => (DIRECTION_LABELS[id] ? t(DIRECTION_LABELS[id]!) : id);
  /** The card whose Explanation and report are shown: the current one, else the first finished one. */
  const shown = $derived<VariationView | undefined>(turn.variations[turn.selected ?? -1] ?? turn.variations.find((v) => v.status === 'ok'));
  /** A parameter value in a before -> after line. */
  const valueText = (v: ParamValue): string => (typeof v === 'number' ? fmt.number(v) : typeof v === 'boolean' ? (v ? t(m.changes_on) : t(m.changes_off)) : v);
  /** Past this many lines the rest is summarised, so a broad Refinement stays readable. */
  const MAX_CHANGES = 12;
  const correction = (c: Correction): string => {
    const text = (x: unknown) => (typeof x === 'number' ? fmt.number(x) : typeof x === 'string' ? x : JSON.stringify(x));
    if (c.kind === 'clamped') return t(m.report_clamped, { path: c.path, from: text(c.from), to: text(c.to) });
    if (c.kind === 'truncated') return t(m.report_truncated, { path: c.path, from: text(c.from), to: text(c.to) });
    if (c.kind === 'restored') return c.path === 'macros' ? t(m.report_restored_macros) : t(m.report_restored_pattern);
    if (c.kind === 'levelled') {
      const lufs = (x: unknown) => (typeof x === 'number' ? fmt.number(Math.round(x * 10) / 10) : '');
      const args = { from: lufs(c.from), to: lufs(c.to), fromLevel: fmt.number(c.level?.from ?? 0), toLevel: fmt.number(c.level?.to ?? 0) };
      return typeof c.to === 'number' && Math.abs(c.to + 18) > 6 ? t(m.report_levelled_outside, args) : t(m.report_levelled, args);
    }
    return t(m.report_deduplicated, { path: c.path });
  };
</script>

<article class="turn" class:pads data-testid="turn" data-status={turn.status}>
  <p class="you">
    <span class="tag" data-testid="turn-tag">
      {#if turn.kind === 'refinement'}{t(turn.target === 'b' ? m.turn_refine_b : m.turn_refine, { name: turn.sourceName ?? '' })}{:else}{turn.target === 'b' ? t(m.turn_generate_b) : t(m.turn_new_sound)}{/if}
    </span>
    <span data-testid="turn-text">{turn.text !== '' ? turn.text : turn.image ? t(m.thread_image_only) : ''}</span>
    {#if turn.thumbnail}<span class="reference" role="img" aria-label={t(m.image_alt)} data-testid="turn-thumbnail"><canvas use:drawThumbnail={turn.thumbnail}></canvas></span>{/if}
  </p>
  {#if turn.interrupted && turn.image}<p class="muted" data-testid="turn-interrupted-image">{t(m.turn_interrupted_image)}</p>{/if}
  {#snippet letter(i: number)}
    {#if pads}<span class="letter" data-testid="pad-letter">{'ABCD'[i]}</span>{/if}
  {/snippet}
  <div class="cards" data-testid="variation-cards">
    {#each turn.variations as v, i (i)}
      {#if v.status === 'running'}
        <section class="card running" data-testid="variation-card" data-index={i} data-status="running" aria-live="polite">
          {@render letter(i)}
          <p class="direction">{directionLabel(v.direction)}</p>
          {#if v.progress.stage === 'engine'}
            <progress max={ENGINE_VALUES} value={v.progress.engineValues}></progress>
            <p class="stage" data-testid="progress-label">{t(m.progress_engine, { n: v.progress.engineValues, total: ENGINE_VALUES })}</p>
          {:else}
            <progress max={ENGINE_VALUES} value={ENGINE_VALUES}></progress>
            <p class="stage" data-testid="progress-label">
              {#each STAGES as [id, label], j (id)}
                {#if j > 0}<span aria-hidden="true"> → </span>{/if}<span class:current={id === v.progress.stage} aria-current={id === v.progress.stage ? 'step' : undefined}>{t(label)}</span>
              {/each}
            </p>
          {/if}
          {#if i === 0}<p class="muted">{t(m.turn_running)}</p>{/if}
        </section>
      {:else if v.status === 'cancelled'}
        <p class="muted" data-testid="turn-cancelled" data-index={i}>{@render letter(i)}{turn.interrupted ? t(m.turn_interrupted) : t(m.turn_cancelled)}</p>
      {:else if v.status === 'failed' && v.failure !== null}
        <div class="error" role="alert" data-testid="variation-failed" data-index={i} data-failure={v.failure}>
          {@render letter(i)}
          <p class="direction">{directionLabel(v.direction)}</p>
          <p>{t(m.variation_failed, { reason: t(FAILURES[v.failure]) })}{#if v.retries > 0} {t(m.variation_retried)}{/if}</p>
          {#if v.failure === 'network' && v.providerText}<p class="muted" data-testid="failure-detail">{t(m.failure_detail, { message: v.providerText })}</p>{/if}
          {#if v.unconstrained}<p class="muted">{t(m.card_unconstrained)}</p>{/if}
          {#if v.failure === 'network' && turn.local}
            <p data-testid="local-failure">{t(m.failure_local_help)}</p>
            <button type="button" onclick={onsettings}>{t(m.failure_open_settings)}</button>
          {/if}
          {#if v.failure === 'image_rejected'}
            <button type="button" data-testid="image-change-model" onclick={onsettings}>{t(m.failure_change_model)}</button>
            {#if turn.text !== '' && ontextonly}<button type="button" data-testid="image-text-only" disabled={turn.status === 'running'} onclick={ontextonly}>{t(m.failure_text_only)}</button>{/if}
          {/if}
          {#if v.failure === 'auth'}
            <button type="button" onclick={onsettings}>{t(m.failure_open_settings)}</button>
          {/if}
          <button type="button" data-testid="variation-retry" disabled={turn.status === 'running'} onclick={() => onretry(i)}>{t(m.variation_retry)}</button>
        </div>
      {:else if v.card}
        <button type="button" class="card pick" class:current={v.loaded} aria-pressed={v.loaded} data-testid="variation-card" data-index={i} data-status="ok" data-entry={v.entryId} onclick={() => onselect(i)}>
          {@render letter(i)}
          <span class="direction">{directionLabel(v.direction)}{#if v.loaded} · {turn.target === 'b' ? t(m.card_target_b) : t(m.card_current)}{/if}</span>
          <span class="cover"><Cover cover={v.card.cover} /></span>
          <h3 data-testid="card-name" title={pads ? v.card.name : undefined}>{v.card.name}</h3>
          {#if v.imageReading && !pads}<p class="reading" data-testid="card-image-reading"><span class="reading-label">{t(m.card_image_reading)}</span> {v.imageReading}</p>{/if}
          {#if !pads}<dl>
            <dt>{t(m.card_macros)}</dt>
            <dd data-testid="card-macros">{v.card.macroNames.join(' · ')}</dd>
            <dt>{t(m.card_osc_a)}</dt>
            <dd data-testid="card-osc-a">{v.card.oscATable}</dd>
            <dt>{t(m.card_pattern)}</dt>
            <dd data-testid="card-pattern">{modeLabel(v.card.patternMode)} · {t(m.card_tempo, { bpm: fmt.number(v.card.tempo) })}</dd>
          </dl>{/if}
          {#if v.unconstrained}<span class="unconstrained" data-testid="card-unconstrained">{t(m.card_unconstrained)}</span>{/if}
        </button>
      {/if}
    {/each}
  </div>
  {#if turn.status === 'failed'}
    <div class="error" role="alert" data-testid="turn-failed">
      <p>{t(m.turn_failed)}</p>
      <button type="button" data-testid="turn-retry" onclick={() => onretry()}>{t(m.turn_retry)}</button>
    </div>
  {/if}
  {#if shown && shown.card}
    {#if !shown.loaded}<p class="muted">{t(m.turn_kept_only)}</p>{/if}
    <p class="explanation" data-testid="explanation">{shown.explanation}</p>
    {#if shown.changes}
      <details class="changes" data-testid="changes" open>
        <summary>{t(m.changes_title, { count: shown.changes.params.length })}</summary>
        {#if shown.changes.params.length === 0 && !shown.changes.macros && !shown.changes.pattern}
          <p class="muted">{t(m.changes_none)}</p>
        {/if}
        <ul>
          {#each shown.changes.params.slice(0, MAX_CHANGES) as c (c.id)}
            <li data-testid="change-line">{t(m.changes_line, { id: c.id, before: valueText(c.before), after: valueText(c.after) })}</li>
          {/each}
          {#if shown.changes.params.length > MAX_CHANGES}<li class="muted">{t(m.changes_more, { count: shown.changes.params.length - MAX_CHANGES })}</li>{/if}
          {#if shown.changes.macros}<li>{t(m.changes_macros)}</li>{/if}
          {#if shown.changes.pattern}<li>{t(m.changes_pattern)}</li>{/if}
        </ul>
      </details>
    {/if}
    {#if shown.report.length > 0}
      <details class="report" data-testid="validation-report">
        <summary>{t(m.report_corrected, { count: shown.report.length })}</summary>
        <ul>
          {#each shown.report as c, i (i)}<li>{correction(c)}</li>{/each}
        </ul>
      </details>
    {/if}
  {/if}
</article>

<style>
  .turn {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin-bottom: 0.9rem;
  }
  .you {
    margin: 0;
  }
  .tag {
    font-size: 0.75rem;
    color: #7fd1ae;
    border: 1px solid #2b4a3d;
    border-radius: 3px;
    padding: 0 0.3rem;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
    gap: 0.5rem;
  }
  .pick {
    text-align: left;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .pick.current {
    border-color: #7fd1ae;
  }
  .direction {
    display: block;
    margin: 0 0 0.2rem;
    font-size: 0.75rem;
    color: #9aa1b2;
  }
  .unconstrained {
    display: block;
    margin-top: 0.3rem;
    font-size: 0.8rem;
    color: #e6b54f;
  }
  .card {
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    padding: 0.5rem 0.7rem;
    background: #181b23;
  }
  .cover {
    display: block;
    margin: 0 0 0.4rem;
  }
  h3 {
    margin: 0 0 0.3rem;
    font-size: 1rem;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.15rem 0.7rem;
    margin: 0;
    font-size: 0.85rem;
  }
  dt {
    color: #9aa1b2;
  }
  dd {
    margin: 0;
  }
  progress {
    width: 100%;
  }
  .stage {
    margin: 0.2rem 0;
    font-size: 0.85rem;
  }
  .current {
    font-weight: 600;
    color: #7fd1ae;
  }
  .muted {
    margin: 0.2rem 0 0;
    font-size: 0.85rem;
    color: #9aa1b2;
  }
  .reference canvas {
    display: block;
    max-width: 96px;
    max-height: 96px;
    margin-top: 0.3rem;
    border-radius: 4px;
  }
  .reading {
    margin: 0.2rem 0;
    font-size: 0.85rem;
    font-style: italic;
    text-align: start;
  }
  .reading-label {
    font-style: normal;
    color: #9aa1b2;
  }
  .explanation {
    margin: 0;
    font-size: 0.9rem;
  }
  .error {
    border: 1px solid #a54b4b;
    border-radius: 4px;
    padding: 0.4rem 0.6rem;
    background: #2a1b1b;
  }
  .error p {
    margin: 0 0 0.3rem;
  }
  .changes {
    font-size: 0.85rem;
  }
  .changes ul {
    margin: 0.2rem 0 0;
    padding-left: 1.1rem;
  }
  .report {
    font-size: 0.85rem;
    color: #e6b54f;
  }
  .pads .cards {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .letter {
    display: block;
    font-size: 1.3rem;
    font-weight: 700;
  }
  .pads h3 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pads .card {
    min-width: 0;
  }
  button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.6rem;
  }
</style>
