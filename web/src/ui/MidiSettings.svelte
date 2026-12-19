<script lang="ts">
  import type { MidiConnectionState } from '../state/midiAccess.ts';
  import type { MidiInputState } from '../state/midiInput.ts';
  import { MIDI_TARGETS } from '../state/midiBindings.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  // Settings › MIDI (docs/input.md): enable, the device filter, and the Macro bindings with clear and reset. It is a
  // panel opened from the MIDI indicator until the Settings screen exists (ticket 19).
  let {
    connection,
    input,
    macroNames,
    onenable,
    onprefer,
    onclear,
    onreset,
    onclose,
  }: {
    connection: MidiConnectionState;
    input: MidiInputState;
    macroNames: readonly string[];
    onenable: () => void;
    onprefer: (id: string | null) => void;
    onclear: (target: number) => void;
    onreset: () => void;
    onclose: () => void;
  } = $props();
</script>

<section class="midi" data-testid="midi-settings" aria-label={t(m.midi_settings_label)}>
  <div class="head">
    <h3>{t(m.midi_settings_title)}</h3>
    <button type="button" data-testid="midi-settings-close" onclick={onclose}>{t(m.midi_close)}</button>
  </div>
  {#if connection.status !== 'on'}
    <button type="button" data-testid="midi-settings-enable" onclick={onenable}>{t(m.midi_enable)}</button>
    {#if connection.status === 'denied'}<p class="warn" data-testid="midi-denied">{t(m.midi_denied)}</p>{/if}
  {:else}
    <label>
      {t(m.midi_device_filter)}
      <select data-testid="midi-device" value={connection.preferred ?? ''} onchange={(e) => onprefer(e.currentTarget.value || null)}>
        <option value="">{t(m.midi_all_devices)}</option>
        {#each connection.inputs as device (device.id)}
          <option value={device.id}>{device.name}</option>
        {/each}
      </select>
    </label>
    {#if connection.inputs.length === 0}<p class="note">{t(m.midi_no_devices)}</p>{/if}
  {/if}
  <h4>{t(m.midi_bindings_title)}</h4>
  <ul>
    {#each { length: MIDI_TARGETS } as _, i (i)}
      <li data-testid="midi-binding-{i}">
        <span class="target">{macroNames[i]}</span>
        <span class="cc">{input.bindings[i] == null ? t(m.midi_unbound) : t(m.midi_cc, { cc: input.bindings[i] })}</span>
        <button
          type="button"
          data-testid="midi-clear-{i}"
          disabled={input.bindings[i] == null}
          aria-label={t(m.midi_clear_label, { name: macroNames[i] })}
          onclick={() => onclear(i)}>{t(m.midi_clear)}</button
        >
      </li>
    {/each}
  </ul>
  <button type="button" data-testid="midi-reset" onclick={onreset}>{t(m.midi_reset)}</button>
</section>

<style>
  .midi {
    position: fixed;
    top: 3rem;
    right: 1rem;
    z-index: 20;
    width: 20rem;
    max-width: calc(100vw - 2rem);
    padding: 0.75rem;
    background: #1d2029;
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h3,
  h4 {
    margin: 0;
    font-size: 0.95rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  li {
    display: grid;
    grid-template-columns: 1fr auto auto;
    gap: 0.5rem;
    align-items: center;
    font-size: 0.9rem;
  }
  .cc,
  .note {
    color: #9aa1b2;
  }
  .warn {
    color: #ff8d8d;
    margin: 0;
    font-size: 0.85rem;
  }
  .note {
    margin: 0;
    font-size: 0.85rem;
  }
  button,
  select {
    background: #14161c;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.6rem;
  }
  button:disabled {
    opacity: 0.4;
  }
</style>
