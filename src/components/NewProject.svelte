<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import type { Agent, ProjectDraft } from '../lib/types'
  import Modal from './Modal.svelte'
  import AgentTile from './AgentTile.svelte'
  import { recipientCounts, sortRecipients } from '../lib/recipient-order'
  import { withHostedAgents } from '../lib/project-agents'

  let { hostedAgents = [] }: { hostedAgents?: { pubkey: string; name: string }[] } = $props()

  let draft = $state<ProjectDraft | null>(null)
  let agents = $state<Agent[]>([])
  let coreAgents = $state<string[]>([])
  let busy = $state(false)
  let error = $state<string | null>(null)
  let completed = $state<string | null>(null)
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  $effect(() => {
    hive.modalBusy = busy
    return () => (hive.modalBusy = false)
  })

  /** Configured core agents that are live in the directory. */
  const coreTeam = $derived(coreAgents.map((p) => p.toLowerCase()).filter((p) => agents.some((a) => a.pubkey === p)))
  const locked = $derived(!!draft && (draft.event !== null || draft.created))
  const valid = $derived(!!draft && draft.name.trim().length > 0 && [...draft.name].length <= 100)

  onMount(async () => {
    try {
      draft = await api.projectDraftGet()
      agents = sortRecipients(withHostedAgents(await api.agents(), hostedAgents), recipientCounts(hive.agentTiles?.uses))
      coreAgents = (await hive.chatConfig())?.coreAgents ?? []
    } catch (e) {
      error = errorMessage(e)
    }
  })

  function save() {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(async () => {
      if (!draft || locked) return
      try {
        draft = await api.projectDraftUpdate(draft.name, draft.about, draft.visibility, draft.selected)
      } catch (e) {
        error = errorMessage(e)
      }
    }, 250)
  }

  function pickCore() {
    if (!draft || locked || busy) return
    draft.selected = [...coreTeam]
    save()
  }

  function toggle(pubkey: string) {
    if (!draft || locked || busy) return
    draft.selected = draft.selected.includes(pubkey) ? draft.selected.filter((p) => p !== pubkey) : [...draft.selected, pubkey]
    save()
  }

  async function create() {
    if (!draft || busy) return
    busy = true
    error = null
    clearTimeout(saveTimer)
    try {
      if (!locked) draft = await api.projectDraftUpdate(draft.name, draft.about, draft.visibility, draft.selected)
      const out = await api.projectCreate()
      completed = out.channelId
      await hive.refresh()
    } catch (e) {
      error = errorMessage(e)
      draft = await api.projectDraftGet().catch(() => draft)
    }
    busy = false
  }

  function startFirstThread() {
    if (completed) hive.modal = { kind: 'composer', channelId: completed, rootId: null }
  }
</script>

<Modal title="New Project" onclose={() => (hive.modal = null)} {busy}>
  {#if draft}
    <fieldset style="border:0;padding:0;margin:0;display:grid;gap:12px" disabled={busy || locked}>
      <label class="field">Project name
        <input type="text" bind:value={draft.name} oninput={save} maxlength="100" data-testid="project-name" placeholder="Project name" />
      </label>
      <label class="field">Description
        <input type="text" bind:value={draft.about} oninput={save} data-testid="project-about" placeholder="Description (optional)" />
      </label>
      <label class="field">Visibility
        <select bind:value={draft.visibility} onchange={save}>
          <option value="private">Private</option>
          <option value="open">Open</option>
        </select>
      </label>
    </fieldset>
    <div>
      <div class="muted small" style="margin-bottom:6px">Agents</div>
      {#if coreTeam.length > 0}
        <div class="row" style="margin-bottom:8px">
          <button class="btn" data-testid="core-team" disabled={busy || locked} onclick={pickCore}>Core team ({coreTeam.length})</button>
        </div>
      {/if}
      <div class="tiles">
        {#each agents as a (a.pubkey)}
          <AgentTile pubkey={a.pubkey} title={a.title} testId="agent-{a.pubkey}" selected={draft.selected.includes(a.pubkey)} disabled={busy || locked} working={hive.working({ pubkey: a.pubkey })} ring={hive.agentRing(a.pubkey)} onclick={() => toggle(a.pubkey)} />
        {/each}
        {#if agents.length === 0}<span class="muted small">No agents available.</span>{/if}
      </div>
    </div>
    {#if error}<div class="error" role="alert">{error}</div>
      {#if error.includes('Secret Service') || error.includes('signing identity')}
        <button class="btn" onclick={() => { hive.modal = null; hive.go({ name: 'settings' }) }}>Open Settings</button>
      {/if}
    {/if}
    {#if completed}
      <div class="ok" data-testid="project-done">Project created and agent access confirmed.</div>
      <div class="row"><button class="btn primary" onclick={startFirstThread} data-testid="first-thread">Start First Thread</button></div>
    {:else}
      {#if draft.created}
        <div class="muted small">Project created. Finishing agent access…</div>
      {:else if draft.event}
        <div class="muted small">Creation is awaiting confirmation. Retry keeps the same project ID.</div>
      {/if}
      <div class="row">
        <button class="btn primary" data-testid="create-project" disabled={!valid || busy} onclick={create}>
          {draft.event || draft.created ? 'Resume Creation' : 'Create Project'}
        </button>
        {#if busy}<span class="muted">Working…</span>{/if}
      </div>
    {/if}
  {:else if error}
    <div class="error" role="alert">{error}</div>
  {:else}
    <div class="muted">Loading…</div>
  {/if}
</Modal>
