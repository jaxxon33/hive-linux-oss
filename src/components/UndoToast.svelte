<script lang="ts">
  import { hive } from '../lib/store.svelte'
</script>

<!-- "Settled · Undo" for a few seconds after a settle or snooze. -->
{#if hive.undoOffer}
  <div class="undo-toast" role="status" aria-live="polite" aria-atomic="true">
    <span>{hive.undoOffer.label}</span>
    <button type="button" class="btn primary" data-testid="undo-triage" onclick={() => hive.undo()}>Undo</button>
  </div>
{/if}

<style>
  .undo-toast {
    position: fixed;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 8px 10px 8px 18px;
    border-radius: 999px;
    background: var(--elevated);
    color: var(--text);
    border: 1px solid var(--border);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    z-index: 50;
  }
</style>
