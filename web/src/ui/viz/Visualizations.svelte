<script lang="ts">
  import type { AudioTap } from '../../engine/engineHost.ts';
  import Oscilloscope from './Oscilloscope.svelte';
  import Spectrum from './Spectrum.svelte';
  import LevelMeter from './LevelMeter.svelte';

  // Scope, spectrum and level meter (docs/ui.md, Visualizations): `small` next to the Macros in Generate mode, `large`
  // for Perform mode. The width is the container's; only the heights depend on the size.
  let { tap, size = 'small' }: { tap: AudioTap; size?: 'small' | 'large' } = $props();
</script>

<div class="viz {size}" data-testid="visualizations">
  <Oscilloscope {tap} />
  <Spectrum {tap} />
  <LevelMeter {tap} />
</div>

<style>
  .viz {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    min-width: 0;
  }
  .small {
    --scope-height: 3.5rem;
    --spectrum-height: 2.5rem;
    --meter-height: 0.4rem;
  }
  .large {
    --scope-height: 11rem;
    --spectrum-height: 7rem;
    --meter-height: 0.9rem;
  }
</style>
