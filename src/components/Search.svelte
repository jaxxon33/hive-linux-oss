<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { relative } from '../lib/dates'
  import { createSearchController, groupSearchHits, newestPerThread } from '../lib/search'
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
  let field: HTMLInputElement | undefined = $state()

  const controller = createSearchController({
    search: async (text) => (await api.search(text, rootId)).items,
    formatError: errorMessage,
    onHits: (items) => (hits = items),
    onSearching: (value) => (searching = value),
    onError: (value) => (error = value),
  })

  // Ready to type as soon as Search opens (2026-10-17).
  onMount(() => {
    field?.focus()
    return () => controller.cancel()
  })

  const trimmed = $derived(query.trim())
  // Home: one newest matching message per thread, newest thread first (Apple parity).
  // A thread search keeps every in-thread hit.
  const inThread = $derived(rootId !== null)
  const groups = $derived(groupSearchHits(hits, inThread))
  const flat = $derived(inThread ? [] : newestPerThread(hits))

  function schedule() {
    controller.schedule(query)
  }

  function submit(e: SubmitEvent) {
    e.preventDefault()
    controller.submit(query)
  }
</script>

<Modal title={rootId ? 'Search this thread' : 'Search'} onclose={() => (hive.modal = null)}>
  <form class="search-form" onsubmit={submit}>
    <input
      type="search"
      placeholder="Search messages"
      autocapitalize="none"
      enterkeyhint="search"
      bind:value={query}
      bind:this={field}
      oninput={schedule}
      data-testid="hive-search-field"
      aria-label={rootId ? 'Search this thread' : 'Search messages'}
    />
  </form>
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

<style>
  .search-form {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }
  .search-form input {
    width: 100%;
  }
  .search-snippet {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
</style>
