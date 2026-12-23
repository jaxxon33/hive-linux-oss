<script lang="ts">
  import { splitOpen } from '../lib/carousel'
  import { agentHolds, holderLine } from '../lib/desktop'
  import { hive } from '../lib/store.svelte'
  import { QUIET_IDLE_DAYS } from '../lib/quiet'
  import { channelTitle } from '../lib/triage'
  import { toneLabel } from '../lib/tone'
  import type { TriageChannel } from '../lib/types'
  import WorkingBars from './WorkingBars.svelte'

  /** Every project in one list. `quietOnly` is the page behind Quiet. */
  let { quietOnly = false }: { quietOnly?: boolean } = $props()

  const home = $derived(hive.homeProjects())
  const idle = $derived(splitOpen(home.closed, (c) => !home.quiet.includes(c)).open)
  const groups = $derived(
    (quietOnly
      ? [{ title: '', projects: home.quiet }]
      : [
          { title: 'Open', projects: home.open },
          { title: 'Nothing open', projects: idle },
          { title: 'Quiet', projects: home.quiet },
        ]
    ).filter((g) => g.projects.length),
  )

  const showing = $derived(hive.displays?.displays.find((d) => d.showing))
  const tvLine = $derived(
    showing ? `${showing.name}: ${showing.showing?.title}` : hive.displays ? (hive.displays.displays.map((d) => d.name).join(', ') || 'Add one') : 'Not allowed on this device yet',
  )

  /** A project on home opens there; any other opens its own page. */
  function open(c: TriageChannel) {
    if (home.open.includes(c)) {
      hive.homeView.lead = c.channelId
      hive.goHome()
    } else hive.go({ name: 'channel', channelId: c.channelId })
  }
</script>

<div class="screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">{quietOnly ? 'Quiet projects' : 'All projects'}</h1>
  </div>
  {#if quietOnly}<div class="muted small">No activity for {QUIET_IDLE_DAYS} days and nothing waiting on you.</div>{/if}
  <div class="scroll list">
    {#if !quietOnly && hive.desktop}
      <button class="project-row" data-testid="desktop-row" onclick={() => hive.go({ name: 'desktop' })}>
        <span class="dot tone-{agentHolds(hive.desktop) ? 'fresh' : 'quiet'}"></span><b>Desktop</b><span class="spacer"></span><span class="muted">{holderLine(hive.desktop)}</span>
      </button>
    {/if}
    {#if !quietOnly && hive.displayAccess !== 'none'}
      <button class="project-row" data-testid="displays-row" onclick={() => hive.go({ name: 'displays' })}>
        <span class="dot tone-{showing ? 'fresh' : 'quiet'}"></span><b>TVs</b><span class="spacer"></span><span class="muted">{tvLine}</span>
      </button>
    {/if}
    {#each groups as group (group.title)}
      {#if group.title}<h2 class="section">{group.title}</h2>{/if}
      <div class="rows">
        {#each group.projects as c (c.channelId)}
          {@const stats = hive.stats(c.channelId)}
          {@const open_ = hive.threadsIn(c.channelId).length}
          {@const tone = hive.projectTone(c)}
          {@const working = hive.working({ channelId: c.channelId })}
          <button class="project-row" data-testid="row-{c.channelId}" onclick={() => open(c)}
            aria-label="{channelTitle(c)}, {toneLabel(tone)}{stats.fresh ? `, ${stats.fresh} need you` : ''}{open_ ? `, ${open_} open` : ''}{working ? ', agent working' : ''}">
            <span class="dot tone-{tone}"></span><b>{channelTitle(c)}</b>{#if working}<WorkingBars />{/if}<span class="spacer"></span>
            {#if stats.fresh}<span class="need">{stats.fresh} need you</span>{/if}
            {#if open_}<span class="muted">{open_} open</span>{/if}
          </button>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .list { display: grid; gap: 10px; align-content: start; }
  .section { font-size: 15px; color: var(--muted); margin-top: 8px; }
  .rows { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); }
  .project-row { display: flex; align-items: center; gap: 8px; padding: 12px 14px; min-width: 0; text-align: left; background: var(--elevated); border: 1px solid var(--border); border-radius: 12px; }
  .project-row:hover { border-color: var(--accent); }
  .project-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .project-row b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-row > span:not(.spacer) { flex: none; }
  .dot { background: currentColor; }
  .need { color: var(--red-ink); font-weight: 600; }
</style>
