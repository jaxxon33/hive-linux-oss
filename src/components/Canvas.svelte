<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { formatUpdatedAt } from '../lib/dates'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import Modal from './Modal.svelte'
  let {channelId}: {channelId:string} = $props()
  let content = $state<string|null>(null), updated = $state<string|null>(null)
  let loading = $state(false), error = $state<string|null>(null)
  const updatedLabel = $derived(formatUpdatedAt(updated, hive.now))
  async function load() { loading=true; error=null; content=null; updated=null
    try { const result=await api.canvas(channelId); content=result.content; updated=result.updatedAt }
    catch(e) {error=errorMessage(e)} finally {loading=false}
  }
  onMount(() => {void load()})
</script>
<Modal title="Project canvas" onclose={() => hive.modal=null}>
  <button type="button" class="btn" onclick={load} disabled={loading}>Refresh</button>
  {#if error}<p class="error" role="alert">{error}</p>{:else if loading}<p>Loading…</p>
  {:else if content === null}<p class="muted">No canvas set for this project.</p>
  {:else}<div class="canvas" data-testid="project-canvas">{content}</div>{#if updatedLabel}<p class="muted small" data-testid="project-canvas-updated" title={updated ?? undefined}>Updated {updatedLabel}</p>{/if}{/if}
</Modal>
<style>.canvas {white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;padding-top:16px;line-height:1.5}</style>
