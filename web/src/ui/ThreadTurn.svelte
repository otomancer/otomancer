<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t, fmt } from '../i18n/i18n.svelte.ts';
  import type { Turn } from '../state/generation.ts';
  import type { FailureClass } from '../llm/variation.ts';
  import type { Correction } from '../validation/validate.ts';

  // One turn of the thread (docs/ui.md, Generate mode): the Prompt, then the Variation card while it streams and once it
  // is done, with the Explanation and the validation report.
  let { turn, onsettings }: { turn: Turn; onsettings: () => void } = $props();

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
    timeout: m.failure_timeout,
  };
  const MODES: Record<string, () => string> = { off: m.pattern_mode_off, arp: m.pattern_mode_arp, sequence: m.pattern_mode_sequence, drone: m.pattern_mode_drone };
  const modeLabel = (mode: string): string => (MODES[mode] ? t(MODES[mode]!) : mode);
  const v = $derived(turn.variation);
  const correction = (c: Correction): string => {
    const shown = (x: unknown) => (typeof x === 'number' ? fmt.number(x) : typeof x === 'string' ? x : JSON.stringify(x));
    if (c.kind === 'clamped') return t(m.report_clamped, { path: c.path, from: shown(c.from), to: shown(c.to) });
    if (c.kind === 'truncated') return t(m.report_truncated, { path: c.path, from: shown(c.from), to: shown(c.to) });
    return t(m.report_deduplicated, { path: c.path });
  };
</script>

<article class="turn" data-testid="turn" data-status={turn.status}>
  <p class="you"><span class="tag">{t(m.turn_new_sound)}</span> <span data-testid="turn-text">{turn.text}</span></p>
  {#if turn.status === 'running'}
    <section class="card running" data-testid="variation-card" aria-live="polite">
      {#if v.progress.stage === 'engine'}
        <progress max={ENGINE_VALUES} value={v.progress.engineValues}></progress>
        <p class="stage" data-testid="progress-label">{t(m.progress_engine, { n: v.progress.engineValues, total: ENGINE_VALUES })}</p>
      {:else}
        <progress max={ENGINE_VALUES} value={ENGINE_VALUES}></progress>
        <p class="stage" data-testid="progress-label">
          {#each STAGES as [id, label], i (id)}
            {#if i > 0}<span aria-hidden="true"> → </span>{/if}<span class:current={id === v.progress.stage} aria-current={id === v.progress.stage ? 'step' : undefined}>{t(label)}</span>
          {/each}
        </p>
      {/if}
      <p class="muted">{t(m.turn_running)}</p>
    </section>
  {:else if turn.status === 'cancelled'}
    <p class="muted" data-testid="turn-cancelled">{t(m.turn_cancelled)}</p>
  {:else if turn.status === 'failed' && v.failure !== null}
    <div class="error" role="alert" data-testid="turn-failed" data-failure={v.failure}>
      <p>{t(m.turn_failed)} {t(FAILURES[v.failure])}</p>
      {#if v.failure === 'auth'}
        <button type="button" onclick={onsettings}>{t(m.failure_open_settings)}</button>
      {/if}
    </div>
  {:else if v.card}
    <section class="card" data-testid="variation-card" data-entry={v.entryId}>
      <h3 data-testid="card-name">{v.card.name}</h3>
      <dl>
        <dt>{t(m.card_macros)}</dt>
        <dd data-testid="card-macros">{v.card.macroNames.join(' · ')}</dd>
        <dt>{t(m.card_osc_a)}</dt>
        <dd data-testid="card-osc-a">{v.card.oscATable}</dd>
        <dt>{t(m.card_pattern)}</dt>
        <dd data-testid="card-pattern">{modeLabel(v.card.patternMode)} · {t(m.card_tempo, { bpm: fmt.number(v.card.tempo) })}</dd>
      </dl>
      {#if !v.loaded}<p class="muted">{t(m.turn_kept_only)}</p>{/if}
    </section>
    <p class="explanation" data-testid="explanation">{v.explanation}</p>
    {#if v.report.length > 0}
      <details class="report" data-testid="validation-report">
        <summary>{t(m.report_corrected, { count: v.report.length })}</summary>
        <ul>
          {#each v.report as c, i (i)}<li>{correction(c)}</li>{/each}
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
  .card {
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    padding: 0.5rem 0.7rem;
    background: #181b23;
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
  .report {
    font-size: 0.85rem;
    color: #e6b54f;
  }
  button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.6rem;
  }
</style>
