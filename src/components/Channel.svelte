<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { channelTitle } from '../lib/triage'
  import ThreadCard from './ThreadCard.svelte'

  let { channelId }: { channelId: string } = $props()

  const channel = $derived(hive.channelById(channelId))
  const threads = $derived(hive.threadsIn(channelId))
</script>

<div class="screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">{channel ? channelTitle(channel) : 'Project'}</h1>
    <span class="muted">{threads.length} open threads</span>
    <span class="spacer"></span>
    <button class="btn" onclick={() => hive.modal = {kind:'canvas',channelId}}>Canvas</button>
    {#if channel?.channelType !== 'dm'}<button class="btn" onclick={() => hive.modal = {kind:'members',channelId}}>Members</button>{/if}
    <button
      class="btn"
      onclick={() => (hive.modal = { kind: 'composer', channelId, rootId: null, isDm: channel?.channelType === 'dm' })}
    >New Thread</button>
  </div>
  {#if threads.length === 0}
    <div class="muted empty">Nothing open here. Every thread is settled or snoozed.</div>
  {/if}
  <div class="scroll threads">
    {#each threads as t (t.rootId)}<ThreadCard thread={t} />{/each}
  </div>
</div>

<style>
  .threads { display: grid; gap: 12px; align-content: start; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); padding: 4px; }
</style>
