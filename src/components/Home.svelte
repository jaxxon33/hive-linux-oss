<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { channelTitle } from '../lib/triage'
  import { channelTone, threadTone, toneFill, toneLabel, toneInk } from '../lib/tone'
  import type { HiveFilter } from '../lib/triage'
  import { parse, relative } from '../lib/dates'
  import Hex, { type HexItem } from './Hex.svelte'
  import Telemetry from './Telemetry.svelte'
  import { QUIET_IDLE_DAYS, splitQuiet } from '../lib/quiet'
  import type { TriageChannel } from '../lib/types'
  import { agentHolds, holderLine } from '../lib/desktop'
  import { PALETTE } from '../lib/tone'

  /** The page behind the Quiet hex: only the idle projects, no header. */
  let { quietOnly = false }: { quietOnly?: boolean } = $props()

  let fit = $state(false)
  try {
    fit = localStorage.getItem('hive.fit') === '1'
  } catch {
    /* storage may be unavailable */
  }
  function toggleFit() {
    fit = !fit
    try {
      localStorage.setItem('hive.fit', fit ? '1' : '0')
    } catch {
      /* ignore */
    }
  }

  // Empty counts other than "need you" are hidden (Paul, 2026-10-09).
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

  function toneOf(c: TriageChannel) {
    const stats = hive.stats(c.channelId)
    return channelTone(c.status, stats.fresh, (hive.payload?.threads ?? []).filter(t => t.channelId === c.channelId).map(t => threadTone(t.status, hive.isFresh(t), t.reportKind, (parse(t.followUp) ?? Infinity) <= hive.now)))
  }

  const split = $derived(
    splitQuiet(hive.channels, (c) => toneOf(c) === 'quiet' && !hive.working({ channelId: c.channelId }), hive.now),
  )

  const quietCell = $derived<HexItem[]>(
    quietOnly || split.quiet.length === 0
      ? []
      : [{
          key: 'quiet-projects',
          title: 'Quiet',
          big: String(split.quiet.length),
          sub: 'projects',
          fill: toneFill('quiet'),
          ink: toneInk('quiet'),
          label: `${split.quiet.length} quiet projects`,
          onclick: () => hive.go({ name: 'quiet' }),
        }],
  )

  const desktopCell = $derived<HexItem[]>(
    !quietOnly && hive.desktop
      ? [{
          key: 'desktop',
          title: 'Desktop',
          sub: holderLine(hive.desktop),
          fill: agentHolds(hive.desktop) ? PALETTE.red : hive.desktop.state === 'draining' ? PALETTE.yellow : PALETTE.border,
          ink: agentHolds(hive.desktop) || hive.desktop.state === 'draining' ? PALETTE.darkText : PALETTE.muted,
          label: `Desktop, ${holderLine(hive.desktop)}`,
          onclick: () => hive.go({ name: 'desktop' }),
        }]
      : [],
  )

  const items = $derived<HexItem[]>([
    ...desktopCell,
    ...(quietOnly ? split.quiet : split.active).map((c) => {
      const stats = hive.stats(c.channelId)
      const tone = toneOf(c)
      return {
        key: c.channelId,
        working: hive.working({ channelId: c.channelId }),
        title: channelTitle(c),
        big: stats.fresh > 0 ? String(stats.fresh) : undefined,
        sub: stats.backlog > 0 ? `+${stats.backlog} old` : undefined,
        fill: toneFill(tone),
        ink: toneInk(tone),
        label: `${channelTitle(c)}: ${toneLabel(tone)}${stats.fresh ? `, ${stats.fresh} need you` : ''}`,
        onclick: () => hive.go({ name: 'channel', channelId: c.channelId }),
      }
    }),
    ...quietCell,
  ])

  function next() {
    const n = hive.next(null)
    if (n) hive.openThread(n)
  }
</script>

<div class="screen">
  {#if quietOnly}
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">Quiet projects</h1>
  </div>
  <div class="muted small">No activity for {QUIET_IDLE_DAYS} days and nothing waiting on you.</div>
  {:else}
  <div class="row">
    <h1 class="title">Hive 2</h1>
    <button class="btn" data-testid="jobs-open" onclick={() => hive.go({ name: 'jobs' })}>Jobs</button>
    <button class="btn" onclick={() => (hive.modal = { kind: 'newThread' })}>New Thread</button>
    <span class="spacer"></span>
    <button class="btn" onclick={toggleFit} aria-pressed={fit} title="Fit the whole hive to the window">{fit ? 'Fit: on' : 'Fit: off'}</button>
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

  <Telemetry />
  {/if}

  {#if hive.inboxSavedAt !== null}<div class="muted small" data-testid="saved-inbox">Saved inbox from {relative(new Date(hive.inboxSavedAt).toISOString(), hive.now)}. Settle and snooze return when the server answers.</div>{/if}
  {#if hive.error}<div class="error" role="alert">{hive.error}</div>{/if}
  {#if !hive.payload && !hive.error}<div class="muted">Loading the hive…</div>{/if}
  {#if hive.payload && items.length === 0}<div class="muted empty">No projects yet. Create one with New Thread → New Project.</div>{/if}

  <Hex {items} {fit} />
</div>
