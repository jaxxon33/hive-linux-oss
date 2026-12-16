<script lang="ts"></script>

<!-- Three moving bars: an agent is working here. The words are in the parent's label. -->
<svg class="working-bars" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
  <rect x="1" y="3" width="2.5" height="8" rx="1.25" /><rect x="5.75" y="1" width="2.5" height="12" rx="1.25" /><rect x="10.5" y="3" width="2.5" height="8" rx="1.25" />
</svg>

<style>
  .working-bars { fill: var(--accent); flex: none; }
  rect { transform-box: fill-box; transform-origin: center; animation: bars 1s ease-in-out infinite alternate; }
  rect:nth-child(2) { animation-delay: -0.5s; }
  @keyframes bars { from { transform: scaleY(0.45); } to { transform: scaleY(1); } }
  @media (prefers-reduced-motion: reduce) { rect { animation: none; } }
</style>
