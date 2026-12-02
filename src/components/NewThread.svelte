<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { channelTitle } from '../lib/triage'
  import Modal from './Modal.svelte'
</script>

<Modal title="Choose a Project" onclose={() => (hive.modal = null)}>
  <div class="row">
    <button class="btn" onclick={() => (hive.modal = { kind: 'newProject' })}    >New Project</button>
    <button class="btn" onclick={() => (hive.modal = {kind: 'newDM'})}>New DM</button>
  </div>
  <div style="display:grid;gap:6px">
    {#each hive.channels as c (c.channelId)}
      <button
        class="card link"
        data-testid="choose-{c.channelId}"
        onclick={() => (hive.modal = { kind: 'composer', channelId: c.channelId, rootId: null, isDm: c.channelType === 'dm' })}
      >{channelTitle(c)}</button>
    {/each}
    {#if hive.channels.length === 0}<div class="muted">No projects yet.</div>{/if}
  </div>
</Modal>
