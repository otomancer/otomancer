<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { i18n, t } from '../i18n/i18n.svelte.ts';
  import { PSEUDO_LANGUAGE } from '../i18n/pseudo.ts';

  // Each language is listed by its own name, whatever the UI language is (docs/localization.md). The Settings
  // panel is a later ticket; until it exists the selector sits on the page.
  const NAMES: Record<string, string> = {
    en: 'English',
    it: 'Italiano',
    fr: 'Français',
    es: 'Español',
    de: 'Deutsch',
    ja: '日本語',
    'zh-Hans': '简体中文',
  };
</script>

<label class="language">
  <span>{t(m.language_label)}</span>
  <select
    data-testid="language-select"
    value={i18n.language}
    onchange={(e) => i18n.setLanguage(e.currentTarget.value)}
  >
    {#each i18n.available as language (language)}
      <option value={language}>{import.meta.env.DEV && language === PSEUDO_LANGUAGE ? t(m.language_pseudo) : (NAMES[language] ?? language)}</option>
    {/each}
  </select>
</label>

<style>
  .language {
    display: inline-flex;
    gap: 0.5rem;
    align-items: center;
    color: #9aa1b2;
    font-size: 0.9rem;
  }
  select {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.4rem;
  }
</style>
