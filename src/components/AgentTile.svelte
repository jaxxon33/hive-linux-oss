<script lang="ts">
  import { agentHue } from '../lib/agent-colour'
  let { pubkey, title, testId, selected, working = false, disabled = false, onclick }: {
    pubkey: string; title: string; testId: string; selected?: boolean; working?: boolean; disabled?: boolean; onclick: () => void
  } = $props()
  const hue = $derived(agentHue(pubkey))
  const initial = $derived(title.trim().charAt(0).toUpperCase())
</script>

<button class="tile agent-tile" class:agent-working={working}
  style="--agent-fill:hsl({hue} 55% 40% / 0.16);--agent-fill-on:hsl({hue} 55% 40% / 0.45);--agent-badge:hsl({hue} 65% 42%);--agent-border:hsl({hue} 75% var(--agent-border-l) / 0.35);--agent-bright:hsl({hue} 75% var(--agent-bright-l))"
  aria-pressed={selected} aria-label={title + (working ? ', Working' : '')}
  data-working={working ? 'true' : undefined} data-testid={testId} {disabled} {onclick}>
  <span class="badge" aria-hidden="true">{initial}{#if working}<span class="ring"></span>{/if}</span>
  <span class="text">
    <span class="name">{title}</span>
    <!-- Paul (2026-10-11): activity reads as a spinning ring and a word, not a glow. -->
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
  .agent-tile:focus-visible { outline:2px solid white; outline-offset:3px; }
  .badge { position:relative; flex:none; width:28px; height:28px; border-radius:50%; background:var(--agent-badge);
    color:white; font-weight:700; font-size:13px; display:grid; place-items:center; }
  .ring { position:absolute; inset:-4px; border-radius:50%; border:3px solid transparent; border-top-color:var(--agent-bright);
    box-shadow:0 0 0 3px color-mix(in srgb, var(--agent-bright) 25%, transparent) inset; animation:agent-spin 1s linear infinite; }
  .text { display:flex; flex-direction:column; min-width:0; flex:1; }
  .name { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .working { font-size:11px; color:var(--agent-bright); line-height:1.1; }
  .selected-mark { color:var(--agent-bright); font-weight:700; }
  @keyframes agent-spin { to { transform:rotate(360deg); } }
  @media (prefers-reduced-motion:reduce) { .ring { animation:none; border-color:var(--agent-bright); } }
</style>
