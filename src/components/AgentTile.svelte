<script lang="ts">
  /** Agent button in Composer and New Project: initial badge with quota ring, name, and working glow. */
  import { onDestroy } from 'svelte'
  import { agentHue } from '../lib/agent-colour'
  import type { TileRing } from '../lib/agent-ring'
  import { createLongPress, tooltipPosition, type TooltipPlacement } from '../lib/agent-tooltip'

  let { pubkey, title, testId, selected, working = false, disabled = false, ring = null, onclick }: {
    pubkey: string; title: string; testId: string; selected?: boolean; working?: boolean; disabled?: boolean; ring?: TileRing | null; onclick: () => void
  } = $props()

  const hue = $derived(agentHue(pubkey))
  const initial = $derived(title.trim().charAt(0).toUpperCase())
  const label = $derived(title + (working ? ', Working' : '') + (ring ? `, ${ring.label}` : ''))
  const tipId = $derived(`${testId}-quota-tip`)

  let buttonEl: HTMLButtonElement | undefined = $state()
  let tipOpen = $state(false)
  let tipPos = $state<TooltipPlacement>({ left: 0, top: 0, place: 'above', align: 'center' })
  let lastPointerType = ''
  const longPress = createLongPress()

  function showTooltip() {
    if (!ring?.label || !buttonEl) return
    tipPos = tooltipPosition(buttonEl.getBoundingClientRect(), window.innerWidth, window.innerHeight)
    tipOpen = true
  }

  function closeTooltip() {
    tipOpen = false
  }

  function onPointerDown(e: PointerEvent) {
    if (!ring?.label || !e.isPrimary) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    lastPointerType = e.pointerType
    longPress.start(e.clientX, e.clientY, showTooltip)
  }

  function onPointerMove(e: PointerEvent) {
    if (!e.isPrimary) return
    longPress.move(e.clientX, e.clientY)
  }

  function onPointerEnd() {
    longPress.end()
  }

  function onContextMenu(e: MouseEvent) {
    if (!ring?.label) return
    if (longPress.isHolding() || tipOpen || lastPointerType === 'touch' || lastPointerType === 'pen') {
      e.preventDefault()
    }
  }

  function handleClick() {
    if (longPress.consumeClick()) return
    if (tipOpen) closeTooltip()
    onclick()
  }

  $effect(() => {
    if (!ring?.label) tipOpen = false
  })

  $effect(() => {
    if (!tipOpen) return
    const onOutside = (e: PointerEvent) => {
      if (buttonEl && e.target instanceof Node && buttonEl.contains(e.target)) return
      closeTooltip()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeTooltip()
    }
    const onScroll = () => closeTooltip()
    window.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointerdown', onOutside, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
    }
  })

  onDestroy(() => {
    longPress.cancel()
  })
</script>

<button bind:this={buttonEl} class="tile agent-tile" class:agent-working={working}
  style="--agent-fill:hsl({hue} 55% 40% / 0.16);--agent-fill-on:hsl({hue} 55% 40% / 0.45);--agent-badge:hsl({hue} 65% 42%);--agent-border:hsl({hue} 75% var(--agent-border-l) / 0.35);--agent-bright:hsl({hue} 75% var(--agent-bright-l))"
  aria-pressed={selected} aria-label={label} aria-describedby={tipOpen && ring ? tipId : undefined} title={ring?.label}
  data-working={working ? 'true' : undefined} data-quota={ring?.kind} data-testid={testId} {disabled}
  onpointerdown={onPointerDown} onpointermove={onPointerMove} onpointerup={onPointerEnd} onpointercancel={onPointerEnd} onpointerleave={onPointerEnd}
  oncontextmenu={onContextMenu} onblur={closeTooltip} onclick={handleClick}>
  <span class="badge" class:blocked={ring?.kind === 'blocked'} aria-hidden="true">{initial}
    {#if ring}
      <!-- Quota and pace remain visible during activity. -->
      <svg class="quota" viewBox="0 0 36 36">
        <circle class="track" cx="18" cy="18" r="16.5" />
        <circle class="arc" cx="18" cy="18" r="16.5" pathLength="100"
          stroke-dasharray={ring.kind === 'blocked' ? '100 0' : `${ring.fraction * 100} 100`} />
        {#if ring.kind === 'used' && ring.pace !== null}
          <g class="pace" data-testid="pace-tick" transform="rotate({Math.min(1, Math.max(0, ring.pace)) * 360} 18 18)">
            <line class="edge" x1="29.25" y1="18" x2="38.6" y2="18" />
            <line class="mark" x1="30" y1="18" x2="38" y2="18" />
          </g>
        {/if}
      </svg>
    {/if}
  </span>
  <span class="text">
    <span class="name">{title}</span>
    {#if working}<span class="working" aria-hidden="true">working</span>{/if}
  </span>
  {#if selected}<span class="selected-mark" aria-hidden="true">✓</span>{/if}
</button>

{#if tipOpen && ring}
  <div id={tipId} class="quota-tip" class:below={tipPos.place === 'below'}
    class:align-start={tipPos.align === 'start'} class:align-end={tipPos.align === 'end'}
    role="tooltip" data-testid="agent-quota-tooltip"
    style="left:{tipPos.left}px;top:{tipPos.top}px">
    {ring.label}
  </div>
{/if}

<style>
  /* Every tile is the same size so a set of them reads as a grid (2026-10-11). */
  .agent-tile { display:flex; align-items:center; gap:8px; width:140px; height:48px; padding:0 8px; text-align:left;
    background:var(--agent-fill); border:1px solid var(--agent-border); border-radius:10px;
    -webkit-touch-callout:none; user-select:none; }
  .agent-tile:hover { border-color:var(--agent-bright); }
  .agent-tile[aria-pressed=true] { border-color:var(--agent-bright); border-width:2px; background:var(--agent-fill-on); color:var(--text); font-weight:400; }
  /* Fade just the edge and halo. Keep both inside the scrolling row when it clips. */
  .agent-tile.agent-working { position:relative; border-color:transparent; }
  .agent-working::before { content:''; position:absolute; inset:-1px; border-radius:inherit;
    pointer-events:none; border:2px solid var(--agent-bright);
    box-shadow:inset 0 0 5px var(--agent-bright), 0 0 6px var(--agent-bright); }
  .agent-working[aria-pressed=true]::before { inset:-2px; }
  .agent-tile:focus-visible { outline:2px solid white; outline-offset:3px; }
  .badge { position:relative; flex:none; width:28px; height:28px; border-radius:50%; background:var(--agent-badge);
    color:white; font-weight:700; font-size:13px; display:grid; place-items:center; }
  .badge.blocked { color:rgb(255 255 255 / 0.45); background:color-mix(in srgb, var(--agent-badge) 45%, black); }
  .agent-working .badge::before { content:''; position:absolute; inset:0; border-radius:50%; pointer-events:none;
    background:radial-gradient(circle closest-side, transparent 48%, rgb(255 255 255 / 0.85)); }
  .agent-working::before, .agent-working .badge::before { animation:agent-glow 1.1s ease-in-out infinite alternate; }
  /* The pace tick sticks out past the ring (2026-12-16), so the svg must not clip it. */
  .quota { position:absolute; inset:-4px; width:36px; height:36px; transform:rotate(-90deg); pointer-events:none; overflow:visible; }
  .quota circle { fill:none; stroke-width:3; }
  .quota .pace .edge { stroke:rgb(0 0 0 / 0.8); stroke-width:3.5; }
  .quota .pace .mark { stroke:white; stroke-width:2; }
  .quota .track { stroke:color-mix(in srgb, var(--agent-bright) 25%, transparent); }
  .quota .arc { stroke:var(--agent-bright); }
  .badge.blocked .quota .arc { stroke:var(--red); }
  .text { display:flex; flex-direction:column; min-width:0; flex:1; }
  .name { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .working { font-size:11px; color:var(--agent-bright); line-height:1.1; }
  .selected-mark { color:var(--agent-bright); font-weight:700; }
  .quota-tip { position:fixed; z-index:40; pointer-events:none; --tip-x:-50%; --tip-y:-100%;
    transform:translate(var(--tip-x), var(--tip-y));
    max-width:min(280px, calc(100vw - 24px)); padding:6px 10px; border-radius:8px;
    background:var(--elevated); color:var(--text); border:1px solid var(--border);
    box-shadow:0 6px 20px rgb(0 0 0 / 0.35); font-size:12px; line-height:1.3; text-align:center; }
  .quota-tip.below { --tip-y:0; }
  .quota-tip.align-start { --tip-x:0; text-align:left; }
  .quota-tip.align-end { --tip-x:-100%; text-align:right; }
  @keyframes agent-glow { from { opacity:0.35; } to { opacity:1; } }
  @media (prefers-reduced-motion:reduce) { .agent-working::before, .agent-working .badge::before { animation:none; } }
</style>
