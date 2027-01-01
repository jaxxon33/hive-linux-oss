<script lang="ts">
  import { trace } from './lib/thread-trace'
  import { onMount } from 'svelte'
  import Channel from './components/Channel.svelte'
  import Canvas from './components/Canvas.svelte'
  import Members from './components/Members.svelte'
  import NewDM from './components/NewDM.svelte'
  import RestartAgents from './components/RestartAgents.svelte'
  import Composer from './components/Composer.svelte'
  import Desktop from './components/Desktop.svelte'
  import Displays from './components/Displays.svelte'
  import ShowOnTv from './components/ShowOnTv.svelte'
  import Talk from './components/Talk.svelte'
  import Filtered from './components/Filtered.svelte'
  import Jobs from './components/Jobs.svelte'
  import Deck from './components/Deck.svelte'
  import Home from './components/Home.svelte'
  import Projects from './components/Projects.svelte'
  import NewProject from './components/NewProject.svelte'
  import NewThread from './components/NewThread.svelte'
  import QuotaModal from './components/QuotaModal.svelte'
  import Search from './components/Search.svelte'
  import Settings from './components/Settings.svelte'
  import Thread from './components/Thread.svelte'
  import UndoToast from './components/UndoToast.svelte'
  import VoiceReplyBanner from './components/VoiceReplyBanner.svelte'
  import { hive } from './lib/store.svelte'
  import { api } from './lib/api'
  import { linkedChannel, linkedMember, parseNewThreadLink } from './lib/new-thread-link'
  import { web } from './lib/platform'
  import { sharedText } from './lib/shared-text'
  import { phone } from './lib/phone'
  import { voice } from './lib/voice/audio'
  import { followHistory, linkedThread } from './lib/web/history'

  let ready = $state(false)

  onMount(async () => {
    await hive.init()
    // First run or unclaimed server: stay in Settings until setup completes.
    if (hive.needsSetup) hive.path = [{ name: 'settings' }]
    // On the web: a TV's pairing link, or a link to one thread.
    const linked = web ? linkedThread(location.hash) : null
    if (!hive.needsSetup) {
      if (web && new URLSearchParams(location.search).has('pair')) hive.go({ name: 'settings' })
      else if (linked) hive.openThread({ rootId: linked })
    }
    ready = true
    ;(window as unknown as { __hiveOpenThread?: typeof openFromNotification }).__hiveOpenThread = openFromNotification
    ;(window as unknown as { __hiveNewThread?: typeof openNewThreadLink }).__hiveNewThread = openNewThreadLink
    ;(window as unknown as { __hiveShare?: typeof share }).__hiveShare = share
  })

  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  }

  // Enter on a focused button or link activates that control. The deck's
  // Enter shortcut only opens the thread when nothing else has focus.
  function control(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    return !!el && (el.tagName === 'BUTTON' || el.tagName === 'A' || !!el.closest('button, a'))
  }

  /** Esc and Android's back gesture: close a dialog or menu, else go up one level.
   *  False when there is nowhere to go, so Android can leave the app. */
  function goBackOneLevel(): boolean {
    if (hive.modal) {
      if (!hive.modalBusy) hive.modal = null
      return true
    }
    // Closing the Snooze menu stays in the thread.
    if (hive.threadHandlers?.dismiss()) return true
    // Closing the deck's Snooze choices keeps the card.
    if (hive.deckHandlers?.dismiss()) return true
    if (hive.path.length > 0 && (!hive.needsSetup || hive.route.name !== 'settings')) {
      hive.back()
      return true
    }
    return false
  }

  // MainActivity.kt calls this for the system back button and gesture.
  ;(window as unknown as { __hiveBack?: () => boolean }).__hiveBack = goBackOneLevel

  // MainActivity.kt calls this when a notification is tapped. Set only once
  // the app has loaded, so a cold start waits for the first triage load.
  function openFromNotification(rootId: string, channelId: string | null): boolean {
    if (hive.needsSetup) return true
    hive.modal = null
    trace.record('notification', rootId)
    hive.openThread({ rootId, channelId: channelId ?? undefined })
    return true
  }

  // MainActivity.kt calls this for a hive2://new-thread link from another app.
  // False means "not yet" (projects still loading, or a message is being sent),
  // so it asks again for a few seconds.
  function openNewThreadLink(link: string): boolean {
    const request = parseNewThreadLink(link)
    if (!request || hive.needsSetup) return true
    if (!hive.payload || hive.modalBusy) return false
    const channel = linkedChannel(request.channel, hive.channels)
    if (channel) void composeFor(channel.channelId, request.agent)
    return true
  }

  async function composeFor(channelId: string, agent: string | null) {
    const epoch = hive.connectionEpoch
    const [members, agents] = agent
      ? await Promise.all([api.members(channelId).catch(() => []), api.agents().catch(() => [])])
      : [[], []]
    // The server changed, or a send started, while the names loaded.
    if (epoch !== hive.connectionEpoch || hive.modalBusy || hive.needsSetup) return
    hive.modal = { kind: 'composer', channelId, rootId: null, recipient: linkedMember(agent, members, agents) ?? undefined }
  }

  /** Text another Android app shared. Waits for the live inbox, which says which projects there are. */
  let shared = $state<string | null>(null)

  // MainActivity.kt calls this for "Share to Hive".
  function share(text: string, subject: string | null): boolean {
    shared = sharedText(text, subject) || null
    return true
  }

  $effect(() => {
    if (!shared || hive.needsSetup || !hive.payload || hive.inboxSavedAt !== null || hive.switching || hive.modalBusy) return
    hive.modal = { kind: 'newThread', shared }
    shared = null
  })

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
      goBackOneLevel()
      e.preventDefault()
      return
    }
    if (typing(e.target) || hive.modal || hive.needsSetup) return
    const h = hive.threadHandlers
    if (e.key === 'n') {
      if (h) h.next()
      else if (hive.route.name !== 'deck') hive.openDeck()
    } else if (e.key === 'e' && h) h.settle()
    else if (e.key === 's' && h) h.snooze()
    else if (e.key === 'r' && h) {
      e.preventDefault()
      h.reply()
    } else if (hive.route.name === 'deck' && hive.deckHandlers && !hive.deckHandlers.snoozeOpen) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); hive.deckHandlers.skip() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); hive.deckHandlers.snooze() }
      else if (e.key === 'Enter' && !e.defaultPrevented && !control(e.target)) {
        e.preventDefault()
        hive.deckHandlers.open()
      }
    }
  }

  // The browser's Back button walks the same levels as Esc.
  const syncHistory = web
    ? followHistory({
        back: goBackOneLevel,
        openThread: (rootId) => { if (hive.needsSetup) return; hive.modal = null; hive.openThread({ rootId }) },
        now: () => ({ deeper: hive.path.length > 0 || !!hive.modal, rootId: hive.screenRoot }),
      })
    : null
  // Signed out on the web: the sign-in is in Settings. Once each time, so Back still works.
  let sentToSignIn = false
  $effect(() => {
    if (!web || !ready) return
    syncHistory?.()
    if (!hive.refused && hive.payload) sentToSignIn = false
    if (hive.refused && !sentToSignIn) {
      sentToSignIn = true
      if (hive.route.name !== 'settings') hive.go({ name: 'settings' })
    }
  })

  const route = $derived(hive.route)
  const modal = $derived(hive.modal)
  $effect(() => {
    trace.record('route', hive.screenRoot)
    phone()?.setViewing(hive.screenRoot ?? '')
  })
</script>

<svelte:window {onkeydown} />

{#if ready}
  {#key hive.connectionEpoch}
  {#if hive.switching}
    <div class="screen"><p>Switching servers…</p></div>
  {:else}
  {#if hive.needsSetup || route.name === 'settings'}
    <Settings />
  {:else if route.name === 'home'}
    <Home />
  {:else if route.name === 'quiet'}
    <Projects quietOnly />
  {:else if route.name === 'projects'}
    <Projects />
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
  {:else if route.name === 'displays'}
    <Displays />
  {:else if route.name === 'deck'}
    <Deck />
  {/if}

  {#if voice()}<VoiceReplyBanner />{/if}

  {#if modal?.kind === 'newThread'}
    <NewThread shared={modal.shared} />
  {:else if modal?.kind === 'composer'}
    {#key `${modal.channelId}|${modal.rootId}|${modal.recipient}`}
      <Composer channelId={modal.channelId} rootId={modal.rootId} initialRecipient={modal.recipient} isDm={modal.isDm} shared={modal.shared} dictate={modal.dictate} />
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
  {:else if modal?.kind === 'tv'}
    <ShowOnTv rootId={modal.rootId} items={modal.items} />
  {:else if modal?.kind === 'talk'}
    <Talk />
  {:else if modal?.kind === 'search'}
    <Search rootId={modal.rootId} />
  {/if}
  <UndoToast />
  {/if}
  {/key}
{/if}
