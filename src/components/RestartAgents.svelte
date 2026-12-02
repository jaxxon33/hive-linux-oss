<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi,errorMessage } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import type { Agent } from '../lib/types'
  import Modal from './Modal.svelte'
  let agents=$state<Agent[]>([]),confirm=$state<Agent|null>(null),busy=$state(false),loading=$state(false)
  let error=$state<string|null>(null),notice=$state<string|null>(null)
  async function load(){loading=true;error=null;try{agents=(await api.agents()).filter(a=>a.restartable&&a.name)}catch(e){error=errorMessage(e)}finally{loading=false}}
  async function restart(){const agent=confirm;if(!agent?.name||busy)return;busy=true;hive.modalBusy=true;error=null;notice=null;confirm=null
    try{const receipt=await api.agentRestart(agent.name);if(!receipt.restarted||receipt.name!==agent.name)throw new Error('The host did not confirm the restart.');notice=`Restarted ${agent.title}.`}
    catch(e){error=errorMessage(e)}finally{busy=false;hive.modalBusy=false}
  }
  onMount(()=>{void load()})
</script>
<Modal title="Restart an agent" {busy} onclose={()=>hive.modal=null}>
  <p class="muted">Restarting interrupts that agent's active work in every channel.</p>
  {#if error}<p class="error" role="alert">{error}</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}
  {#if loading}<p>Loading agents…</p>{/if}
  {#each agents as agent(agent.pubkey)}<div class="row person"><span>{agent.title}</span><span class="spacer"></span><button class="btn" onclick={()=>confirm=agent} disabled={busy||loading||!hive.signing.saved}>Restart…</button></div>{/each}
  {#if !loading&&agents.length===0&&!error}<p class="muted">No agents are available to restart.</p>{/if}
  {#if confirm}<div class="card"><p>Restart {confirm.title}? This interrupts active work in every channel.</p><button class="btn danger" onclick={restart} disabled={busy}>Restart agent</button><button class="btn" onclick={()=>confirm=null}>Cancel</button></div>{/if}
  {#if !hive.signing.saved}<p class="muted">Save your owner signing identity in Settings to restart agents.</p>{/if}
  <button class="btn" onclick={load} disabled={busy||loading}>Refresh agents</button>
</Modal>
<style>.person{padding:10px 0}</style>
