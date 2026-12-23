<script lang="ts">
  import { trace } from '../lib/thread-trace'
  import { onMount, tick, untrack } from 'svelte'
  import { columnsThatFit, firstShowing, HeldOrder, leadAfter, MOVED_MS, nextWithThreads, pageTarget, rangeLabel } from '../lib/carousel'
  import { agentHolds, holderLine } from '../lib/desktop'
  import { hive } from '../lib/store.svelte'
  import { channelTitle } from '../lib/triage'
  import type { TriageChannel, TriageThread } from '../lib/types'
  import ThreadCard from './ThreadCard.svelte'
  import TvIcon from './TvIcon.svelte'
  import WorkingBars from './WorkingBars.svelte'

  let { channels: live, quiet }: { channels: TriageChannel[]; quiet: number } = $props()

  // Nothing moves while home is in front. Opening a thread removes this component, so coming back sorts again.
  const order = new HeldOrder()
  let front = $state(!document.hidden)
  const inUse = $derived(front && !hive.modal && !!hive.payload && hive.inboxSavedAt === null)
  let steady = $state(untrack(() => inUse))
  $effect(() => {
    if (!inUse) {
      steady = false
      return
    }
    // Back from another window or a sheet: let the reload put the newest first before holding.
    const timer = setTimeout(() => (steady = true), 2000)
    return () => clearTimeout(timer)
  })
  const channels = $derived(order.place(live, (c) => c.channelId, 'projects', steady))
  const openRoots = $derived(new Set(channels.flatMap((c) => hive.threadsIn(c.channelId).map((t) => t.rootId))))
  const threads = $derived(new Map(channels.map((c): [string, TriageThread[]] =>
    [c.channelId, order.place(hive.threadsIn(c.channelId), (t) => t.rootId, `threads-${c.channelId}`, steady)])))

  const GAP = 12
  const MIN_COLUMN = 300
  let width = $state(0)
  let laneHeight = $state(0)
  let windowHeight = $state(0)
  let section: HTMLElement | undefined = $state()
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
  const sequence = $derived(ids.join('\n'))
  let before: string[] = []
  /** The card the keys are on, or the project heading when `root` is null. Moving it on the page can drop its focus, so note it before updates. */
  type Held = { root: string | null; channelId: string }
  let held: Held | null = null
  const cardOrder = $derived(channels.map((c) => `${c.channelId}:${threads.get(c.channelId)?.map((t) => t.rootId).join()}`).join('\n'))
  $effect.pre(() => {
    void cardOrder
    void columns
    held = holding()
    void tick().then(() => (held = null))
  })
  $effect(() => {
    const now = sequence ? sequence.split('\n') : []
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
  // New threads push the others down, a smaller window cuts them off, and a moved card loses its focus: keep the selection on screen.
  $effect(() => {
    void cardOrder
    void columns
    void width
    void laneHeight
    void windowHeight
    const keep = held ?? holding()
    if (!keep) return
    void tick().then(() => {
      const index = ids.indexOf(keep.channelId)
      const item = keep.root === null ? heading(index) : cards(index).find((c) => c.dataset.root === keep.root)
      if (!item || (document.activeElement !== item && document.activeElement !== document.body)) return
      item.focus({ preventScroll: true })
      reveal(item)
    })
  })

  // Sorting again, a longer title or a line above can still move the cards. Note when, from where they really are.
  let places = ''
  let movedAt = -Infinity
  // Compare the last two column/row layouts. This records order, not touch coordinates.
  let slots: string[][] = []
  let previousSlots = new Map<string, string>()
  let slotsChanged = -Infinity
  $effect(() => {
    void cardOrder
    void hive.payload
    void hive.error
    void hive.gx10
    void hive.usage
    void laneHeight
    void width
    void tick().then(() => {
      if (!section || !track) return
      const now = [section.offsetTop, ...[...track.querySelectorAll<HTMLElement>('[data-root]')].map((c) => `${projectOf(c)}:${c.dataset.root}:${c.offsetTop}`)].join()
      if (places && now !== places) movedAt = performance.now()
      const next = channels.map(c => (threads.get(c.channelId) ?? []).map(t => t.rootId))
      if (slots.length && JSON.stringify(next) !== JSON.stringify(slots)) {
        previousSlots.clear()
        slotsChanged = performance.now()
        next.forEach((column, x) => column.forEach((root, y) => {
          const previous = slots[x]?.[y]
          if (previous && previous !== root) previousSlots.set(root, previous)
        }))
      }
      slots = next
      places = now
    })
  })
  /** The keys stay with their card, so only a pointer can land on the wrong one. */
  function guardMoved(e: MouseEvent) {
    const item = e.target as Element
    if (!item.closest('.project')) return
    const elapsed = performance.now() - movedAt
    const ignored = e.detail !== 0 && elapsed <= MOVED_MS
    const root = item.closest<HTMLElement>('[data-root]')?.dataset.root
    if (ignored || root) {
      trace.record(ignored ? 'ignored' : e.detail === 0 ? 'keyboard' : 'card',
        root, null, elapsed <= 5000 ? Math.round(elapsed) : undefined,
        root && performance.now() - slotsChanged <= 5000 ? previousSlots.get(root) : undefined)
    }
    if (!ignored) return
    e.preventDefault()
    e.stopPropagation()
  }

  // Keep the tabs of the projects on screen in view, centred on the middle one.
  $effect(() => {
    void first
    void columns
    const on = tabs?.querySelectorAll<HTMLElement>('[aria-selected=true]') ?? []
    on[Math.floor((on.length - 1) / 2)]?.scrollIntoView({ block: 'nearest', inline: 'center' })
  })
  /** A tab brings its project on screen, moving no further than needed. */
  function showTab(index: number) {
    const target = Math.min(Math.max(0, ids.length - columns), firstShowing(index, first, columns))
    if (target !== first) show(target)
  }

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
    const item = document.activeElement as HTMLElement | null
    return item?.matches('[data-root], .head') && track?.contains(item) ? item : null
  }
  function projectOf(item: HTMLElement) {
    return item.closest<HTMLElement>('.project')!.dataset.testid!.slice('project-'.length)
  }
  function holding(): Held | null {
    const item = selected()
    return item && { root: item.dataset.root ?? null, channelId: projectOf(item) }
  }
  /** Home scrolls as a whole in a short window. */
  const home = () => section?.closest<HTMLElement>('.screen')
  function onScreen(item: HTMLElement) {
    const index = ids.indexOf(projectOf(item))
    if (index < first || index >= first + columns) return false
    const at = item.getBoundingClientRect()
    const around = [item.closest('.threads'), home()].flatMap((e) => (e ? [e.getBoundingClientRect()] : []))
    const top = Math.max(0, ...around.map((r) => r.top))
    const bottom = Math.min(innerHeight, ...around.map((r) => r.bottom))
    // A sliver at the edge is not enough to see what Enter would open.
    return Math.min(at.bottom, bottom) - Math.max(at.top, top) >= Math.min(16, at.height)
  }
  /** Scrolled out of sight, a card or heading is no longer selected. */
  function dropHidden() {
    const item = selected()
    if (item && !gliding && !onScreen(item)) item.blur()
  }
  /** Whatever moved it, Enter never opens what is not on screen. */
  function guardHidden(e: KeyboardEvent) {
    const item = e.key === 'Enter' || e.key === ' ' ? selected() : null
    if (!item || onScreen(item)) return
    e.preventDefault()
    e.stopPropagation()
    item.blur()
  }
  function reveal(item: HTMLElement) {
    const column = item.closest<HTMLElement>('.threads')
    if (column) scrollInto(column, item)
    const page = home()
    if (page) scrollInto(page, item)
  }
  function scrollInto(box: HTMLElement, item: HTMLElement) {
    const at = item.getBoundingClientRect()
    const view = box.getBoundingClientRect()
    if (at.top < view.top) box.scrollTop += at.top - view.top - 4
    else if (at.bottom > view.bottom) box.scrollTop += at.bottom - view.bottom + 4
  }

  // ←/→ browse projects and ↑/↓ their threads; Enter opens, like any focused button.
  const cards = (index: number) => [...(track?.children[index]?.querySelectorAll<HTMLElement>('[data-root]') ?? [])]
  const heading = (index: number) => track?.children[index]?.querySelector<HTMLElement>('.head')
  function focusCard(index: number, row: number) {
    const list = cards(index)
    focusItem(index, list[Math.min(row, list.length - 1)])
  }
  function focusItem(index: number, item: HTMLElement | null | undefined) {
    if (!item) return
    const target = firstShowing(index, first, columns)
    if (target !== first) show(target)
    item.focus({ preventScroll: true })
    reveal(item)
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
      // Every project has a heading, so from one the arrows go to the next one.
      else if (index >= 0 && row < 0) focusItem(index + direction, heading(index + direction))
      // Only working projects without threads lie that way: show them, with nothing selected.
      else if (pageTarget(first, columns, ids.length, direction) !== first) {
        if (row >= 0) focused!.blur()
        page(direction)
      }
    } else if (key === 'ArrowDown') {
      const from = index < 0 ? nextWithThreads(threadCounts(), first - 1, 1) : index
      if (from !== null) focusCard(from, row + 1)
    } else if (row > 0) focusCard(index, row - 1)
    else if (row === 0) focusItem(index, heading(index))
  }

  onMount(() => {
    const page = home()
    page?.addEventListener('scroll', dropHidden, { passive: true })
    return () => {
      clearTimeout(gliding)
      page?.removeEventListener('scroll', dropHidden)
    }
  })
  const openProject = (channelId: string) => hive.go({ name: 'channel', channelId })
  const described = (c: TriageChannel) => {
    const { fresh, backlog } = hive.stats(c.channelId)
    return [channelTitle(c), fresh ? `${fresh} need you` : '', backlog ? `${backlog} old` : '', hive.working({ channelId: c.channelId }) ? 'agent working' : ''].filter(Boolean).join(', ')
  }
</script>

<svelte:window {onkeydown} bind:innerHeight={windowHeight} onblur={() => (front = false)} onfocus={() => (front = !document.hidden)} />
<svelte:document onvisibilitychange={() => (front = !document.hidden)} />

{#snippet grid()}<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /></svg>{/snippet}
{#snippet counts(c: TriageChannel)}
  {@const stats = hive.stats(c.channelId)}
  {#if stats.fresh}<span class="badge">{stats.fresh}</span>{/if}
  {#if stats.backlog}<span class="old">+{stats.backlog} old</span>{/if}
  {#if hive.working({ channelId: c.channelId })}<WorkingBars />{/if}
{/snippet}

<section class="carousel" aria-label="Projects" bind:this={section} bind:clientWidth={width} onkeydowncapture={guardHidden} onclickcapture={guardMoved}>
  <div class="strip">
    <!-- The project names sit on this line as tabs, as on a phone (2026-12-18), so these two are icons. -->
    <button class="btn all" aria-label="All projects" title="All projects" data-testid="all-projects" onclick={() => hive.go({ name: 'projects' })}>{@render grid()}</button>
    {#if hive.desktop}
      <button class="btn desk" class:held={agentHolds(hive.desktop)} class:draining={hive.desktop.state === 'draining'}
        aria-label="Desktop, {holderLine(hive.desktop)}" title="Desktop · {holderLine(hive.desktop)}" data-testid="desktop-open" onclick={() => hive.go({ name: 'desktop' })}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h18v12H3zM9 20h6M12 16v4" /></svg>
      </button>
    {/if}
    <!-- Also before this device is allowed: that screen says how to allow it. -->
    {#if hive.displayAccess !== 'none'}
      <button class="btn tvs" class:held={hive.displays?.displays.some((d) => d.showing)} aria-label="TVs" title="TVs" data-testid="displays-open" onclick={() => hive.go({ name: 'displays' })}><TvIcon /></button>
    {/if}
    <div class="tabs" role="tablist" aria-label="Projects" bind:this={tabs}>
      {#each channels as c, i (c.channelId)}
        <button class="tab" role="tab" aria-selected={i >= first && i < first + columns} aria-label={described(c)} data-testid="tab-{c.channelId}" onclick={() => showTab(i)}>
          <span>{c.channelType === 'dm' ? channelTitle(c) : c.channelName}</span>{@render counts(c)}
        </button>
      {/each}
      {#if quiet}<button class="tab" data-testid="quiet-projects" aria-label="{quiet} quiet projects" onclick={() => hive.go({ name: 'quiet' })}><span>Quiet</span><span class="old">{quiet}</span></button>{/if}
    </div>
    {#if !single && channels.length > columns}
      <span class="spacer"></span>
      <span class="muted" data-testid="project-range" aria-live="polite">{rangeLabel(first, columns, channels.length)}</span>
      <button class="btn icon" aria-label="Previous projects" disabled={first === 0} onclick={() => page(-1)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg></button>
      <button class="btn icon" aria-label="Next projects" disabled={first + columns >= channels.length} onclick={() => page(1)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg></button>
    {/if}
  </div>

  {#if hive.payload && channels.length === 0}
    <div class="muted empty">{hive.channels.length ? 'Nothing open. Every thread is settled or snoozed.' : 'No projects yet. Create one with New Thread → New Project.'}</div>
  {/if}
  <!-- Wait for the width: cards wrap differently in another size, which would move each project's place. -->
  {#if width}
  <div class="lane" role="group" aria-label="Open projects" class:single bind:this={track} bind:clientHeight={laneHeight} {onscroll} onscrollend={settle} onpointerdown={settle} onwheel={settle} style="--columns:{columns};--gap:{GAP}px">
    {#each channels as c (c.channelId)}
      {@const shown = threads.get(c.channelId) ?? []}
      {@const open = shown.filter((t) => openRoots.has(t.rootId))}
      <section class="project" aria-label={channelTitle(c)} data-testid="project-{c.channelId}" data-working={hive.working({ channelId: c.channelId }) ? 'true' : undefined}>
        <button class="head" aria-label="{described(c)}. Project tools" onclick={() => openProject(c.channelId)}>
          <!-- The name and counts are on the project's tab. -->
          <span class="tools">{open.length} open {open.length === 1 ? 'thread' : 'threads'} · Project tools</span><span class="spacer"></span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
        <div class="threads" use:remember={c.channelId}>
          {#each shown as t (t.rootId)}<ThreadCard thread={t} closed={!openRoots.has(t.rootId)} />{/each}
          {#if shown.length === 0}<div class="muted small">{hive.working({ channelId: c.channelId }) ? 'An agent is working. Nothing open yet.' : 'Nothing open now.'}</div>{/if}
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
  .all, .desk, .tvs { display: inline-flex; align-items: center; gap: 8px; flex: none; }
  .all :global(svg) { color: var(--accent); }
  .desk.held { background: var(--red); color: var(--dark); }
  .desk.draining { background: var(--yellow); color: var(--dark); }
  .tvs.held { color: var(--accent); }
  .strip > .muted { flex: none; white-space: nowrap; }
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
  .head { display: flex; align-items: center; gap: 8px; padding: 10px 14px 6px; background: none; border: 0; text-align: left; min-width: 0; color: var(--accent); font-weight: 600; }
  .tools { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head:hover .tools { text-decoration: underline; }
  .head > svg { color: inherit; flex: none; }
  .threads { flex: 1; min-height: 0; overflow-y: auto; display: grid; gap: 8px; align-content: start; padding: 4px 10px 12px; scrollbar-width: thin; scrollbar-color: var(--border) transparent; overscroll-behavior-y: contain; }
  .single .project { background: none; border: 0; border-radius: 0; }
  .single .head { padding: 2px 4px 6px; }
  .single .threads { padding: 4px 4px 16px; gap: 10px; }
</style>
