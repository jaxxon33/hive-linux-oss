<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { relative } from '../lib/dates'
  import { groupSearchHits } from '../lib/search'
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

  // Ready to type as soon as Search opens (Paul, 2026-10-17).
  onMount(() => field?.focus())

  const trimmed = $derived(query.trim())
  const groups = $derived(groupSearchHits(hits, rootId !== null))

  function schedule() {
    clearTimeout(timer)
    const current = query
    timer = setTimeout(() => void run(current), 250)
  }

  async function run(current: string) {
    const text = current.trim()
    if (text.length < 2) {
      hits = []
      searching = false
      error = null
      return
    }
    searching = true
    error = null
    try {
      const found = await api.search(text, rootId)
      if (query !== current) return
      hits = found.items
      searching = false
    } catch (e) {
      if (query !== current) return
      error = errorMessage(e)
      searching = false
    }
  }
</script>

<Modal title={rootId ? 'Search this thread' : 'Search'} onclose={() => (hive.modal = null)}>
  <input
    type="text"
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
    <div class="muted">Searching…</div>
  {:else if trimmed.length < 2}
    <div class="muted">Type at least two letters.</div>
  {:else if hits.length === 0}
    <div class="muted">No matches.</div>
  {/if}
  {#each groups as group (group.name)}
    <section class="search-group">
      <h3 class="muted small">{group.name}</h3>
      {#each group.hits as hit (hit.eventId)}
        <button class="card link" data-testid="search-hit-{hit.eventId}" onclick={() => hive.openSearchHit(hit)}>
          <span class="muted small">{hit.label} · {relative(hit.createdAt, hive.now)}</span>
          <span>{hit.snippet}</span>
        </button>
      {/each}
    </section>
  {/each}
</Modal>
