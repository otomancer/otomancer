<script lang="ts" module>
  import type { Endpoint, PresetId } from '../providers/endpoints.ts';
  import type { EndpointStatus } from '../providers/endpointTest.ts';

  export interface ConnectStatus {
    readonly id: string;
    readonly status: 'waiting' | 'blocked' | 'rejected' | 'network';
  }
  export interface EndpointsProps {
    endpoints: readonly Endpoint[];
    /** The result of the last test of each, by endpoint id; kept by the app so it outlives this screen. */
    results: Readonly<Record<string, EndpointStatus>>;
    connecting: ConnectStatus | null;
    /** `baseUrl` is given for Custom, whose address the user enters. */
    onadd: (preset: PresetId, baseUrl?: string) => void;
    /** `true` when the key was forgotten because the server changed. */
    onedit: (id: string, changes: { name?: string; baseUrl?: string }) => boolean;
    onremove: (id: string) => void;
    /** Saves the key, when one is given, and runs the token-free test. */
    onendpointtest: (id: string, key: string, remember: boolean) => Promise<void>;
    onconnect: (id: string, remember: boolean) => void;
    onredirect: (id: string, remember: boolean) => void;
    oncancelconnect: () => void;
    onforgetkey: (id: string) => void;
  }
</script>

<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';
  import type { KeyState } from '../keys/keyStore.ts';
  import { PRESETS, PRESET_IDS, checkBaseUrl, endpointName, isLoopback, keyIdOf, pointsToOpenRouter, recipientOf } from '../providers/endpoints.ts';
  import type { BaseUrlProblem } from '../providers/endpoints.ts';
  import OriginHelp from './OriginHelp.svelte';

  // Settings › Providers, the saved OpenAI-compatible endpoints (docs/privacy.md, Providers and endpoints, Local
  // runtimes, OpenRouter connect): presets, optional keys, test on save, the model menu and the disclosure.
  let {
    keys,
    models,
    onmodel,
    onforgetkey,
    ondetails,
    endpoints,
    results,
    connecting,
    onadd,
    onedit,
    onremove,
    onendpointtest,
    onconnect,
    onredirect,
    oncancelconnect,
    plugin = false,
  }: EndpointsProps & {
    keys: KeyState;
    models: Readonly<Record<string, string>>;
    onmodel: (id: string, model: string) => void;
    ondetails: () => void;
    /** The Plugin's window: no OpenRouter connect (it needs a pop-up window and a page that reloads), no browser-specific notes. */
    plugin?: boolean;
  } = $props();

  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  let preset = $state<PresetId>('openrouter');
  let customUrl = $state('');
  const customProblem = $derived(customUrl.trim() === '' ? null : checkBaseUrl(customUrl.trim()));
  let drafts = $state<Record<string, string>>({});
  let remember = $state<Record<string, boolean>>({});
  let urlProblems = $state<Record<string, BaseUrlProblem | null>>({});
  let keyDropped = $state<Record<string, boolean>>({});

  const rememberOf = (e: Endpoint) => remember[e.id] ?? keys.entries[keyIdOf(e)]?.remember ?? true;
  const presetLabel = (id: PresetId) => PRESETS[id].name || t(m.endpoints_preset_custom);
  const nameOf = (e: Endpoint) => endpointName(e, t(m.endpoints_preset_custom));
  const problemText = (p: BaseUrlProblem) => t(p === 'invalid' ? m.endpoints_url_invalid : p === 'insecure' ? m.endpoints_url_insecure : m.endpoints_url_extras);
  const usd = (value: number) => fmt.number(value, { style: 'currency', currency: 'USD' });

  function add() {
    if (preset !== 'custom') return onadd(preset);
    onadd(preset, customUrl.trim());
    customUrl = '';
  }
  function editUrl(e: Endpoint, value: string) {
    const url = value.trim();
    const problem = checkBaseUrl(url);
    urlProblems[e.id] = problem;
    if (problem === null && url !== e.baseUrl) keyDropped[e.id] = onedit(e.id, { baseUrl: url });
  }
  async function test(e: Endpoint) {
    const key = drafts[e.id]?.trim() ?? '';
    drafts[e.id] = '';
    await onendpointtest(e.id, key, rememberOf(e));
  }
</script>

<div data-testid="endpoints">
  <h3>{t(m.endpoints_title)}</h3>
  <p class="hint">{t(m.endpoints_intro)}</p>

  {#each endpoints as e (e.id)}
    {@const entry = keys.entries[keyIdOf(e)]}
    {@const result = results[e.id]}
    {@const local = isLoopback(e.baseUrl)}
    {@const listed = result && result !== 'testing' && result.kind === 'ok' ? result.models : []}
    <fieldset data-testid="endpoint-{e.preset}">
      <legend>{nameOf(e)}</legend>
      <label class="row">
        {t(m.endpoints_name)}
        <input type="text" data-testid="endpoint-name-{e.preset}" value={e.name} onchange={(ev) => onedit(e.id, { name: ev.currentTarget.value })} />
      </label>
      <label class="row">
        {t(m.endpoints_url)}
        <input type="url" data-testid="endpoint-url-{e.preset}" value={e.baseUrl} spellcheck="false" onchange={(ev) => editUrl(e, ev.currentTarget.value)} />
      </label>
      {#if urlProblems[e.id]}<p class="bad" role="alert" data-testid="endpoint-url-problem-{e.preset}">{problemText(urlProblems[e.id]!)}</p>{/if}
      {#if keyDropped[e.id]}<p class="hint">{t(m.endpoints_url_key_forgotten)}</p>{/if}

      <label class="row">
        {t(m.providers_model)}
        <input type="text" data-testid="endpoint-model-{e.preset}" value={models[e.id] ?? ''} spellcheck="false" onchange={(ev) => onmodel(e.id, ev.currentTarget.value)} />
        <span class="tag">{t(m.providers_model_untested)}</span>
      </label>
      {#if listed.length > 0}
        <label class="row">
          {t(m.endpoints_models_list)}
          <select data-testid="endpoint-models-{e.preset}" value={listed.includes(models[e.id] ?? '') ? models[e.id] : ''} onchange={(ev) => ev.currentTarget.value !== '' && onmodel(e.id, ev.currentTarget.value)}>
            <option value="">{t(m.endpoints_models_choose)}</option>
            {#each listed as id (id)}<option value={id}>{id}</option>{/each}
          </select>
        </label>
      {/if}

      <!-- The key it creates is OpenRouter's, so only for an endpoint that points there. -->
      {#if !plugin && PRESETS[e.preset].connects && pointsToOpenRouter(e)}
        <div class="row">
          <button type="button" data-testid="openrouter-connect" disabled={connecting?.status === 'waiting'} onclick={() => onconnect(e.id, rememberOf(e))}>{t(m.openrouter_connect)}</button>
        </div>
        <p class="hint">{t(m.openrouter_connect_hint)}</p>
        {#if connecting?.id === e.id}
          {#if connecting.status === 'waiting'}
            <p class="row" role="status" data-testid="openrouter-waiting">
              {t(m.openrouter_waiting)}
              <button type="button" onclick={oncancelconnect}>{t(m.openrouter_cancel)}</button>
            </p>
          {:else if connecting.status === 'blocked'}
            <div class="warning" role="alert" data-testid="openrouter-blocked">
              <p>{t(m.openrouter_blocked)}</p>
              <button type="button" data-testid="openrouter-redirect" onclick={() => onredirect(e.id, rememberOf(e))}>{t(m.openrouter_redirect)}</button>
              <button type="button" onclick={oncancelconnect}>{t(m.openrouter_cancel)}</button>
            </div>
          {:else}
            <p class="bad" role="alert">{t(connecting.status === 'rejected' ? m.openrouter_failed_rejected : m.openrouter_failed_network)}</p>
          {/if}
        {/if}
      {/if}

      <div class="row" data-testid="endpoint-key-status-{e.preset}">
        {#if entry}
          <span data-testid="endpoint-key-mask-{e.preset}">{t(m.providers_key_saved, { mask: `••••${entry.last4}` })}</span>
          <button type="button" data-testid="endpoint-key-forget-{e.preset}" aria-label={t(m.providers_forget_label, { provider: nameOf(e) })} onclick={() => onforgetkey(e.id)}>{t(m.providers_forget)}</button>
        {:else}
          <span>{t(m.providers_key_none)}</span>
        {/if}
      </div>
      <label class="row">
        {PRESETS[e.preset].keyRequired ? t(m.providers_key_label, { provider: nameOf(e) }) : t(m.endpoints_key_optional, { provider: nameOf(e) })}
        <input type="password" autocomplete="off" spellcheck="false" data-testid="endpoint-key-{e.preset}" placeholder={t(m.providers_key_placeholder)} bind:value={drafts[e.id]} />
      </label>
      <label class="row">
        <input type="checkbox" data-testid="endpoint-remember-{e.preset}" checked={rememberOf(e)} onchange={(ev) => (remember[e.id] = ev.currentTarget.checked)} />
        {t(m.providers_remember)}
      </label>
      {#if !rememberOf(e)}<p class="hint">{plugin ? t(m.providers_remember_off_hint_plugin) : t(m.providers_remember_off_hint)}</p>{/if}

      <!-- Before the first call, so Chrome's prompt is expected (docs/privacy.md, Local runtimes). -->
      {#if local && !plugin}<p class="hint" data-testid="loopback-notice-{e.preset}">{t(m.endpoints_loopback_notice)}</p>{/if}
      <div class="row">
        <button
          type="button"
          data-testid="endpoint-test-{e.preset}"
          disabled={result === 'testing' || (PRESETS[e.preset].keyRequired && !entry && (drafts[e.id] ?? '').trim() === '')}
          onclick={() => void test(e)}
        >
          {result === 'testing' ? t(m.providers_testing) : t(m.endpoints_save_test)}
        </button>
        <button type="button" data-testid="endpoint-remove-{e.preset}" onclick={() => onremove(e.id)}>{t(m.endpoints_remove)}</button>
      </div>
      {#if result && result !== 'testing'}
        <div class="result" class:bad={result.kind !== 'ok'} data-testid="endpoint-result-{e.preset}" data-kind={result.kind}>
          {#if result.kind === 'ok'}
            {#if result.credit}
              {t(m.endpoints_result_ok_key)}
              {result.credit.limit === null || result.credit.remaining === null ? t(m.openrouter_no_limit) : t(m.openrouter_limit, { limit: usd(result.credit.limit), remaining: usd(result.credit.remaining) })}
            {:else}
              {t(m.endpoints_result_ok, { count: fmt.number(result.models.length) })}
            {/if}
          {:else if result.kind === 'rejected'}
            {t(m.endpoints_result_rejected)}
          {:else}
            {result.denied ? t(m.endpoints_result_denied) : t(m.endpoints_result_network)}
          {/if}
        </div>
      {/if}
      {#if local}
        <details open={!!result && result !== 'testing' && result.kind === 'network'} data-testid="origin-help-{e.preset}">
          <summary>{t(m.origin_help_title)}</summary>
          <OriginHelp preset={e.preset} {origin} />
        </details>
      {/if}

      <p class="hint" data-testid="endpoint-disclosure-{e.preset}">
        {local ? t(m.disclosure_local) : plugin ? t(m.disclosure_cloud_plugin, { provider: recipientOf(e) }) : t(m.disclosure_cloud, { provider: recipientOf(e) })}
        <button type="button" class="link" onclick={ondetails}>{t(m.disclosure_details)}</button>
      </p>
    </fieldset>
  {/each}

  <div class="row">
    <label class="row">
      {t(m.endpoints_preset)}
      <select data-testid="endpoint-preset" bind:value={preset}>
        {#each PRESET_IDS as id (id)}<option value={id}>{presetLabel(id)}</option>{/each}
      </select>
    </label>
    {#if preset === 'custom'}
      <label class="row">
        {t(m.endpoints_url)}
        <input type="url" data-testid="endpoint-add-url" spellcheck="false" bind:value={customUrl} />
      </label>
    {/if}
    <button type="button" data-testid="endpoint-add" disabled={preset === 'custom' && (customUrl.trim() === '' || customProblem !== null)} onclick={add}>{t(m.endpoints_add)}</button>
  </div>
  {#if preset === 'custom' && customProblem}<p class="bad" role="alert" data-testid="endpoint-add-problem">{problemText(customProblem)}</p>{/if}
</div>

<style>
  div[data-testid='endpoints'],
  fieldset {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  fieldset {
    border: 1px solid #2b2f3b;
    border-radius: 4px;
  }
  h3 {
    margin: 0.5rem 0 0;
    font-size: 0.95rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
  }
  .hint {
    margin: 0;
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .tag {
    font-size: 0.8rem;
    color: #9aa1b2;
  }
  .result {
    font-size: 0.9rem;
    color: #7fd1ae;
  }
  .bad {
    margin: 0;
    color: #ff8d8d;
    font-size: 0.9rem;
  }
  .warning {
    border: 1px solid #e6b54f;
    border-radius: 4px;
    background: #2a251a;
    padding: 0.5rem 0.75rem;
  }
  .link {
    background: none;
    border: none;
    color: #8fb4ff;
    text-decoration: underline;
    padding: 0;
    cursor: pointer;
  }
  details {
    font-size: 0.85rem;
  }
  input[type='text'],
  input[type='url'],
  input[type='password'] {
    min-width: 16rem;
  }
</style>
