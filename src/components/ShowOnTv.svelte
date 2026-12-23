<script lang="ts">
  import { onMount } from 'svelte'
  import { api, errorMessage } from '../lib/api'
  import { settling, type Display, type TvItem } from '../lib/displays'
  import { hive } from '../lib/store.svelte'
  import Modal from './Modal.svelte'
  import TvIcon from './TvIcon.svelte'

  /** Pick a display for one item of a post, then watch it arrive. */
  let { rootId, items }: { rootId: string; items: TvItem[] } = $props()

  // Opened anew for each post, so the first choice does not need to follow the prop.
  // svelte-ignore state_referenced_locally
  let chosen = $state(items[0])
  let sentTo = $state<string | null>(null)
  let busy = $state(false)
  let problem = $state<string | null>(null)
  const displays = $derived(hive.displays?.displays ?? [])

  onMount(() => {
    void hive.refreshDisplays()
    const timer = setInterval(() => { if (!document.hidden) void hive.refreshDisplays() }, 2000)
    return () => clearInterval(timer)
  })

  async function send(display: Display) {
    busy = true
    problem = null
    try {
      await api.displaysAct(display.id, 'show', { url: chosen.url, root: rootId })
      sentTo = display.id
      await hive.refreshDisplays()
    } catch (e) {
      problem = errorMessage(e)
    }
    busy = false
  }
</script>

<Modal title="Show on TV" onclose={() => (hive.modal = null)}>
  {#if items.length > 1}
    <select bind:value={chosen} aria-label="What to show" data-testid="tv-item">
      {#each items as item (item.url)}<option value={item}>{item.label}</option>{/each}
    </select>
  {:else}
    <div class="muted what">{chosen.label}</div>
  {/if}
  {#each displays as display (display.id)}
    <button class="tv" class:sent={sentTo === display.id} disabled={busy || display.state === 'turning_off'} onclick={() => send(display)} data-testid="tv-{display.id}">
      <TvIcon />
      <span class="text"><b>{display.name}</b><span class="small muted" aria-live="polite">{display.detail}</span></span>
      {#if sentTo === display.id && settling(display)}<span class="muted" aria-hidden="true">…</span>{/if}
    </button>
  {/each}
  {#if problem}<div class="error" role="alert">{problem}</div>{/if}
  <button class="btn" onclick={() => { hive.modal = null; hive.go({ name: 'displays' }) }}>All TVs</button>
</Modal>

<style>
  .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tv { display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px 14px; text-align: left; background: var(--elevated); border: 1px solid var(--border); border-radius: 12px; }
  .tv:hover:not(:disabled), .tv.sent { border-color: var(--accent); }
  .tv:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .text { display: grid; gap: 2px; min-width: 0; flex: 1; overflow-wrap: anywhere; }
</style>
