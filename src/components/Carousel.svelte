<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { columnsThatFit, firstShowing, leadAfter, nextWithThreads, pageTarget, rangeLabel } from '../lib/carousel'
  import { agentHolds, holderLine } from '../lib/desktop'
  import { hive } from '../lib/store.svelte'
  import { channelTitle } from '../lib/triage'
  import type { TriageChannel } from '../lib/types'
  import ThreadCard from './ThreadCard.svelte'
  import WorkingBars from './WorkingBars.svelte'

  let { channels, quiet }: { channels: TriageChannel[]; quiet: number } = $props()

  const GAP = 12
  const MIN_COLUMN = 300
  let width = $state(0)
  let first = $state(0)
  let track: HTMLDivElement | undefined = $state()
  let tabs: HTMLDivElement | undefined = $state()

  const columns = $derived(columnsThatFit(width, MIN_COLUMN, GAP, channels.length))
  /** One column: a phone, so swipe between projects and show them as tabs. */
  const single = $derived(width > 0 && width < 2 * MIN_COLUMN + GAP)
  const ids = $derived(channels.map((c) => c.channelId))
  const view = hive.homeView
  const step = () => (width + GAP) / columns
  const start = () => Math.max(0, Math.min(ids.length - columns, ids.indexOf(view.lead ?? '')))

  function scrollToIndex(index: number, smooth: boolean) {
    if (!track) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    track.scrollTo({ left: index * step(), behavior: smooth && !still ? 'smooth' : 'instant' })
  }
  /** Moving there under our own steam: the projects passed on the way are not the one in front. */
  let gliding: ReturnType<typeof setTimeout> | undefined
  function settle() {
    clearTimeout(gliding)
    gliding = undefined
    onscroll()
  }
  function show(index: number) {
    clearTimeout(gliding)
    view.lead = ids[index] ?? null
    first = index
    scrollToIndex(index, true)
    gliding = setTimeout(settle, 700)
  }
  function onscroll() {
    if (!track || !width || gliding) return
    const index = Math.max(0, Math.min(ids.length - 1, Math.round(track.scrollLeft / step())))
    if (index !== first) {
      first = index
      view.lead = ids[index] ?? null
    }
    dropHidden()
  }
  const page = (direction: -1 | 1) => show(pageTarget(first, columns, ids.length, direction))

  // New activity reorders projects and a resize changes their width: keep the same one in front.
  // Compare the order itself: live updates rebuild the list every few seconds without changing it.
  const order = $derived(ids.join('\n'))
  let before: string[] = []
  /** The card the keys are on. Moving it on the page can drop its focus, so note it before updates. */
  type Held = { root: string; channelId: string }
  let held: Held | null = null
  const cardOrder = $derived(channels.map((c) => `${c.channelId}:${hive.threadsIn(c.channelId).map((t) => t.rootId).join()}`).join('\n'))
  $effect.pre(() => {
    void cardOrder
    void columns
    held = holding()
    void tick().then(() => (held = null))
  })
  $effect(() => {
    const now = order ? order.split('\n') : []
    void columns
    if (!width) return
    view.lead = leadAfter(before.length ? before : now, now, view.lead, !single)
    before = now
    const keep = held ?? holding()
    void tick().then(() => {
      clearTimeout(gliding)
      gliding = undefined
      first = firstShowing(keep ? ids.indexOf(keep.channelId) : -1, start(), columns)
      view.lead = ids[first] ?? null
      scrollToIndex(first, false)
    })
  })
  // New threads push the others down, and a moved card loses its focus: keep the selection on screen.
  $effect(() => {
    void cardOrder
    void columns
    const keep = held ?? holding()
    if (!keep) return
    void tick().then(() => {
      const card = [...(track?.querySelectorAll<HTMLElement>('[data-root]') ?? [])].find((c) => c.dataset.root === keep.root)
      if (!card || (document.activeElement !== card && document.activeElement !== document.body)) return
      card.focus({ preventScroll: true })
      reveal(card)
    })
  })

  $effect(() => {
    void first
    if (single) tabs?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  })

  /** Each project keeps its own place, also after opening a thread and coming back. */
  function remember(node: HTMLElement, channelId: string) {
    node.scrollTop = view.scroll[channelId] ?? 0
    const save = () => {
      view.scroll[channelId] = node.scrollTop
      dropHidden()
    }
    node.addEventListener('scroll', save, { passive: true })
    return { destroy: () => node.removeEventListener('scroll', save) }
  }

  function selected() {
    const card = document.activeElement as HTMLElement | null
    return card?.dataset.root && track?.contains(card) ? card : null
  }
  function projectOf(card: HTMLElement) {
    return card.closest<HTMLElement>('.project')!.dataset.testid!.slice('project-'.length)
  }
  function holding(): Held | null {
    const card = selected()
    return card && { root: card.dataset.root!, channelId: projectOf(card) }
  }
  /** A card scrolled out of sight is no longer selected, so Enter cannot open what is not on screen. */
  function dropHidden() {
    const card = selected()
    if (!card || gliding) return
    const index = ids.indexOf(projectOf(card))
    const at = card.getBoundingClientRect()
    const column = card.closest('.threads')!.getBoundingClientRect()
    if (index < first || index >= first + columns || at.bottom <= column.top || at.top >= column.bottom) card.blur()
  }
  function reveal(card: HTMLElement) {
    const column = card.closest<HTMLElement>('.threads')!
    const top = card.offsetTop - column.offsetTop
    const bottom = top + card.offsetHeight
    if (top < column.scrollTop) column.scrollTop = top - 4
    else if (bottom > column.scrollTop + column.clientHeight) column.scrollTop = bottom - column.clientHeight + 4
  }

  // ←/→ browse projects and ↑/↓ their threads; Enter opens, like any focused button.
  const cards = (index: number) => [...(track?.children[index]?.querySelectorAll<HTMLElement>('[data-root]') ?? [])]
  function focusCard(index: number, row: number) {
    const list = cards(index)
    const card = list[Math.min(row, list.length - 1)]
    if (!card) return
    const target = firstShowing(index, first, columns)
    if (target !== first) show(target)
    card.focus({ preventScroll: true })
    reveal(card)
  }
  const threadCounts = () => ids.map((_, index) => cards(index).length)
  function onkeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || hive.modal) return
    const key = e.key
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return
    const focused = document.activeElement as HTMLElement | null
    if (focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)) return
    const column = focused?.closest('.project')
    const index = column ? [...(track?.children ?? [])].indexOf(column) : -1
    const row = index < 0 ? -1 : cards(index).indexOf(focused!)
    e.preventDefault()
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const direction = key === 'ArrowLeft' ? -1 : 1
      const next = row < 0 ? null : nextWithThreads(threadCounts(), index, direction)
      if (next !== null) focusCard(next, row)
      // Only working projects without threads lie that way: show them, with nothing selected.
      else if (pageTarget(first, columns, ids.length, direction) !== first) {
        if (row >= 0) focused!.blur()
        page(direction)
      }
    } else if (key === 'ArrowDown') {
      const from = index < 0 ? nextWithThreads(threadCounts(), first - 1, 1) : index
      if (from !== null) focusCard(from, row + 1)
    } else if (row > 0) focusCard(index, row - 1)
    else if (row === 0) column?.querySelector<HTMLElement>('.head')?.focus()
  }

  onMount(() => () => clearTimeout(gliding))
  const openProject = (channelId: string) => hive.go({ name: 'channel', channelId })
  const described = (c: TriageChannel) => {
    const { fresh, backlog } = hive.stats(c.channelId)
    return [channelTitle(c), fresh ? `${fresh} need you` : '', backlog ? `${backlog} old` : '', hive.working({ channelId: c.channelId }) ? 'agent working' : ''].filter(Boolean).join(', ')
  }
</script>

<svelte:window {onkeydown} />

{#snippet grid()}<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /></svg>{/snippet}
{#snippet counts(c: TriageChannel)}
  {@const stats = hive.stats(c.channelId)}
  {#if stats.fresh}<span class="badge">{stats.fresh}</span>{/if}
  {#if stats.backlog}<span class="old">+{stats.backlog} old</span>{/if}
  {#if hive.working({ channelId: c.channelId })}<WorkingBars />{/if}
{/snippet}

<section class="carousel" aria-label="Projects" bind:clientWidth={width}>
  <div class="strip">
    <button class="btn all" aria-label="All projects" data-testid="all-projects" onclick={() => hive.go({ name: 'projects' })}>{@render grid()}{#if !single}All projects{/if}</button>
    {#if hive.desktop}
      <button class="btn desk" class:held={agentHolds(hive.desktop)} class:draining={hive.desktop.state === 'draining'}
        aria-label="Desktop, {holderLine(hive.desktop)}" data-testid="desktop-open" onclick={() => hive.go({ name: 'desktop' })}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h18v12H3zM9 20h6M12 16v4" /></svg>
        {#if !single}Desktop · {holderLine(hive.desktop)}{/if}
      </button>
    {/if}
    {#if single}
      <div class="tabs" role="tablist" aria-label="Projects" bind:this={tabs}>
        {#each channels as c, i (c.channelId)}
          <button class="tab" role="tab" aria-selected={i === first} aria-label={described(c)} data-testid="tab-{c.channelId}" onclick={() => show(i)}>
            <span>{c.channelType === 'dm' ? channelTitle(c) : c.channelName}</span>{@render counts(c)}
          </button>
        {/each}
        {#if quiet}<button class="tab" data-testid="quiet-projects" aria-label="{quiet} quiet projects" onclick={() => hive.go({ name: 'quiet' })}><span>Quiet</span><span class="old">{quiet}</span></button>{/if}
      </div>
    {:else}
      {#if quiet}<button class="btn" data-testid="quiet-projects" aria-label="{quiet} quiet projects" onclick={() => hive.go({ name: 'quiet' })}>Quiet <span class="old">{quiet}</span></button>{/if}
      <span class="spacer"></span>
      {#if channels.length > columns}
        <span class="muted" data-testid="project-range" aria-live="polite">{rangeLabel(first, columns, channels.length)}</span>
        <button class="btn icon" aria-label="Previous projects" disabled={first === 0} onclick={() => page(-1)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg></button>
        <button class="btn icon" aria-label="Next projects" disabled={first + columns >= channels.length} onclick={() => page(1)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg></button>
      {/if}
    {/if}
  </div>

  {#if hive.payload && channels.length === 0}
    <div class="muted empty">{hive.channels.length ? 'Nothing open. Every thread is settled or snoozed.' : 'No projects yet. Create one with New Thread → New Project.'}</div>
  {/if}
  <!-- Wait for the width: cards wrap differently in another size, which would move each project's place. -->
  {#if width}
  <div class="lane" role="group" aria-label="Open projects" class:single bind:this={track} {onscroll} onscrollend={settle} onpointerdown={settle} onwheel={settle} style="--columns:{columns};--gap:{GAP}px">
    {#each channels as c (c.channelId)}
      {@const threads = hive.threadsIn(c.channelId)}
      <section class="project" aria-label={channelTitle(c)} data-testid="project-{c.channelId}" data-working={hive.working({ channelId: c.channelId }) ? 'true' : undefined}>
        <button class="head" aria-label="{described(c)}. Project tools" onclick={() => openProject(c.channelId)}>
          {#if single}
            <span class="tools">{threads.length} open {threads.length === 1 ? 'thread' : 'threads'} · Project tools</span>
          {:else}
            <b>{channelTitle(c)}</b>{@render counts(c)}<span class="spacer"></span>
          {/if}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
        <div class="threads" use:remember={c.channelId}>
          {#each threads as t (t.rootId)}<ThreadCard thread={t} />{/each}
          {#if threads.length === 0}<div class="muted small">An agent is working. Nothing open yet.</div>{/if}
        </div>
      </section>
    {/each}
  </div>
  {/if}
</section>

<style>
  /* A short window or a phone on its side scrolls the page rather than squeezing the threads away. */
  .carousel { flex: 1 0 300px; min-height: 300px; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .strip { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .all, .desk { display: inline-flex; align-items: center; gap: 8px; flex: none; }
  .all :global(svg) { color: var(--accent); }
  .desk.held { background: var(--red); color: var(--dark); }
  .desk.draining { background: var(--yellow); color: var(--dark); }
  .tabs { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; min-width: 0; }
  .tab { display: inline-flex; align-items: center; gap: 6px; flex: none; background: none; border: 1px solid transparent; border-radius: 10px; padding: 8px 12px; color: var(--muted); font-weight: 600; white-space: nowrap; }
  .tab[aria-selected='true'] { background: var(--card); border-color: var(--accent); color: var(--text); }
  .tab:focus-visible, .head:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .badge { background: var(--red); color: var(--dark); border-radius: 7px; padding: 0 7px; font-size: 13px; font-weight: 700; line-height: 22px; flex: none; }
  .old { color: var(--muted); font-size: 13px; font-weight: 400; white-space: nowrap; }
  .lane { flex: 1; min-height: 0; display: grid; grid-auto-flow: column; gap: var(--gap); overflow-x: auto; overflow-y: hidden;
    grid-auto-columns: calc((100% - (var(--columns) - 1) * var(--gap)) / var(--columns)); grid-template-rows: minmax(0, 1fr);
    scroll-snap-type: x mandatory; overscroll-behavior-x: contain; scrollbar-width: none; }
  .lane::-webkit-scrollbar, .tabs::-webkit-scrollbar { display: none; }
  .project { scroll-snap-align: start; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--elevated); border: 1px solid var(--border); border-radius: 16px; overflow: hidden; }
  .head { display: flex; align-items: center; gap: 8px; padding: 12px 14px 8px; background: none; border: 0; text-align: left; min-width: 0; }
  .head b { font-size: 17px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head:hover b, .head:hover .tools { text-decoration: underline; }
  .head > svg { color: var(--muted); flex: none; }
  .threads { flex: 1; min-height: 0; overflow-y: auto; display: grid; gap: 8px; align-content: start; padding: 4px 10px 12px; scrollbar-width: thin; scrollbar-color: var(--border) transparent; overscroll-behavior-y: contain; }
  .single .project { background: none; border: 0; border-radius: 0; }
  .single .head { padding: 2px 4px 6px; color: var(--accent); font-weight: 600; }
  .single .head > svg { color: inherit; }
  .single .threads { padding: 4px 4px 16px; gap: 10px; }
</style>
