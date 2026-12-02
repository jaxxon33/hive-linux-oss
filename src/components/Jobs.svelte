<script lang="ts">
  import { onMount } from 'svelte'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import { api as serverApi, errorMessage } from '../lib/api'
  import { jobTime, resultLabels, type JobsSnapshot, type ScheduledJob } from '../lib/jobs'
  import RoutineForm from './RoutineForm.svelte'
  import { drifted, resignDraft, resultLabel, scheduleLabel, type Routine } from '../lib/routines'
  let snapshot = $state<JobsSnapshot | null>(null)
  let error = $state<string | null>(null)
  let loading = $state(false)
  let busy = $state(false)
  let alive = true
  let server = hive.server
  let generation = 0
  /** null = not loaded, or the server has no routines yet. */
  let routines = $state<Routine[] | null>(null)
  let routinesError = $state<string | null>(null)
  // Kept apart from the list error so a later successful refresh doesn't hide a failed Pause, Fix Time or Delete.
  let routineActionError = $state<string | null>(null)
  let editing = $state<{ routine: Routine | null } | null>(null)
  let canSign = $derived(hive.signing.saved)

  async function refreshRoutines() {
    const expected = hive.server
    try {
      const data = await api.routines()
      if (!alive || expected !== hive.server) return
      routines = data; routinesError = null
    } catch (e) {
      if (!alive || expected !== hive.server) return
      routines = null; routinesError = errorMessage(e)
    }
  }
  async function resign(r: Routine, enabled: boolean) {
    const draft = resignDraft(r, enabled)
    if (!draft || busy) return
    busy = true; routineActionError = null
    try { await api.routineSave(draft) } catch (e) { routineActionError = errorMessage(e) }
    busy = false
    await refreshRoutines()
  }
  async function remove(r: Routine) {
    if (busy || !confirm(`Delete ${r.name}? Future runs stop. Threads it already posted stay.`)) return
    busy = true; routineActionError = null
    try { await api.routineDelete(r.id) } catch (e) { routineActionError = errorMessage(e) }
    busy = false
    await refreshRoutines()
  }

  async function refresh() {
    if (busy || loading || document.hidden) return
    loading = true
    const current = generation
    const expected = hive.server
    void refreshRoutines()
    try {
      const data = await api.jobs()
      if (!alive || current !== generation || expected !== hive.server) return
      snapshot = data; error = null
    } catch (e) {
      if (!alive || current !== generation || expected !== hive.server) return
      snapshot = null; error = errorMessage(e)
    } finally { loading = false }
  }
  async function change(job: ScheduledJob) {
    if (busy || loading || job.enabled === null) return
    busy = true
    const expected = hive.server
    const enabled = !job.enabled
    try {
      const receipt = await api.jobEnabled(job.id, enabled)
      if (!receipt.ok || receipt.id !== job.id || receipt.enabled !== enabled) throw new Error('Host did not confirm the change.')
    } catch (e) {
      if (alive && expected === hive.server) { snapshot = null; error = errorMessage(e) }
      busy = false
      return
    }
    busy = false
    if (alive && expected === hive.server) await refresh()
  }
  $effect(() => {
    if (server !== hive.server) {
      server = hive.server; generation++; snapshot = null; error = null; routines = null; routinesError = null; routineActionError = null
    }
  })
  onMount(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 30000)
    const visible = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => { alive = false; generation++; clearInterval(timer); document.removeEventListener('visibilitychange', visible) }
  })
</script>
<div class="screen jobs-screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">Scheduled jobs</h1>
    <span class="spacer"></span>
    <button class="btn" onclick={refresh} disabled={busy || loading}>Refresh</button>
  </div>
  <div class="row"><h2 class="section">Routines</h2><span class="spacer"></span>
    {#if routines !== null && canSign}<button class="btn primary" onclick={() => (editing = { routine: null })} disabled={busy} data-testid="routine-new">New Routine</button>{/if}
  </div>
  <p class="muted">Ask an agent to do something on a schedule. Each run starts a new thread in the project.</p>
  {#if routinesError}<p class="error" role="alert" data-testid="routines-error">{routinesError}</p>{/if}
  {#if routineActionError}<p class="error" role="alert" data-testid="routine-action-error">{routineActionError}</p>{/if}
  {#if routines}
    {#if routines.length === 0}<p class="muted">No routines yet.</p>{/if}
    <div class="jobs-list">
    {#each routines as r (r.id)}
      {@const result = r.lastRun?.result}
      <article class="job" data-testid="routine-{r.id}">
        <div class="row"><h2>{r.name}</h2><span class="spacer"></span><strong class:failed={result === 'failed' || result === 'noReply'} class:ok={result === 'ok'} class:running={result === 'running' || result === 'waiting'}>{resultLabel(r)}</strong></div>
        {#if r.text}<p>{r.text}</p>{/if}
        <p class="muted">{r.channelName ? `#${r.channelName}` : 'Unknown project'} · {scheduleLabel(r)}</p>
        <dl><div><dt>Last run</dt><dd>{jobTime(r.lastRun?.startedAt ?? null)}</dd></div><div><dt>Next run</dt><dd>{r.enabled ? jobTime(r.nextRunAt) : 'Paused'}</dd></div></dl>
        {#if r.lastRun?.error}<p class="muted">{r.lastRun.error}</p>{/if}
        {#if drifted(r)}
          <p class="drift">The clocks changed, so this now runs an hour off.</p>
          {#if canSign}<button class="btn" onclick={() => resign(r, r.enabled)} disabled={busy} data-testid="routine-fix-{r.id}">Fix Time</button>{/if}
        {/if}
        {#if canSign}
          <div class="row">
            {#if r.editable && resignDraft(r, r.enabled)}
              <button class="job-switch" role="switch" aria-checked={r.enabled} aria-label="{r.name}, enabled" disabled={busy || loading} onclick={() => resign(r, !r.enabled)} data-testid="routine-toggle-{r.id}"><span class="switch-track" aria-hidden="true"><span></span></span>{r.enabled ? 'On' : 'Paused'}</button>
              <button class="btn" onclick={() => (editing = { routine: r })} disabled={busy}>Edit</button>
            {:else}<span class="muted">Made outside Hive · Delete only</span>{/if}
            <span class="spacer"></span>
            <button class="btn" onclick={() => remove(r)} disabled={busy} data-testid="routine-delete-{r.id}">Delete</button>
          </div>
        {:else}<span class="muted">{r.enabled ? 'On' : 'Paused'} · Save your signing key in Settings to change routines</span>{/if}
      </article>
    {/each}
    </div>
  {:else if !routinesError && snapshot}
    <p class="muted">This server doesn't support routines yet. Update Hive on the server.</p>
  {/if}
  <h2 class="section">System jobs</h2>
  <p class="muted">Pause future runs. Work already running can finish.</p>
  {#if error}<p class="error" role="alert" data-testid="jobs-error">{error}</p>{/if}
  {#if loading && !snapshot}<p class="muted">Loading jobs…</p>{/if}
  {#if snapshot}
    <p class="muted small">Checked {jobTime(snapshot.collectedAt)}</p>
    {#if snapshot.jobs.length === 0}<p>{snapshot.configured ? 'No scheduled jobs.' : 'No agent jobs have been configured yet.'}</p>{/if}
    <div class="jobs-list">
    {#each snapshot.jobs as job (job.id)}
      <article class="job" data-testid="job-{job.id}">
        <div class="row"><h2>{job.name}</h2><span class="spacer"></span><strong class:failed={job.result === 'failed'} class:ok={job.result === 'ok'} class:running={job.result === 'running'}>{resultLabels[job.result] ?? 'Unknown'}</strong></div>
        <p class="muted">{job.host} · {job.schedule}</p>
        <dl><div><dt>Last run</dt><dd>{jobTime(job.lastRunAt)}</dd></div><div><dt>Next run</dt><dd>{job.enabled === false ? 'Paused' : jobTime(job.nextRunAt)}</dd></div></dl>
        {#if job.error}<p class="muted">{job.error}</p>{/if}
        {#if job.enabled !== null && job.controllable}
          <button class="job-switch" role="switch" aria-checked={job.enabled} aria-label="{job.name}, enabled" disabled={busy || loading || !!error || !!job.error} onclick={() => change(job)} data-testid="job-toggle-{job.id}"><span class="switch-track" aria-hidden="true"><span></span></span>{job.enabled ? 'On' : 'Paused'}</button>
        {:else}<span class="muted">{job.enabled === null ? 'Schedule state unknown' : job.enabled ? 'On · View only' : 'Paused · View only'}</span>{/if}
      </article>
    {/each}
    </div>
  {/if}
</div>
{#if editing}
  <RoutineForm existing={editing.routine} onclose={() => (editing = null)} onsaved={() => void refreshRoutines()} />
{/if}
<style>
  .jobs-screen { max-width: 1050px; margin-inline: auto; }
  .jobs-list { display: grid; gap: 16px; }
  .job { padding: 20px; border: 1px solid var(--border, #344053); border-radius: 14px; background: var(--message); }
  h2 { font-size: 1.1rem; margin: 0; }
  dl { display: flex; gap: 32px; flex-wrap: wrap; } dt { color: var(--muted, #a7b0c1); font-size: .85rem; } dd { margin: 4px 0 0; }
  .job-switch { display: inline-flex; gap: 10px; align-items: center; padding: 6px 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  .job-switch:disabled { opacity: .55; cursor: default; }
  .switch-track { width: 38px; height: 22px; border-radius: 20px; background: #707789; padding: 3px; box-sizing: border-box; }
  .switch-track span { display: block; width: 16px; height: 16px; border-radius: 50%; background: white; }
  .job-switch[aria-checked="true"] .switch-track { background: #339d69; }
  .job-switch[aria-checked="true"] .switch-track span { transform: translateX(16px); }
  .section { font-size: 1.2rem; margin: 18px 0 0; }
  .drift { color: #f0a35e; }
  .failed { color: #ff5370; } .ok { color: #77d89b; } .running { color: #f7d774; }
</style>
