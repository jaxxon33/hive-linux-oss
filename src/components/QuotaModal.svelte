<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { LEVEL_TITLES, exhausted, formatMetric, level, levelColour, pace, providerTitle, resetCountdown, usedPercent } from '../lib/usage'
  import Modal from './Modal.svelte'

  let { providerId }: { providerId: string } = $props()
  const provider = $derived(hive.usage?.providers.find((p) => p.id === providerId))

  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<Modal title={provider ? providerTitle(provider) : 'Quota'} onclose={() => (hive.modal = null)}>
  {#if provider}
    <div class="muted">{provider.scope}</div>
    {#if exhausted(provider, hive.now)}<div class="error" role="alert">Quota exhausted</div>{/if}
    {#each provider.metrics as metric}
      {@const used = usedPercent(metric)}
      {@const p = pace(metric, hive.now)}
      {@const lvl = level(metric, hive.now)}
      <div class="card">
        <div>{metric.label} · {formatMetric(metric)}</div>
        {#if used !== null}
          <div class="bar" role="progressbar" aria-label={metric.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}>
            <span style="width:{used}%;background:{levelColour(lvl)}"></span>
            {#if p}<i style="left:calc({p.elapsed}% - 1px)"></i>{/if}
          </div>
          <div class="small">{Math.round(100 - used)}% remaining · {LEVEL_TITLES[lvl]}</div>
          {#if p?.reliable}
            <div class="small muted">{Math.round(p.elapsed)}% elapsed · {Math.round(p.projected)}% projected at reset</div>
          {/if}
        {/if}
        {#if metric.resetsAt}
          <div class="small">Resets {when(metric.resetsAt)} · {resetCountdown(metric, hive.now)}</div>
        {/if}
      </div>
    {/each}
    <div class="small muted">{provider.note}</div>
    {#if hive.usage}<div class="small">Updated {when(hive.usage.refreshedAt)}</div>{/if}
  {:else}
    <div class="muted">Quota details are unavailable.</div>
  {/if}
</Modal>
