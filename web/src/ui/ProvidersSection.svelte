<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import type { KeyState } from '../keys/keyStore.ts';
  import { CURATED_MODELS, DEFAULT_MODEL, PROVIDERS, isCurated } from '../providers/models.ts';
  import type { Provider } from '../providers/models.ts';
  import { PROVIDER_NAMES } from '../providers/info.ts';
  import type { KeyTestResult } from '../providers/keyTest.ts';
  import { endpointName } from '../providers/endpoints.ts';
  import EndpointsSection from './EndpointsSection.svelte';
  import type { EndpointsProps } from './EndpointsSection.svelte';

  // Settings › Providers (docs/privacy.md): the active provider and model, and one key per first-party provider, tested on
  // save, with the disclosure next to the field; then the saved OpenAI-compatible endpoints. Key values never come back here: only the last 4 characters.
  let {
    keys,
    provider,
    models,
    onprovider,
    onmodel,
    onsave,
    ontest,
    onforget,
    onforgetall,
    ondetails,
    endpoints,
    plugin = false,
  }: {
    keys: KeyState;
    /** A first-party provider or a saved endpoint's id. */
    provider: string;
    models: Readonly<Record<string, string>>;
    onprovider: (p: string) => void;
    onmodel: (p: string, id: string) => void;
    /** Saves the key and runs the token-free test call. */
    onsave: (p: Provider, key: string, remember: boolean) => Promise<KeyTestResult>;
    /** Tests the key already saved. */
    ontest: (p: Provider) => Promise<KeyTestResult>;
    onforget: (p: string) => void;
    onforgetall: () => void;
    ondetails: () => void;
    endpoints: EndpointsProps;
    /** The Plugin's window: the key stays on this computer, not in a browser (docs/privacy.md, Plugin). */
    plugin?: boolean;
  } = $props();

  let drafts = $state<Record<string, string>>({});
  let remember = $state<Record<string, boolean>>({});
  let results = $state<Record<string, KeyTestResult | 'testing'>>({});

  const modelOf = (p: Provider) => models[p] ?? DEFAULT_MODEL[p];
  const rememberOf = (p: Provider) => remember[p] ?? keys.entries[p]?.remember ?? true;

  async function save(p: Provider) {
    const key = drafts[p]?.trim() ?? '';
    if (key === '') return;
    results[p] = 'testing';
    const result = await onsave(p, key, rememberOf(p));
    drafts[p] = '';
    results[p] = result;
  }
  async function retest(p: Provider) {
    results[p] = 'testing';
    results[p] = await ontest(p);
  }
  function resultText(r: KeyTestResult): string {
    switch (r.kind) {
      case 'ok':
        return r.usable.length > 0 ? t(m.providers_result_ok_models, { models: r.usable.join(', ') }) : t(m.providers_result_ok_no_models);
      case 'rejected':
        return t(m.providers_result_rejected);
      case 'network':
        return t(m.providers_result_network);
      case 'blocked':
        return t(m.providers_result_blocked);
    }
  }
</script>

<section data-testid="providers-section">
  <label class="row">
    {t(m.providers_active)}
    <select data-testid="provider-select" value={provider} onchange={(e) => onprovider(e.currentTarget.value)}>
      {#each PROVIDERS as p (p)}<option value={p}>{PROVIDER_NAMES[p]}</option>{/each}
      {#each endpoints.endpoints as e (e.id)}<option value={e.id}>{endpointName(e, t(m.endpoints_preset_custom))}</option>{/each}
    </select>
  </label>

  {#each PROVIDERS as p (p)}
    {@const entry = keys.entries[p]}
    {@const result = results[p]}
    <fieldset data-testid="provider-{p}">
      <legend>{PROVIDER_NAMES[p]}</legend>
      <label class="row">
        {t(m.providers_model)}
        <input
          type="text"
          list="models-{p}"
          data-testid="model-{p}"
          value={modelOf(p)}
          spellcheck="false"
          onchange={(e) => onmodel(p, e.currentTarget.value)}
        />
        <datalist id="models-{p}">
          {#each CURATED_MODELS[p] as id (id)}<option value={id}></option>{/each}
        </datalist>
        <span class="tag" data-testid="model-tag-{p}">{isCurated(p, modelOf(p)) ? t(m.providers_model_curated) : t(m.providers_model_untested)}</span>
      </label>
      <p class="hint">{t(m.providers_model_custom_hint)}</p>

      <div class="row" data-testid="key-status-{p}">
        {#if entry}
          <span data-testid="key-mask-{p}">{t(m.providers_key_saved, { mask: `••••${entry.last4}` })}</span>
          <button type="button" data-testid="key-test-{p}" disabled={result === 'testing'} onclick={() => void retest(p)}>{t(m.providers_test)}</button>
          <button type="button" data-testid="key-forget-{p}" aria-label={t(m.providers_forget_label, { provider: PROVIDER_NAMES[p] })} onclick={() => {
              delete results[p];
              onforget(p);
            }}>{t(m.providers_forget)}</button>
        {:else}
          <span>{t(m.providers_key_none)}</span>
        {/if}
      </div>

      <label class="row">
        {t(m.providers_key_label, { provider: PROVIDER_NAMES[p] })}
        <input
          type="password"
          autocomplete="off"
          spellcheck="false"
          data-testid="key-input-{p}"
          placeholder={t(m.providers_key_placeholder)}
          bind:value={drafts[p]}
        />
      </label>
      <label class="row">
        <input type="checkbox" data-testid="key-remember-{p}" checked={rememberOf(p)} onchange={(e) => (remember[p] = e.currentTarget.checked)} />
        {t(m.providers_remember)}
      </label>
      {#if !rememberOf(p)}<p class="hint">{plugin ? t(m.providers_remember_off_hint_plugin) : t(m.providers_remember_off_hint)}</p>{/if}
      <button type="button" data-testid="key-save-{p}" disabled={(drafts[p] ?? '').trim() === '' || result === 'testing'} onclick={() => void save(p)}>
        {result === 'testing' ? t(m.providers_testing) : t(m.providers_save)}
      </button>
      {#if result && result !== 'testing'}
        <p class="result" data-testid="key-result-{p}" data-kind={result.kind}>{resultText(result)}</p>
      {/if}

      <!-- The disclosure, visible before saving (docs/privacy.md, Disclosure). -->
      <p class="disclosure" data-testid="disclosure-{p}">
        {plugin ? t(m.disclosure_cloud_plugin, { provider: PROVIDER_NAMES[p] }) : t(m.disclosure_cloud, { provider: PROVIDER_NAMES[p] })}
        <button type="button" class="link" data-testid="disclosure-details-{p}" onclick={ondetails}>{t(m.disclosure_details)}</button>
      </p>
    </fieldset>
  {/each}

  <EndpointsSection {...endpoints} {keys} {models} {onmodel} {ondetails} {plugin} />

  <button type="button" data-testid="keys-forget-all" disabled={Object.keys(keys.entries).length === 0} onclick={() => {
      results = {};
      onforgetall();
    }}>{t(m.providers_forget_all)}</button>
  <p class="hint">{t(m.providers_forget_note)}</p>
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  fieldset {
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  .hint,
  .disclosure {
    margin: 0;
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .result {
    margin: 0;
    font-size: 0.9rem;
  }
  .result[data-kind='ok'] {
    color: #7fd1ae;
  }
  .result:not([data-kind='ok']) {
    color: #ff8d8d;
  }
  .tag {
    font-size: 0.8rem;
    color: #9aa1b2;
  }
  .link {
    background: none;
    border: none;
    color: #8fb4ff;
    text-decoration: underline;
    padding: 0;
    cursor: pointer;
  }
  input[type='text'],
  input[type='password'] {
    min-width: 16rem;
  }
</style>
