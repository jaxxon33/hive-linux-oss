<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { lastSharedProject, rememberSharedProject } from '../lib/shared-text'
  import { channelTitle } from '../lib/triage'
  import type { TriageChannel } from '../lib/types'
  import Modal from './Modal.svelte'

  let { shared }: { shared?: string } = $props()

  // Sharing usually goes to the same project again, so that one comes first.
  const last = lastSharedProject()
  const channels = $derived(shared
    ? [...hive.channels].sort((a, b) => Number(b.channelId === last) - Number(a.channelId === last))
    : hive.channels)

  function choose(c: TriageChannel) {
    if (shared) rememberSharedProject(c.channelId)
    hive.modal = { kind: 'composer', channelId: c.channelId, rootId: null, isDm: c.channelType === 'dm', shared }
  }
</script>

<Modal title="Choose a Project" onclose={() => (hive.modal = null)}>
  {#if shared}
    <div class="card" data-testid="shared-text" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:30vh;overflow:auto">{shared}</div>
  {:else}
    <div class="row">
      <button class="btn" onclick={() => (hive.modal = { kind: 'newProject' })}    >New Project</button>
      <button class="btn" onclick={() => (hive.modal = {kind: 'newDM'})}>New DM</button>
    </div>
  {/if}
  <div style="display:grid;gap:6px">
    {#each channels as c (c.channelId)}
      <button
        class="card link"
        data-testid="choose-{c.channelId}"
        onclick={() => choose(c)}
      >{channelTitle(c)}{#if shared && c.channelId === last}<span class="muted small">{' · last used'}</span>{/if}</button>
    {/each}
    {#if hive.channels.length === 0}<div class="muted">No projects yet.</div>{/if}
  </div>
</Modal>
