<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { relative } from '../lib/dates'
  import { hive, type DeckHandlers } from '../lib/store.svelte'
  import { feedback } from '../lib/feedback.svelte'
  import {
    channelTitle,
    deckEndLabel,
    deckDrop,
    deckPlace,
    deckResolve,
    localInputValue,
    SNOOZE_PRESETS,
    snoozeTimeSuggestion,
    snoozeUntilIso,
    type DeckScope,
  } from '../lib/triage'

  const scope: DeckScope = { kind: 'home' }
  let drag = $state(0)
  let animating = $state(false)
  let reduce = $state(false)
  let showSnooze = $state(false)
  let pickTime = $state(false)
  let snoozeAt = $state('')
  let busy = $state(false)
  let actionError = $state<string | null>(null)
  let flying = $state(false)
  let flyTimer: ReturnType<typeof setTimeout> | undefined
  let media: MediaQueryList | undefined
  let applyMotion: (() => void) | undefined

  const threads = $derived(hive.payload?.threads ?? [])
  const place = $derived(hive.deck ? deckPlace(hive.deck, threads, scope) : null)
  const card = $derived(place?.kind === 'card' ? threads.find((t) => t.rootId === place.rootId) : undefined)
  const endLabel = $derived(place?.kind === 'end' ? deckEndLabel(place.end) : '')

  $effect(() => {
    const current = hive.deck
    const list = hive.payload?.threads
    if (!current || !list) return
    const resolved = deckResolve(current, list, scope)
    if (resolved.index !== current.index) hive.deck = resolved
  })

  $effect(() => {
    if (showSnooze && (!card || !hive.canTriage)) {
      showSnooze = false
      pickTime = false
    }
  })

  function drop(rootId: string) {
    const current = hive.deck
    if (!current) return
    const list = hive.payload?.threads ?? []
    hive.deck = deckDrop(current, list, scope, rootId)
    drag = 0
    animating = false
    flying = false
    actionError = null
  }

  function skip() {
    if (!card || busy || flying) return
    const id = card.rootId
    showSnooze = false
    pickTime = false
    if (reduce) {
      drop(id)
      return
    }
    flying = true
    animating = true
    drag = -Math.max(520, window.innerWidth * 0.7)
    clearTimeout(flyTimer)
    flyTimer = setTimeout(() => drop(id), 180)
  }

  function spring() {
    if (reduce) {
      drag = 0
      animating = false
      return
    }
    animating = true
    drag = 0
    clearTimeout(flyTimer)
    flyTimer = setTimeout(() => (animating = false), 180)
  }

  function openCard() {
    if (!card || flying || hive.route.name !== 'deck') return
    hive.go({ name: 'thread', rootId: card.rootId })
  }

  function dismissSnooze() {
    if (!showSnooze) return
    showSnooze = false
    pickTime = false
    spring()
  }

  function openSnooze() {
    if (!card || busy || flying) return
    if (showSnooze) {
      dismissSnooze()
      return
    }
    if (!hive.canTriage) {
      actionError = 'Connect this device in Settings to snooze.'
      feedback.play('failed')
      spring()
      return
    }
    actionError = null
    snoozeAt = snoozeTimeSuggestion()
    pickTime = false
    showSnooze = true
    spring()
  }

  function finishSnooze(ok: boolean, rootId: string, canAdvance: () => boolean) {
    busy = false
    if (!canAdvance()) return
    if (ok) drop(rootId)
    else {
      actionError = hive.notice
      spring()
    }
  }

  async function doSnooze(preset: string) {
    if (!card || busy) return
    showSnooze = false
    pickTime = false
    busy = true
    const current = card
    const canAdvance = hive.captureAdvance()
    const ok = await hive.snoozeThread(current, preset)
    finishSnooze(ok, current.rootId, canAdvance)
  }

  async function doSnoozeUntil() {
    const until = snoozeUntilIso(snoozeAt)
    if (!until || !card || busy) return
    showSnooze = false
    pickTime = false
    busy = true
    const current = card
    const canAdvance = hive.captureAdvance()
    const ok = await hive.snoozeThreadUntil(current, until)
    finishSnooze(ok, current.rootId, canAdvance)
  }

  let pointer: { x: number; y: number; axis: 'x' | 'y' | null; crossed: boolean } | null = null
  let swiped = false

  function onDown(e: PointerEvent) {
    if (!card || showSnooze || busy || flying || e.button !== 0) return
    pointer = { x: e.clientX, y: e.clientY, axis: null, crossed: false }
    swiped = false
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function onMove(e: PointerEvent) {
    if (!pointer) return
    const dx = e.clientX - pointer.x
    const dy = e.clientY - pointer.y
    if (!pointer.axis && Math.hypot(dx, dy) > 8) pointer.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
    if (pointer.axis === 'x') {
      drag = dx
      const over = Math.abs(dx) >= 64
      if (over && !pointer.crossed) feedback.play('swipeThreshold')
      pointer.crossed = over
    }
  }
  function onUp(e: PointerEvent) {
    if (!pointer) return
    const dx = e.clientX - pointer.x
    const axis = pointer.axis
    pointer = null
    if (axis !== 'x') {
      drag = 0
      return
    }
    swiped = true
    if (dx <= -64) skip()
    else if (dx >= 64) openSnooze()
    else spring()
  }
  function onClick() {
    if (swiped) {
      swiped = false
      return
    }
    if (showSnooze) {
      dismissSnooze()
      return
    }
    openCard()
  }

  onMount(() => {
    media = window.matchMedia('(prefers-reduced-motion: reduce)')
    applyMotion = () => (reduce = media?.matches ?? false)
    applyMotion()
    media.addEventListener('change', applyMotion)
  })
  onDestroy(() => {
    if (media && applyMotion) media.removeEventListener('change', applyMotion)
    clearTimeout(flyTimer)
    hive.deckHandlers = null
  })

  $effect(() => {
    const menu = showSnooze
    const handlers: DeckHandlers = {
      snoozeOpen: menu,
      skip,
      snooze: openSnooze,
      open: openCard,
      dismiss() {
        if (!menu) return false
        dismissSnooze()
        return true
      },
    }
    hive.deckHandlers = handlers
  })
</script>

<div class="screen deck">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">Review</h1>
  </div>

  {#if showSnooze}
    <button
      type="button"
      class="snooze-dismiss"
      aria-label="Close snooze"
      data-testid="snooze-dismiss"
      onclick={dismissSnooze}
    ></button>
  {/if}
  {#if place?.kind === 'end'}
    <div class="card deck-end" data-testid="deck-end">
      <h2>{endLabel}</h2>
    </div>
  {:else if card}
    <!-- The card is the only swipe target. Buttons stay put. -->
    <div
      class="card deck-card"
      class:anim={animating}
      data-testid="deck-card"
      role="button"
      tabindex="0"
      style:transform="translateX({drag}px)"
      onpointerdown={onDown}
      onpointermove={onMove}
      onpointerup={onUp}
      onpointercancel={() => {
        pointer = null
        spring()
      }}
      onclick={onClick}
      onkeydown={(e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        if (showSnooze) dismissSnooze()
        else openCard()
      }}
    >
      <b style="color:var(--cyan)">{channelTitle(card)}</b>
      <span class="deck-title">{card.title ?? card.rootSnippet}</span>
      <span class="small muted">{relative(card.lastAt, hive.now)}</span>
    </div>
    <div class="row deck-actions">
      <button type="button" class="btn" data-testid="deck-skip" onclick={skip} disabled={busy || flying}>Skip</button>
      <div class="relative">
        <button
          type="button"
          class="btn"
          data-testid="deck-snooze"
          aria-haspopup="menu"
          aria-expanded={showSnooze}
          onclick={openSnooze}
          disabled={busy || !hive.canTriage}
        >Snooze…</button>
        {#if showSnooze}
          <div class="menu snooze-menu" role="menu" data-testid="deck-snooze-menu">
            {#each SNOOZE_PRESETS as preset}
              <button type="button" role="menuitem" onclick={() => doSnooze(preset.id)}>{preset.label}</button>
            {/each}
            {#if pickTime}
              <div class="snooze-time">
                <!-- svelte-ignore a11y_autofocus -->
                <input
                  type="datetime-local"
                  bind:value={snoozeAt}
                  min={localInputValue(new Date())}
                  aria-label="Snooze until"
                  data-testid="snooze-time-picker"
                  autofocus
                />
                <div class="snooze-time-actions">
                  <button type="button" class="btn" onclick={dismissSnooze} data-testid="snooze-time-cancel">Cancel</button>
                  <button type="button" class="btn primary" onclick={doSnoozeUntil} disabled={busy || !snoozeUntilIso(snoozeAt)} data-testid="snooze-time-confirm">Snooze</button>
                </div>
              </div>
            {:else}
              <button type="button" role="menuitem" onclick={() => (pickTime = true)}>Set time…</button>
              <button type="button" role="menuitem" class="snooze-cancel" data-testid="snooze-cancel" onclick={dismissSnooze}>Cancel</button>
            {/if}
          </div>
        {/if}
      </div>
    </div>
    {#if !hive.canTriage}
      <div class="small muted">Connect this device in Settings (pair it, or save your signing identity) to snooze.</div>
    {/if}
  {/if}
  {#if actionError}<div class="error" role="alert">{actionError}</div>{/if}
</div>

<style>
  .deck-card {
    min-height: 220px;
    align-content: start;
    text-align: left;
    width: 100%;
    cursor: pointer;
    touch-action: pan-y;
    user-select: none;
  }
  .deck-card.anim { transition: transform 180ms ease-in; }
  .deck-title { font-size: 1.35rem; line-height: 1.3; }
  .deck-end { min-height: 180px; align-content: center; }
  .deck-end h2 { margin: 0; }
  .snooze-dismiss {
    position: fixed;
    inset: 0;
    z-index: 4;
    border: 0;
    padding: 0;
    background: transparent;
    cursor: default;
  }
  .relative { position: relative; }
  .snooze-cancel {
    color: var(--muted);
    border-top: 1px solid var(--border);
    border-radius: 0 0 6px 6px;
    margin-top: 2px;
  }
  .snooze-time {
    display: grid;
    gap: 8px;
    padding: 6px;
  }
  .snooze-time input {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 8px;
    width: 100%;
    min-width: 0;
  }
  .snooze-time-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .snooze-time-actions .btn {
    background: var(--border);
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 6px 14px;
    text-align: center;
  }
  .snooze-time-actions .btn:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .snooze-time-actions .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .snooze-time-actions .btn.primary {
    background: var(--primary);
    color: var(--dark);
    font-weight: 600;
  }
  @media (max-width: 600px) {
    .snooze-dismiss {
      background: rgba(17, 17, 27, 0.4);
    }
    .snooze-time-actions .btn {
      padding: 10px 14px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .deck-card.anim { transition: none; }
  }
</style>
