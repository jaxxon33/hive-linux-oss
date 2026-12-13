<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { toneFill, toneLabel, type Tone } from '../lib/tone'
  import { gpuLevel, gpuUsage } from '../lib/usage'

  const gpu = $derived(gpuUsage(hive.gx10, hive.now))
  const level = $derived(gpuLevel(gpu))
</script>

<!-- Quotas live on agent tiles and in Settings, not on Home (Paul, 2026-12-13). -->
<div class="telemetry">
  <div class="legend">
    {#each (['fresh', 'done', 'inFlight', 'quiet'] as Tone[]) as tone}
      <span><i class="dot" style="background:{toneFill(tone)}"></i>{toneLabel(tone)}</span>
    {/each}
  </div>
  {#if hive.hasGx10}
  <div class="gpu" data-testid="gx10" role="meter" aria-label="GPU usage"
    aria-valuemin="0" aria-valuemax="100" aria-valuenow={gpu ?? undefined}
    aria-valuetext={gpu === null ? 'Unavailable' : `${Math.round(gpu)}%`}>
    <div class="row small">
      <b>GPU</b>
      <span class="spacer"></span>
      <span class="num">{gpu === null ? 'Unavailable' : `${Math.round(gpu)}%`}</span>
    </div>
    <div class="track">
      {#if gpu !== null && level}
        <div class="fill" style="width:{gpu}%;background:{toneFill(level)}"></div>
      {/if}
    </div>
  </div>
  {/if}
</div>

<style>
  .num { font-variant-numeric: tabular-nums; }
</style>
