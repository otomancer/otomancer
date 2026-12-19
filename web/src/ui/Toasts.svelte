<script lang="ts">
  import type { Toast } from '../state/toasts.ts';

  let { toasts, ondismiss }: { toasts: readonly Toast[]; ondismiss: (id: number) => void } = $props();
</script>

<div class="toasts" role="status" aria-live="polite">
  {#each toasts as toast (toast.id)}
    <button type="button" class="toast" data-testid="toast" onclick={() => ondismiss(toast.id)}>{toast.text}</button>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    bottom: 1rem;
    left: 1rem;
    z-index: 30;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    max-width: min(26rem, calc(100vw - 2rem));
  }
  .toast {
    text-align: left;
    background: #232734;
    color: #e6e8ee;
    border: 1px solid #3a4052;
    border-radius: 6px;
    padding: 0.5rem 0.8rem;
    font-size: 0.9rem;
  }
</style>
