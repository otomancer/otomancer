<script lang="ts">
  import type { Cover } from '../state/cover.ts';

  // A Patch's procedural cover as inline SVG. Colours and sizes are presentation attributes, so the CSP needs no
  // `img-src` or `style-src` addition (docs/privacy.md, Site hardening). It takes its container's width.
  let { cover }: { cover: Cover } = $props();
  const light = (hue: number, l: number) => `hsl(${hue}, 70%, ${l}%)`;
</script>

<svg viewBox="0 0 100 40" aria-hidden="true" focusable="false" data-testid="cover">
  <rect width="100" height="40" fill={`hsl(${cover.hue}, 45%, ${cover.lightness}%)`} />
  {#each cover.speckles as s, i (i)}<circle cx={s.x} cy={s.y} r="0.7" fill="#fff" fill-opacity="0.55" />{/each}
  {#each cover.rings as ring, i (i)}<circle cx={cover.orb.x} cy={cover.orb.y} r={ring.r} fill="none" stroke={light(cover.hue, 70)} stroke-opacity={ring.opacity} />{/each}
  <circle cx={cover.orb.x} cy={cover.orb.y} r={cover.orb.r} fill={light(cover.hue, 65)} />
  <path d={cover.wave} fill="none" stroke={light(cover.waveHue, 72)} stroke-width="1.6" />
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    /* The shape of the viewBox, so nothing of the drawing is cropped wherever it is shown. */
    aspect-ratio: 5 / 2;
    border-radius: 3px;
  }
</style>
