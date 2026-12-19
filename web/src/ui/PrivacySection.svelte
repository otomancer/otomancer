<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { PROVIDERS } from '../providers/models.ts';
  import { OPENROUTER_LINKS, PROVIDER_LINKS, PROVIDER_NAMES } from '../providers/info.ts';
</script>

<!-- Settings › Privacy (docs/privacy.md, Disclosure). -->
<section data-testid="privacy-section" aria-label={t(m.privacy_title)}>
  <h3>{t(m.privacy_title)}</h3>
  <h4>{t(m.privacy_request_title)}</h4>
  <p>{t(m.privacy_request_body)}</p>
  <h4>{t(m.privacy_server_title)}</h4>
  <p>{t(m.privacy_server_body)}</p>
  <h4>{t(m.privacy_sharing_title)}</h4>
  <p>{t(m.privacy_sharing_body)}</p>
  <h4>{t(m.privacy_backups_title)}</h4>
  <p>{t(m.privacy_backups_body)}</p>
  <h4>{t(m.privacy_policies_title)}</h4>
  <ul>
    {#each PROVIDERS as p (p)}
      <li><a href={PROVIDER_LINKS[p].policy} target="_blank" rel="noopener noreferrer">{t(m.privacy_policy_link, { provider: PROVIDER_NAMES[p] })}</a></li>
    {/each}
    <li><a href={OPENROUTER_LINKS.policy} target="_blank" rel="noopener noreferrer">{t(m.privacy_policy_link, { provider: 'OpenRouter' })}</a></li>
  </ul>
  <h4>{t(m.privacy_advice_title)}</h4>
  <p>{t(m.privacy_advice_body)}</p>
  <ul>
    {#each PROVIDERS as p (p)}
      <li><a href={PROVIDER_LINKS[p].keyPage} target="_blank" rel="noopener noreferrer">{t(m.privacy_key_page, { provider: PROVIDER_NAMES[p] })}</a></li>
    {/each}
    <li><a href={OPENROUTER_LINKS.keyPage} target="_blank" rel="noopener noreferrer">{t(m.privacy_key_page, { provider: 'OpenRouter' })}</a></li>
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
</style>
