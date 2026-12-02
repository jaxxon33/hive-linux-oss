<script lang="ts">
  import { onMount } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import type { Member } from '../lib/types'
  import type { Person } from '../lib/tools'
  import Modal from './Modal.svelte'
  let {channelId}:{channelId:string}=$props()
  let members=$state<Member[]>([]), people=$state<Person[]>([]), selected=$state('')
  let loading=$state(false),busy=$state(false),error=$state<string|null>(null),confirm=$state<Member|null>(null)
  const canEdit=$derived(members.some(m=>m.pubkey===hive.signing.pubkey&&['owner','admin'].includes(m.role)))
  const candidates=$derived(people.filter(p=>!members.some(m=>m.pubkey===p.pubkey)))
  async function load(){loading=true;error=null
    try{members=await api.members(channelId);if(hive.signing.saved)people=(await api.people()).members}
    catch(e){error=errorMessage(e)}finally{loading=false}
  }
  async function change(pubkey:string,add:boolean){if(busy)return;busy=true;hive.modalBusy=true;error=null;confirm=null
    try{members=await api.memberChange(channelId,pubkey,add);selected='';await hive.refresh()}
    catch(e){error=errorMessage(e)}finally{busy=false;hive.modalBusy=false}
  }
  onMount(()=>{void load()})
</script>
<Modal title="Project members" {busy} onclose={()=>hive.modal=null}>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if loading}<p>Loading…</p>{/if}
  {#each members as member(member.pubkey)}
    <div class="row person"><span>{member.title}</span><span class="muted small">{member.role}</span><span class="spacer"></span>
    {#if canEdit&&!['owner','admin'].includes(member.role)&&member.pubkey!==hive.signing.pubkey}<button class="btn" onclick={()=>confirm=member} disabled={busy||loading}>Remove…</button>{/if}</div>
  {/each}
  {#if confirm}<div class="card"><p>Remove {confirm.title} from this project?</p><button class="btn danger" onclick={()=>change(confirm!.pubkey,false)} disabled={busy}>Remove member</button><button class="btn" onclick={()=>confirm=null}>Cancel</button></div>{/if}
  {#if canEdit}<div class="row"><select aria-label="Person to add" bind:value={selected} disabled={busy||loading}><option value="">Choose a person</option>{#each candidates as p(p.pubkey)}<option value={p.pubkey}>{p.label??p.pubkey.slice(0,12)}</option>{/each}</select><button class="btn primary" onclick={()=>change(selected,true)} disabled={busy||loading||!selected}>Add member</button></div>
  {:else}<p class="muted">Use the project owner's or an admin's signing identity to edit members.</p>{/if}
  <button class="btn" onclick={load} disabled={busy||loading}>Refresh members</button>
</Modal>
<style>.person{padding:10px 0}</style>
