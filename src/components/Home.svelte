<script lang="ts">
  import { relative } from '../lib/dates'
  import { hive } from '../lib/store.svelte'
  import { android } from '../lib/platform'
  import type { HiveFilter } from '../lib/triage'
  import { voice } from '../lib/voice/audio'
  import Carousel from './Carousel.svelte'
  import MicIcon from './MicIcon.svelte'
  import Telemetry from './Telemetry.svelte'

  // Empty counts other than "need you" are hidden (2026-10-09).
  const counts = $derived(
    hive.payload
      ? ([
          [hive.payload.needsYou, 'needsYou', 'Need you', true],
          [hive.payload.counts.decisions, 'decisions', 'Decisions', true],
          [hive.payload.counts.done, 'done', 'Done', false],
          [hive.payload.counts.waiting, 'waiting', 'Waiting', false],
          [hive.payload.counts.suggestedSettles ?? 0, 'suggestions', 'Suggested settlement', false],
        ] as [number, HiveFilter, string, boolean][]).filter(([value, filter]) => filter === 'needsYou' || value > 0)
      : [],
  )

  const projects = $derived(hive.homeProjects())

  function next() {
    hive.openDeck()
  }
</script>

<div class="screen home">
  <div class="home-top">
  <div class="row">
    <h1 class="title">Hive 2</h1>
    <button class="btn" data-testid="jobs-open" onclick={() => hive.go({ name: 'jobs' })}>
      <span class="wide-only">Jobs</span>
      <svg class="narrow-only" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
    </button>
    <!-- A saved inbox may list projects that have changed, and nothing can be sent until the server answers. -->
    <button class="btn" onclick={() => (hive.modal = { kind: 'newThread' })} disabled={android && hive.inboxSavedAt !== null}>
      <span class="wide-only">New Thread</span>
      <svg class="narrow-only" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
    </button>
    <span class="spacer"></span>
    {#if voice()}
      <button class="btn icon" aria-label="Talk" data-testid="talk-open" onclick={() => (hive.modal = { kind: 'talk' })}><MicIcon /></button>
    {/if}
    <button class="btn" onclick={next} disabled={!hive.next(null)}>Next</button>
    <button class="btn icon" aria-label="Search" data-testid="hive-search" onclick={() => (hive.modal = { kind: 'search', rootId: null })}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
    </button>
    <button class="btn icon" aria-label="Settings" onclick={() => hive.go({ name: 'settings' })}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
    </button>
  </div>

  {#if counts.length}
    <div class="counts">
      {#each counts as [value, filter, title, hot]}
        <button class="count" data-testid="count-{filter}" onclick={() => hive.go({ name: 'filtered', filter })} aria-label="{value} {title}">
          <b class:hot={hot && value > 0}>{value}</b><span class="muted">{title}</span>
        </button>
      {/each}
    </div>
  {/if}
  </div>

  <Telemetry />

  {#if hive.inboxSavedAt !== null}<div class="muted small" data-testid="saved-inbox">Saved inbox from {relative(new Date(hive.inboxSavedAt).toISOString(), hive.now)}. Settle and snooze return when the server answers.</div>{/if}
  {#if hive.error}<div class="error" role="alert">{hive.error}</div>{/if}
  {#if !hive.payload && !hive.error}<div class="muted">Loading the hive…</div>{/if}

  <Carousel channels={projects.open} quiet={projects.quiet.length} />
</div>
