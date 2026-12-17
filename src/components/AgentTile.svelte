<script lang="ts">
  import { agentHue } from '../lib/agent-colour'
  import type { TileRing } from '../lib/agent-ring'
  let { pubkey, title, testId, selected, working = false, disabled = false, ring = null, onclick }: {
    pubkey: string; title: string; testId: string; selected?: boolean; working?: boolean; disabled?: boolean; ring?: TileRing | null; onclick: () => void
  } = $props()
  const hue = $derived(agentHue(pubkey))
  const initial = $derived(title.trim().charAt(0).toUpperCase())
  const label = $derived(title + (working ? ', Working' : '') + (ring ? `, ${ring.label}` : ''))
</script>

<button class="tile agent-tile" class:agent-working={working}
  style="--agent-fill:hsl({hue} 55% 40% / 0.16);--agent-fill-on:hsl({hue} 55% 40% / 0.45);--agent-badge:hsl({hue} 65% 42%);--agent-border:hsl({hue} 75% var(--agent-border-l) / 0.35);--agent-bright:hsl({hue} 75% var(--agent-bright-l))"
  aria-pressed={selected} aria-label={label} title={ring?.label}
  data-working={working ? 'true' : undefined} data-quota={ring?.kind} data-testid={testId} {disabled} {onclick}>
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

<style>
  /* Every tile is the same size so a set of them reads as a grid (Paul, 2026-10-11). */
  .agent-tile { display:flex; align-items:center; gap:8px; width:140px; height:48px; padding:0 8px; text-align:left;
    background:var(--agent-fill); border:1px solid var(--agent-border); border-radius:10px; }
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
  /* The pace tick sticks out past the ring (Paul, 2026-12-16), so the svg must not clip it. */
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
  @keyframes agent-glow { from { opacity:0.35; } to { opacity:1; } }
  @media (prefers-reduced-motion:reduce) { .agent-working::before, .agent-working .badge::before { animation:none; } }
</style>
