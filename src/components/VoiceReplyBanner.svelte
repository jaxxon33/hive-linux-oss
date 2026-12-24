<script lang="ts">
  // Along the bottom of the screen while Hive waits for, or reads, an agent's reply.
  import { onDestroy } from 'svelte'
  import { hive } from '../lib/store.svelte'
  import { replies } from '../lib/voice/replies.svelte'

  onDestroy(() => replies.stop())

  const state = $derived(replies.state)
  const title = $derived.by(() => {
    switch (state.is) {
      case 'idle': return ''
      case 'waiting': return `Waiting for ${state.names}…`
      case 'progress': return `${state.reply.name} is working on it`
      case 'speaking': return `${state.reply.name} says…`
      default: return `${state.reply.name} replied`
    }
  })

  function reply() {
    const { watch } = replies
    if (!watch || !('reply' in state)) return
    replies.stopSpeaking()
    // A reply is only ever sent from its own thread.
    if (hive.screenRoot !== watch.rootId) hive.openThread({ rootId: watch.rootId })
    hive.modal = { kind: 'composer', channelId: watch.channelId, rootId: watch.rootId, recipient: state.reply.pubkey, dictate: true }
  }
</script>

{#if state.is !== 'idle'}
  <div class="voice-banner" role="region" aria-label="Voice reply" data-testid="voice-reply-banner">
    <div class="what" role="status">{title}{#if replies.mute}<div class="error small">This phone can't read aloud. Check text-to-speech in the phone's settings.</div>{/if}</div>
    {#if state.is === 'speaking'}
      <button class="btn" data-testid="voice-reply-stop" onclick={() => replies.stopSpeaking()}>Stop</button>
    {:else if state.is === 'ready' || state.is === 'progress'}
      <button class="btn primary" data-testid="voice-reply-play" onclick={() => replies.play()}>Play</button>
    {:else if state.is === 'spoke'}
      {#if state.rest}<button class="btn" data-testid="voice-reply-more" onclick={() => replies.more()}>More</button>{/if}
      {#if replies.fromWatch}
        <button class="btn primary" data-testid="voice-reply-reply" onclick={reply}>Reply</button>
      {:else}
        <button class="btn" data-testid="voice-reply-again" onclick={() => replies.play()}>Again</button>
      {/if}
    {/if}
    <button class="btn icon" aria-label="Close" data-testid="voice-reply-close" onclick={() => replies.stop()}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
    </button>
  </div>
{/if}

<style>
  /* In the page's flow, so it never covers the thread's buttons. */
  .voice-banner {
    flex: none; display: flex; align-items: center; gap: 8px; margin: 0 10px 10px; padding: 8px 8px 8px 14px;
    background: var(--elevated); border: 1px solid var(--border); border-radius: 14px;
  }
  .what { flex: 1; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
</style>
