<script lang="ts">
  import { cardStatus } from '../lib/carousel'
  import { relative } from '../lib/dates'
  import { hive } from '../lib/store.svelte'
  import type { TriageThread } from '../lib/types'
  import WorkingBars from './WorkingBars.svelte'

  /** `closed`: settled or snoozed while home is in front, where it keeps its place. */
  let { thread, closed = false }: { thread: TriageThread; closed?: boolean } = $props()

  const title = $derived(thread.title ?? thread.rootSnippet)
  const status = $derived(closed ? { icon: 'done', label: 'Closed' } : cardStatus(thread, hive.now))
  const tone = $derived(closed ? 'quiet' : hive.threadTone(thread))
  const working = $derived(hive.working({ rootId: thread.rootId }))
  const when = $derived(relative(thread.lastAt, hive.now))
</script>

<button
  class="thread-card"
  class:working
  class:closed
  data-testid="thread-{thread.rootId}"
  data-root={thread.rootId}
  data-working={working ? 'true' : undefined}
  aria-label="{title}, {status.label}, {thread.lastLabel}, {when}{working ? ', agent working' : ''}"
  onclick={() => hive.go({ name: 'thread', rootId: thread.rootId })}
>
  <span class="top">
    <span class="status tone-{tone}">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        {#if status.icon === 'review'}
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
        {:else if status.icon === 'bell'}
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7" /><path d="M10.5 20a1.8 1.8 0 0 0 3 0" />
        {:else}
          <circle cx="12" cy="12" r="10" />
          {#if status.icon === 'question'}<path d="M9.3 9.2a2.8 2.8 0 0 1 5.4.9c0 1.9-2.7 2.3-2.7 3.9M12 17.2v.01" />
          {:else if status.icon === 'done'}<path d="m7.8 12.4 2.9 2.9 5.6-6.2" />
          {:else}<path d="M12 6.5V12l3.5 2" />{/if}
        {/if}
      </svg>
      {status.label}
    </span>
    <span class="meta"><span class="who">{thread.lastLabel}</span>{#if working}<WorkingBars />{/if}<span>·</span><span>{when}</span></span>
  </span>
  <b class="name">{title}</b>
  <!-- Always there, so the first reply does not push the cards below down. -->
  <span class="snippet">{thread.lastSnippet !== title ? thread.lastSnippet : ''}</span>
</button>

<style>
  .thread-card { display: grid; gap: 4px; align-content: start; width: 100%; min-width: 0; padding: 12px 14px; text-align: left;
    background: var(--card); border: 1px solid var(--border); border-radius: 12px; }
  .thread-card.closed { opacity: 0.55; }
  .thread-card:hover { border-color: var(--muted); }
  /* Work in progress must stand out, so the whole border glows. */
  .thread-card.working { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent), 0 0 8px var(--accent), inset 0 0 10px color-mix(in srgb, var(--accent) 35%, transparent); }
  .thread-card:focus-visible { outline: 3px solid var(--focus); outline-offset: 1px; }
  .top { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 13px; min-width: 0; }
  .status { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; flex: none; }
  .meta { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); min-width: 0; white-space: nowrap; }
  .who { overflow: hidden; text-overflow: ellipsis; }
  .name { font-size: 15px; line-height: 1.3; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .snippet { font-size: 13px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .snippet::before { content: '\200b'; }
</style>
