<script lang="ts">
  import type { Snippet } from 'svelte'
  import { shouldCloseModalOnKey } from '../lib/modal-keys'

  let {
    title,
    onclose,
    busy = false,
    wide = false,
    actions,
    children,
  }: { title: string; onclose: () => void; busy?: boolean; wide?: boolean; actions?: Snippet; children: Snippet } = $props()

  function onKeydown(e: KeyboardEvent) {
    if (shouldCloseModalOnKey(e.key, busy)) {
      e.preventDefault()
      onclose()
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => e.target === e.currentTarget && !busy && onclose()}>
  <div class="sheet" class:wide role="dialog" aria-modal="true" aria-label={title}>
    <header>
      <h2>{title}</h2>
      <button type="button" class="btn" onclick={onclose} disabled={busy}>Close</button>
      {#if actions}{@render actions()}{/if}
    </header>
    <div class="body">{@render children()}</div>
  </div>
</div>
