<script lang="ts">
  import type { Snippet } from 'svelte'
  import { hive } from '../lib/store.svelte'
  import { handleModalKeydown, registerModal, unregisterModal } from '../lib/modal-keys'

  let {
    title,
    onclose,
    busy = false,
    wide = false,
    actions,
    children,
  }: { title: string; onclose: () => void; busy?: boolean; wide?: boolean; actions?: Snippet; children: Snippet } = $props()

  const modalId = Symbol('modal')
  const effectiveBusy = $derived(busy || hive.modalBusy)

  $effect(() => {
    registerModal(modalId)
    const onKeydown = (e: KeyboardEvent) => {
      handleModalKeydown(e, { id: modalId, busy: effectiveBusy, onclose })
    }
    window.addEventListener('keydown', onKeydown, true)
    return () => {
      window.removeEventListener('keydown', onKeydown, true)
      unregisterModal(modalId)
    }
  })
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => e.target === e.currentTarget && !effectiveBusy && onclose()}>
  <div class="sheet" class:wide role="dialog" aria-modal="true" aria-label={title}>
    <header>
      <h2>{title}</h2>
      <button type="button" class="btn" onclick={onclose} disabled={effectiveBusy}>Close</button>
      {#if actions}{@render actions()}{/if}
    </header>
    <div class="body">{@render children()}</div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed; inset: 0; background: rgba(0, 0, 0, .55);
    display: grid; place-items: center; padding: 20px; z-index: 40;
  }
  .sheet {
    width: min(640px, 100%); max-height: 85vh; display: grid; grid-template-rows: auto 1fr;
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    overflow: hidden;
  }
  .sheet.wide { width: min(1100px, 100%); max-height: 92vh; }
  header {
    display: flex; align-items: center; gap: 8px; padding: 12px 14px;
    border-bottom: 1px solid var(--line);
  }
  h2 { margin: 0; font-size: 1rem; margin-right: auto; }
  .body { padding: 14px; overflow: auto; }
</style>
