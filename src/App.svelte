<script lang="ts">
  import { onMount } from 'svelte'
  import Channel from './components/Channel.svelte'
  import Canvas from './components/Canvas.svelte'
  import Members from './components/Members.svelte'
  import NewDM from './components/NewDM.svelte'
  import RestartAgents from './components/RestartAgents.svelte'
  import Composer from './components/Composer.svelte'
  import Desktop from './components/Desktop.svelte'
  import Filtered from './components/Filtered.svelte'
  import Jobs from './components/Jobs.svelte'
  import Home from './components/Home.svelte'
  import NewProject from './components/NewProject.svelte'
  import NewThread from './components/NewThread.svelte'
  import QuotaModal from './components/QuotaModal.svelte'
  import Search from './components/Search.svelte'
  import Settings from './components/Settings.svelte'
  import Thread from './components/Thread.svelte'
  import UndoToast from './components/UndoToast.svelte'
  import { hive } from './lib/store.svelte'

  let ready = $state(false)

  onMount(async () => {
    await hive.init()
    // First run: no server yet, so go straight to Settings.
    if (!hive.hasServer) hive.go({ name: 'settings' })
    ready = true
  })

  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  }

  // n = next, e = settle, s = snooze, r = reply, Esc = close menu, else back (like the web hive).
  function onkeydown(e: KeyboardEvent) {
    // Ctrl+Z undoes the last settle/snooze while its toast shows.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'z' && hive.undoOffer && !typing(e.target)) {
      e.preventDefault()
      hive.undo()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'Escape') {
      if (hive.modal) {
        if (!hive.modalBusy) hive.modal = null
      } else if (hive.threadHandlers?.dismiss()) {
        // Esc closed the Snooze menu; stay in the thread.
      } else if (hive.path.length > 0 && (hive.hasServer || hive.route.name !== 'settings')) {
        hive.back()
      }
      e.preventDefault()
      return
    }
    if (typing(e.target) || hive.modal) return
    const h = hive.threadHandlers
    if (e.key === 'n') {
      if (h) h.next()
      else {
        const n = hive.next(null)
        if (n) hive.openThread(n)
      }
    } else if (e.key === 'e' && h) h.settle()
    else if (e.key === 's' && h) h.snooze()
    else if (e.key === 'r' && h) {
      e.preventDefault()
      h.reply()
    }
  }

  const route = $derived(hive.route)
  const modal = $derived(hive.modal)
</script>

<svelte:window {onkeydown} />

{#if ready}
  {#key hive.connectionEpoch}
  {#if hive.switching}
    <div class="screen"><p>Switching servers…</p></div>
  {:else}
  {#if route.name === 'home'}
    <Home />
  {:else if route.name === 'quiet'}
    <Home quietOnly />
  {:else if route.name === 'channel'}
    <Channel channelId={route.channelId} />
  {:else if route.name === 'thread'}
    {#key route.rootId}<Thread rootId={route.rootId} />{/key}
  {:else if route.name === 'filtered'}
    <Filtered filter={route.filter} />
  {:else if route.name === 'jobs'}
    <Jobs />
  {:else if route.name === 'desktop'}
    <Desktop />
  {:else}
    <Settings />
  {/if}

  {#if modal?.kind === 'newThread'}
    <NewThread />
  {:else if modal?.kind === 'composer'}
    {#key `${modal.channelId}|${modal.rootId}`}
      <Composer channelId={modal.channelId} rootId={modal.rootId} initialRecipient={modal.recipient} isDm={modal.isDm} />
    {/key}
  {:else if modal?.kind === 'newDM'}
    <NewDM />
  {:else if modal?.kind === 'canvas'}
    <Canvas channelId={modal.channelId} />
  {:else if modal?.kind === 'members'}
    <Members channelId={modal.channelId} />
  {:else if modal?.kind === 'restartAgents'}
    <RestartAgents />
  {:else if modal?.kind === 'newProject'}
    <NewProject hostedAgents={modal.hostedAgents} />
  {:else if modal?.kind === 'quota'}
    <QuotaModal providerId={modal.providerId} />
  {:else if modal?.kind === 'search'}
    <Search rootId={modal.rootId} />
  {/if}
  <UndoToast />
  {/if}
  {/key}
{/if}
