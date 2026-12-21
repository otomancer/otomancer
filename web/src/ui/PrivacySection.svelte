<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { PROVIDERS } from '../providers/models.ts';
  import { OPENROUTER_LINKS, PROVIDER_LINKS, PROVIDER_NAMES } from '../providers/info.ts';

  // `plugin`: the Plugin's window. It says what leaves this computer and where the keys are kept, and cannot open a page: a link is
  // shown as its address, to copy (docs/privacy.md, Plugin).
  let { plugin = false, keysWhere = null }: { plugin?: boolean; keysWhere?: 'keychain' | 'file' | null } = $props();
</script>

{#snippet link(url: string, text: string)}
  {#if plugin}{text}: <code>{url}</code>{:else}<a href={url} target="_blank" rel="noopener noreferrer">{text}</a>{/if}
{/snippet}

<!-- Settings › Privacy (docs/privacy.md, Disclosure). -->
<section data-testid="privacy-section" aria-label={plugin ? t(m.privacy_title_plugin) : t(m.privacy_title)}>
  <h3>{plugin ? t(m.privacy_title_plugin) : t(m.privacy_title)}</h3>
  <h4>{t(m.privacy_request_title)}</h4>
  <p>{t(m.privacy_request_body)}</p>
  <h4>{t(m.privacy_server_title)}</h4>
  <p>{plugin ? t(m.privacy_server_body_plugin) : t(m.privacy_server_body)}</p>
  {#if plugin}
    <h4>{t(m.privacy_keys_title)}</h4>
    <p data-testid="privacy-keys">{t(m.privacy_keys_body)}</p>
    {#if keysWhere}<p data-testid="privacy-keys-where" data-where={keysWhere}>{keysWhere === 'keychain' ? t(m.privacy_keys_where_keychain) : t(m.privacy_keys_where_file)}</p>{/if}
  {/if}
  <h4>{t(m.privacy_sharing_title)}</h4>
  <p>{t(m.privacy_sharing_body)}</p>
  <h4>{t(m.privacy_backups_title)}</h4>
  <p>{t(m.privacy_backups_body)}</p>
  <h4>{t(m.privacy_policies_title)}</h4>
  {#if plugin}<p class="note">{t(m.privacy_link_hint_plugin)}</p>{/if}
  <ul>
    {#each PROVIDERS as p (p)}
      <li>{@render link(PROVIDER_LINKS[p].policy, t(m.privacy_policy_link, { provider: PROVIDER_NAMES[p] }))}</li>
    {/each}
    <li>{@render link(OPENROUTER_LINKS.policy, t(m.privacy_policy_link, { provider: 'OpenRouter' }))}</li>
  </ul>
  <h4>{t(m.privacy_advice_title)}</h4>
  <p>{t(m.privacy_advice_body)}</p>
  <ul>
    {#each PROVIDERS as p (p)}
      <li>{@render link(PROVIDER_LINKS[p].keyPage, t(m.privacy_key_page, { provider: PROVIDER_NAMES[p] }))}</li>
    {/each}
    <li>{@render link(OPENROUTER_LINKS.keyPage, t(m.privacy_key_page, { provider: 'OpenRouter' }))}</li>
  </ul>
</section>

<style>
  h3,
  h4 {
    margin: 0.5rem 0 0.2rem;
    font-size: 0.95rem;
  }
  h4 {
    font-size: 0.9rem;
    color: #9aa1b2;
  }
  p {
    margin: 0;
    font-size: 0.9rem;
  }
  ul {
    margin: 0.2rem 0;
    padding-left: 1.2rem;
    font-size: 0.9rem;
  }
  a {
    color: #8fb4ff;
  }
  code {
    user-select: text;
    font-size: 0.85rem;
  }
</style>
