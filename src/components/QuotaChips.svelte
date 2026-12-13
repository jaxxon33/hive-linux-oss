<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { PALETTE } from '../lib/tone'
  import { formatMetric, headerProviders, headline, level as quotaLevel, levelColour, NEARLY_USED, pace, providerTitle, resetCountdown, secondaryAlerts, shortLabel, usedPercent } from '../lib/usage'

  const providers = $derived(headerProviders(hive.usage))
</script>

<div class="chips">
  {#each providers as p (p.id)}
    {@const metric = headline(p)}
    {@const used = metric ? usedPercent(metric) : null}
    {@const quotaPace = metric && used !== null ? pace(metric, hive.now) : null}
    <button class="chip" data-testid="quota-{p.id}" onclick={() => (hive.modal = { kind: 'quota', providerId: p.id })}>
      <b>{providerTitle(p)}</b>
      {#if metric && used !== null}
        <span class="meter" role="meter" aria-label="{providerTitle(p)} {metric.label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(used)}>
          <span class="meter-fill" style="width:{used}%;background:{levelColour(quotaLevel(metric, hive.now))}"></span>
          {#if quotaPace}<i class="meter-pace" style="left:clamp(0px, calc({quotaPace.elapsed}% - 1.5px), calc(100% - 3px))"></i>{/if}
        </span>
        <span class="num">{Math.round(used)}%</span>
        <!-- Nearly used up: when it comes back matters more than the pace. -->
        {@const reset = used >= NEARLY_USED ? resetCountdown(metric, hive.now) : null}
        {#if reset}<span class="muted small">{reset === 'Reset due' ? 'reset due' : `resets ${reset}`}</span>{/if}
      {:else}
        <span>{metric ? formatMetric(metric) : 'Unavailable'}</span>
      {/if}
      {#each secondaryAlerts(p, metric, hive.now) as alert (alert.label)}
        <span class="alert" style="color:{alert.value >= 90 ? PALETTE.red : PALETTE.yellow}" title="{alert.label} {Math.round(alert.value)}% used">{shortLabel(alert.label)} {Math.round(Math.min(100, alert.value))}%</span>
      {/each}
    </button>
  {/each}
  {#if !hive.usage}<span class="muted small">Quotas unavailable</span>{/if}
</div>

<style>
  .chip { align-items: center; }
  .meter { position: relative; width: 56px; height: 6px; border-radius: 3px; background: var(--border); }
  .meter-fill { position: absolute; inset: 0 auto 0 0; border-radius: 3px; }
  /* White with a dark edge so it shows on any fill, including the white under-pace bar (matches Apple). */
  .meter-pace { position: absolute; top: -3px; bottom: -3px; width: 3px; background: #fff; border-radius: 1px; box-shadow: 0 0 0 1px rgba(0,0,0,.8); }
  .num { font-variant-numeric: tabular-nums; }
  .alert { font-size: 12px; font-weight: 600; }
</style>
