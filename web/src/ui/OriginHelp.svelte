<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import type { PresetId } from '../providers/endpoints.ts';

  // The fix for a local server that refuses the app's origin, per preset (docs/privacy.md, Local runtimes), with the
  // origin filled in. All three operating systems are shown for Ollama: the app does not detect the OS. Commands are
  // not translated.
  let { preset, origin }: { preset: PresetId; origin: string } = $props();

  let copied = $state<string | null>(null);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = text;
    } catch {
      copied = null; // the clipboard may be refused; the command can still be selected
    }
  }

  interface Step {
    readonly text: string;
    readonly commands: readonly string[];
  }
  const steps = $derived.by((): readonly Step[] => {
    switch (preset) {
      case 'ollama':
        return [
          { text: t(m.origin_help_ollama_linux), commands: ['sudo systemctl edit ollama.service', `Environment="OLLAMA_ORIGINS=${origin}"`, 'sudo systemctl daemon-reload && sudo systemctl restart ollama'] },
          { text: t(m.origin_help_ollama_macos), commands: [`launchctl setenv OLLAMA_ORIGINS "${origin}"`] },
          { text: t(m.origin_help_ollama_windows), commands: ['OLLAMA_ORIGINS', origin] },
        ];
      case 'lmstudio':
        return [{ text: t(m.origin_help_lmstudio), commands: ['lms server start --cors'] }];
      case 'llamacpp':
        return [{ text: t(m.origin_help_llamacpp), commands: [`llama-server --cors-origins ${origin}`] }];
      default:
        return [{ text: t(m.origin_help_custom), commands: [origin] }];
    }
  });
</script>

<p>{t(m.origin_help_origin)} <code>{origin}</code></p>
{#each steps as step (step.text)}
  <p>{step.text}</p>
  {#each step.commands as command (command)}
    <div class="command">
      <code>{command}</code>
      <button type="button" data-testid="copy-command" aria-label={t(m.origin_help_copy_label, { text: command })} onclick={() => void copy(command)}>
        {copied === command ? t(m.origin_help_copied) : t(m.origin_help_copy)}
      </button>
    </div>
  {/each}
{/each}
{#if preset === 'ollama' || preset === 'llamacpp'}<p>{t(m.origin_help_restart)}</p>{/if}

<style>
  p {
    margin: 0.3rem 0;
  }
  .command {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin: 0.2rem 0;
  }
  code {
    background: #14161c;
    border: 1px solid #2b2f3b;
    border-radius: 3px;
    padding: 0.1rem 0.4rem;
    overflow-wrap: anywhere;
    user-select: all;
  }
</style>
