<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import Modal from './Modal.svelte'
  import { hive } from '../lib/store.svelte'
  import { api, errorMessage } from '../lib/api'
  import type { Member } from '../lib/types'
  import {
    DAY_NAMES, SHORT_DAYS, defaultName, defaultSchedule, draftFor, parseSchedule, routineMessage, scheduleValid, splitMessage,
    type Routine, type RoutineSchedule,
  } from '../lib/routines'

  let { existing = null, onclose, onsaved }: { existing?: Routine | null; onclose: () => void; onsaved: () => void } = $props()

  const initial = untrack(() => existing)
  let channelId = $state(initial?.channelId ?? '')
  let agentPubkey = $state('')
  let task = $state('')
  let name = $state(initial?.name ?? '')
  let schedule = $state<RoutineSchedule>(parseSchedule(initial?.description) ?? defaultSchedule())
  let members = $state<Member[]>([])
  /** Agents the server knows (its directory); members with the bot role count too. */
  let directoryAgents = $state<Set<string>>(new Set())
  let owner = $state<string | null>(null)
  let busy = $state(false)
  let error = $state<string | null>(null)
  let split = false

  const projects = $derived(hive.channels.filter((c) => c.channelType !== 'dm'))
  // Agents only: a person's reply must never mark a run Answered.
  const agents = $derived(members.filter((m) => m.pubkey !== owner && m.label
      && (m.role === 'bot' || directoryAgents.has(m.pubkey.toLowerCase())))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })))
  const agent = $derived(agents.find((a) => a.pubkey === agentPubkey))
  const time = $derived(`${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}`)
  const canSave = $derived(!busy && !!channelId && !!agent && scheduleValid(schedule) && task.trim().length > 0 && task.length <= 4000)

  onMount(async () => {
    try { owner = (await api.chatConfig()).ownerPubkey } catch (e) { error = errorMessage(e) }
    try { directoryAgents = new Set((await api.agents()).map((a) => a.pubkey.toLowerCase())) } catch { /* bot role still counts */ }
  })

  $effect(() => {
    const channel = channelId
    if (!channel) { members = []; return }
    api.members(channel).then((list) => {
      if (channel !== channelId) return
      members = list
      if (existing?.text && !split) {
        split = true
        const recorded = agents.filter((a) => a.pubkey === existing.agentPubkey?.toLowerCase())
        const found = splitMessage(existing.text, recorded) ?? splitMessage(existing.text, agents)
        if (found) { agentPubkey = found.pubkey; task = found.task } else task = existing.text
      }
      if (agentPubkey && !agents.some((a) => a.pubkey === agentPubkey)) agentPubkey = ''
    }).catch((e) => { error = errorMessage(e) })
  })

  function setTime(value: string) {
    const m = /^(\d{2}):(\d{2})$/.exec(value)
    if (m) { schedule.hour = Number(m[1]); schedule.minute = Number(m[2]) }
  }
  function toggleDay(day: number) {
    schedule.days = schedule.days.includes(day) ? schedule.days.filter((d) => d !== day) : [...schedule.days, day]
  }

  async function save() {
    if (!canSave || !agent) return
    busy = true; error = null
    const text = routineMessage(agent.title, task)
    const title = name.trim() ? name.trim().slice(0, 100) : defaultName(task)
    const draft = draftFor({
      id: existing?.id ?? crypto.randomUUID(),
      channelId,
      revision: existing?.revision ?? null,
      enabled: existing?.enabled ?? true,
    }, title, text, $state.snapshot(schedule), agent.pubkey)
    try {
      if (existing && !existing.revision) throw new Error('Refresh the routine and try again.')
      await api.routineSave(draft)
      onsaved(); onclose()
    } catch (e) { error = errorMessage(e) } finally { busy = false }
  }
</script>

<Modal title={existing ? 'Edit Routine' : 'New Routine'} {onclose} {busy}>
  <div class="form" data-testid="routine-form">
    <label>Project
      <select bind:value={channelId} disabled={!!existing || busy} data-testid="routine-project">
        <option value="">Choose a project</option>
        {#each projects as p (p.channelId)}<option value={p.channelId}>#{p.channelName}</option>{/each}
      </select>
    </label>
    <label>Agent
      <select bind:value={agentPubkey} disabled={busy} data-testid="routine-agent">
        <option value="">{!channelId ? 'Choose a project first' : agents.length ? 'Choose an agent' : 'No agents in this project'}</option>
        {#each agents as a (a.pubkey)}<option value={a.pubkey}>{a.title}</option>{/each}
      </select>
    </label>
    <label>What to do
      <textarea rows="4" bind:value={task} disabled={busy} placeholder="For example: check the backups and tell me if any failed" data-testid="routine-task"></textarea>
    </label>
    <label>Name (optional)<input bind:value={name} disabled={busy} maxlength="100" /></label>
    <label>Repeat
      <select bind:value={schedule.repeat} disabled={busy} data-testid="routine-repeat">
        <option value="daily">Every day</option>
        <option value="days">Chosen days</option>
        <option value="hours">Every few hours</option>
      </select>
    </label>
    {#if schedule.repeat === 'hours'}
      <label>Every <input type="number" min="1" max="24" bind:value={schedule.everyHours} disabled={busy} /> hours</label>
    {:else}
      <label>Time <input type="time" value={time} onchange={(e) => setTime(e.currentTarget.value)} disabled={busy} data-testid="routine-time" /></label>
      {#if schedule.repeat === 'days'}
        <div class="days" role="group" aria-label="Days">
          {#each DAY_NAMES as _, day}
            <button class="btn" class:on={schedule.days.includes(day)} aria-pressed={schedule.days.includes(day)} onclick={() => toggleDay(day)} disabled={busy}>{SHORT_DAYS[day]}</button>
          {/each}
        </div>
      {/if}
    {/if}
    <p class="muted small">{schedule.repeat === 'hours' ? '' : `Times are in ${schedule.timeZone}. `}Each run posts a new thread, and the agent replies there.</p>
    {#if error}<p class="error" role="alert" data-testid="routine-error">{error}</p>{/if}
    <button class="btn primary" onclick={save} disabled={!canSave} data-testid="routine-save">{existing ? 'Save Routine' : 'Create Routine'}</button>
  </div>
</Modal>

<style>
  .form { display: grid; gap: 14px; }
  label { display: grid; gap: 6px; }
  textarea, select, input { font: inherit; }
  .days { display: flex; gap: 6px; flex-wrap: wrap; }
  .days .on { background: #339d69; color: white; }
</style>
