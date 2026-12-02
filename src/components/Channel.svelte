<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { channelTitle, threadBadge } from '../lib/triage'
  import { threadTone, toneFill, toneLabel, toneInk } from '../lib/tone'
  import { parse } from '../lib/dates'
  import Hex, { type HexItem } from './Hex.svelte'

  let { channelId }: { channelId: string } = $props()

  const channel = $derived(hive.channelById(channelId))
  const threads = $derived(hive.threadsIn(channelId))
  const items = $derived<HexItem[]>(
    threads.map((t) => {
      const tone = threadTone(t.status, hive.isFresh(t), t.reportKind, (parse(t.followUp) ?? Infinity) <= hive.now)
      return {
        key: t.rootId,
        working: hive.working({ rootId: t.rootId }),
        title: t.title ?? t.rootSnippet,
        sub: threadBadge(t, hive.now),
        fill: toneFill(tone),
        ink: toneInk(tone),
        label: `${t.title ?? t.rootSnippet} (${toneLabel(tone)})`,
        onclick: () => hive.go({ name: 'thread', rootId: t.rootId }),
        flow: true,
      }
    }),
  )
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
  <Hex {items} baseCell={190} />
</div>
