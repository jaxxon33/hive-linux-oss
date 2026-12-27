<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { relative } from '../lib/dates'
  import { groupSearchHits, newestPerThread } from '../lib/search'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import type { SearchHit } from '../lib/types'
  import Modal from './Modal.svelte'

  let { rootId }: { rootId: string | null } = $props()

  let query = $state('')
  let hits = $state<SearchHit[]>([])
  let searching = $state(false)
  let error = $state<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let field: HTMLInputElement | undefined = $state()
  // A monotonically increasing token so a late reply to an earlier query cannot
  // overwrite a newer one (e.g. typing alpha, then beta, then alpha again).
  let requestGen = 0

  // Ready to type as soon as Search opens (2026-10-17).
  onMount(() => {
    field?.focus()
    return () => {
      clearTimeout(timer)
      ++requestGen
    }
  })

  const trimmed = $derived(query.trim())
  // Home: one newest matching message per thread, newest thread first (Apple parity).
  // A thread search keeps every in-thread hit.
  const inThread = $derived(rootId !== null)
  const groups = $derived(groupSearchHits(hits, inThread))
  const flat = $derived(inThread ? [] : newestPerThread(hits))

  function schedule() {
    clearTimeout(timer)
    const gen = ++requestGen
    const text = query.trim()
    hits = []
    error = null
    if (text.length < 2) {
      searching = false
      return
    }
    searching = true
    timer = setTimeout(() => void run(text, gen), 250)
  }

  async function run(text: string, gen: number) {
    if (gen !== requestGen) return
    try {
      const found = await api.search(text, rootId)
      if (gen !== requestGen) return // a newer query superseded this one
      hits = found.items
      searching = false
    } catch (e) {
      if (gen !== requestGen) return
      error = errorMessage(e)
      hits = []
      searching = false
    }
  }
</script>

<Modal title={rootId ? 'Search this thread' : 'Search'} onclose={() => (hive.modal = null)}>
  <input
    type="search"
    placeholder="Search messages"
    bind:value={query}
    bind:this={field}
    oninput={schedule}
    data-testid="hive-search-field"
    aria-label={rootId ? 'Search this thread' : 'Search messages'}
  />
  {#if error}
    <div class="error" role="alert">{error}</div>
  {:else if searching}
    <div class="muted" role="status" aria-live="polite">Searching…</div>
  {:else if trimmed.length < 2}
    <div class="muted">Type at least two letters.</div>
  {:else if hits.length === 0}
    <div class="muted" role="status" aria-live="polite">No matches.</div>
  {/if}
  {#if !searching}
  {#if !inThread}
    {#each flat as hit (hit.eventId)}
      <button type="button" class="card link search-hit" data-testid="search-hit-{hit.eventId}" onclick={() => hive.openSearchHit(hit)}>
        <span class="muted small">#{hit.channelName} · {hit.label} · {relative(hit.createdAt, hive.now)}</span>
        <span class="search-snippet">{hit.snippet}</span>
      </button>
    {/each}
  {:else}
    {#each groups as group (group.name)}
      <section class="search-group">
        <h3 class="muted small">{group.name}</h3>
        {#each group.hits as hit (hit.eventId)}
          <button type="button" class="card link search-hit" data-testid="search-hit-{hit.eventId}" onclick={() => hive.openSearchHit(hit)}>
            <span class="muted small">{hit.label} · {relative(hit.createdAt, hive.now)}</span>
            <span class="search-snippet">{hit.snippet}</span>
          </button>
        {/each}
      </section>
    {/each}
  {/if}
  {/if}
</Modal>
