<script lang="ts">
  import { relative } from '../lib/dates'
  import { hive } from '../lib/store.svelte'
  import { FILTER_TITLES, channelTitle, filterIncludes, type HiveFilter } from '../lib/triage'

  let { filter }: { filter: HiveFilter } = $props()
  const threads = $derived((hive.payload?.threads ?? []).filter((t) => filterIncludes(filter, t)))
  const title = $derived(FILTER_TITLES[filter])
</script>

<div class="screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">{title.charAt(0).toUpperCase() + title.slice(1)} · {threads.length}</h1>
  </div>
  <div class="scroll" style="display:grid;gap:12px;align-content:start">
    {#if threads.length === 0}<div class="muted">No matching threads.</div>{/if}
    {#each threads as t (t.rootId)}
      <button class="card link" onclick={() => hive.go({ name: 'thread', rootId: t.rootId })}>
        <b style="color:var(--cyan)">{channelTitle(t)}</b>
        <span>{t.title ?? t.rootSnippet}</span>
        <span class="small muted">{relative(t.lastAt, hive.now)}</span>
      </button>
    {/each}
  </div>
</div>
