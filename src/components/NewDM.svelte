<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import type { Person } from '../lib/tools'
  import Modal from './Modal.svelte'
  let people = $state<Person[]>([]), selected = $state<string[]>([])
  let loading=$state(false), busy=$state(false), error=$state<string|null>(null)
  async function load() {loading=true;error=null
    try {people=(await api.people()).members.filter(p=>p.pubkey!==hive.signing.pubkey)}
    catch(e){error=errorMessage(e)}finally{loading=false}
  }
  async function open() {if(busy)return;busy=true;hive.modalBusy=true;error=null
    try {const id=await api.dmOpen(selected);await hive.refresh();hive.modal={kind:'composer',channelId:id,rootId:null,isDm:true}}
    catch(e){error=errorMessage(e)}finally{busy=false;hive.modalBusy=false}
  }
  onMount(()=>{void load()})
</script>
<Modal title="New DM" {busy} onclose={()=>hive.modal=null}>
  <p class="muted">Choose up to eight people. An existing conversation with the same people will reopen.</p>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if loading}<p>Loading people…</p>{/if}
  {#each people as person (person.pubkey)}
    <label class="row person"><input type="checkbox" value={person.pubkey} bind:group={selected} disabled={busy || (!selected.includes(person.pubkey)&&selected.length>=8)} />{person.label??person.pubkey.slice(0,12)}</label>
  {/each}
  <div class="row"><button class="btn" onclick={load} disabled={busy||loading}>Refresh people</button>
  <button class="btn primary" onclick={open} disabled={busy||loading||selected.length===0||selected.length>8}>{busy?'Opening…':'Open DM'}</button></div>
</Modal>
<style>.person {padding:10px 0}</style>
