<script lang="ts">
  // Hands-free Hive: hears what needs the owner, and settles, snoozes and
  // replies by voice. Android only, like the iPhone app's Talk screen.
  import { onDestroy, onMount } from 'svelte'
  import { hive } from '../lib/store.svelte'
  import { voice } from '../lib/voice/audio'
  import { Talk } from '../lib/voice/talk.svelte'
  import Modal from './Modal.svelte'

  const talk = new Talk((rootId) => {
    hive.modal = null
    hive.openThread({ rootId })
  })
  onMount(() => void talk.start())
  onDestroy(() => talk.stop())
</script>

<Modal title="Talk" onclose={() => (hive.modal = null)}>
  <div class="talk">
    <div class="status" role="status" data-testid="voice-status">{talk.status}</div>
    {#if talk.line}<div class="line" data-testid="voice-line">{talk.line}</div>{/if}
    {#if talk.heard}<div class="muted" data-testid="voice-heard">You said: {talk.heard}</div>{/if}
    {#if talk.problem === 'denied'}
      <button class="btn" data-testid="voice-settings" onclick={() => voice()?.openSettings()}>Open Phone Settings</button>
    {/if}
    {#if talk.active}
      <button class="btn primary big" data-testid="voice-stop" onclick={() => talk.stop()}>Stop</button>
    {:else}
      <button class="btn primary big" data-testid="voice-restart" onclick={() => talk.start()}>Talk again</button>
    {/if}
    <div class="muted small">Your speech becomes text on this phone. The recording is not sent anywhere.</div>
  </div>
</Modal>

<style>
  .talk { display: grid; gap: 18px; justify-items: center; align-content: center; text-align: center; min-height: 55vh; }
  .status { font-size: 32px; font-weight: 700; line-height: 1.2; }
  .line { font-size: 19px; overflow-wrap: anywhere; }
  .big { font-size: 20px; padding: 14px 36px; }
</style>
