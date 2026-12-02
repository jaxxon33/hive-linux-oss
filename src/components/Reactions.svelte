<script lang="ts">
  import { hive } from '../lib/store.svelte'
  import { reactionGroups,type ReactionSnapshot } from '../lib/tools'
  import type { ThreadEvent } from '../lib/types'
  let {event,snapshot}:{event:ThreadEvent;snapshot:ReactionSnapshot}=$props()
  const groups=$derived(reactionGroups(snapshot.items,event.id,hive.signing.pubkey))
</script>
{#if groups.length}
  <div class="reaction-row" aria-label="Message reactions">
    {#each groups as group(group.emoji)}
      <span class="reaction" class:selected={group.mine} aria-label={`${group.emoji} · ${group.count} reactions${group.mine?' · your reaction':''}`}>{group.emoji} {group.count}</span>
    {/each}
  </div>
{/if}
<style>.reaction-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}.reaction{border:1px solid var(--border);border-radius:12px;background:transparent;color:inherit;padding:4px 9px}.reaction.selected{border-color:var(--accent,#49c2c5);background:#49c2c522}</style>
