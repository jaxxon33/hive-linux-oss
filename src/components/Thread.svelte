<script lang="ts">
  import { trace } from '../lib/thread-trace'
  import { onMount, tick, untrack } from 'svelte'
  import { api as serverApi, errorMessage } from '../lib/api'
  import {
    ThreadReadingProgress,
    loadLastRead,
    newerBelowFor,
    offerJumpToLatest,
    openPosition,
    saveLastRead,
    settleItem,
    settleState,
    visibleBottoms,
  } from '../lib/reading'
  import { hive } from '../lib/store.svelte'
  import { feedback } from '../lib/feedback.svelte'
  import { trackSend } from '../lib/phone'
  import { toneFill } from '../lib/tone'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import { SNOOZE_PRESETS, canWake, channelTitle, localInputValue, snoozeTimeSuggestion, snoozeUntilIso, threadStatusLine } from '../lib/triage'
  import type { Member, ThreadEvent, ThreadRead, TriageThread } from '../lib/types'
  import { isOwner, itemKey, latestReply, threadItemsFromRead, type ProgressCard as ProgressCardData } from '../lib/progress'
  import { approvalReply, type ApprovalDecision } from '../lib/approvals'
  import { answersOnTap, choiceReplyText, choiceSummary, choicesComplete, eventChoices, offersQuickReply, quickReplyAnswered, togglePick, type ChoiceQuestion } from '../lib/quick-replies'
  import { proposalDraft, proposalProblem, proposalRoutineId, receiptNote, type RoutineProposal } from '../lib/routineProposal'
  import Reactions from './Reactions.svelte'
  import type { ReactionSnapshot } from '../lib/tools'
  import AgentTile from './AgentTile.svelte'
  import Message from './Message.svelte'
  import ProgressCard from './ProgressCard.svelte'
  import { recipientCounts, sortRecipients } from '../lib/recipient-order'

  let { rootId }: { rootId: string } = $props()

  const thread = $derived(hive.threadById(rootId))

  let reactions = $state<ReactionSnapshot>({items:[],truncated:false})
  let reactionError = $state<string|null>(null)
  let read = $state<ThreadRead | null>(null)
  let loadError = $state<string | null>(null)
  let members = $state<Member[]>([])
  /** Every member's display name by key, the owner included. */
  let memberLabels = $state<Map<string, string>>(new Map())
  let membersError = $state<string | null>(null)
  let mediaHost = $state<string | null>(null)
  let scroller: HTMLElement | undefined = $state()
  let width = $state(1000)
  let showSnooze = $state(false)
  // "Set time…" in the Snooze menu reveals a date and time picker (2026-10-17).
  let pickTime = $state(false)
  let snoozeAt = $state('')
  $effect(() => {
    if (!showSnooze) pickTime = false
    else if (!thread || !hive.canTriage || canWake(thread.status)) {
      showSnooze = false
      pickTime = false
    }
  })
  let busy = $state(false)
  let acceptError = $state<string | null>(null)
  /** Signed answers from an earlier visit that were never confirmed, by question id. */
  let savedAnswers = $state<Record<string, string>>({})
  type QuickSelection = { event: ThreadEvent; text: string; summary: string; owner: string; channelId: string; rootId: string }
  let quickPending = $state.raw<QuickSelection | null>(null)
  let quickSending = $state(false)
  let quickDelivered = $state<Record<string, boolean>>({})
  let quickFailures = $state<Record<string, { selection: QuickSelection; message: string }>>({})
  let quickTimer: ReturnType<typeof setTimeout> | undefined
  let quickNudge: ReturnType<typeof trackSend> | undefined
  // Picks per message, one list per question, until Send (or a single tap).
  let quickPicks = $state<Record<string, string[][]>>({})

  let progress = new ThreadReadingProgress()
  let reachedTick = $state(0)
  let loadedRoot = ''
  let loadedKey = ''
  /** The thread that has already scrolled to its opening position. */
  let openedRoot = ''
  let highlightId = $state<string | null>(null)
  // Set when "Jump to latest" should scroll to the newest once its page loads.
  let pendingJump = $state(false)
  let jumpReloadTick = $state(0)

  const compact = $derived(width < 860)
  // The same width as the phone layout in app.css.
  const narrow = $derived(width <= 600)

  // Load the thread, and again whenever its newest event changes.
  $effect(() => {
    const root = rootId
    const focus = hive.focusRequest?.rootId === root ? hive.focusRequest.eventId : null
    void thread?.lastId
    void jumpReloadTick
    const loadKey = `${root}|${focus ?? ''}`
    let cancelled = false
    untrack(() => {
      if (loadedRoot !== root) {
        undoQuickReply()
        pendingJump = false
        loadedRoot = root
      }
      if (loadedKey !== loadKey) {
        read = null
        progress = new ThreadReadingProgress()
        loadedKey = loadKey
        reachedTick++
      }
      loadError = null
      highlightId = focus
    })
    const pending = focus ? api.thread(root, focus) : api.thread(root)
    pending
      .then((r) => {
        if (cancelled) return
        read = r
        if (pendingJump) {
          if (r.events.length === 0 || focus !== null || r.anchored === true) return
          pendingJump = false
          openedRoot = loadedRoot
          void tick().then(() => {
            scroller?.scrollTo({ top: scroller.scrollHeight })
            measure()
          })
        }
      })
      .catch((e) => {
        if (!cancelled) {
          pendingJump = false
          loadError = errorMessage(e)
        }
      })
    return () => {
      cancelled = true
    }
  })

  $effect(() => {
    const id = highlightId
    void read
    if (!id) return
    void tick().then(() => {
      scroller?.querySelector(`[data-event="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' })
    })
  })

  // Who can be messaged in this project.
  $effect(() => {
    const channelId = thread?.channelId
    if (!channelId) return
    membersError = null
    api
      .members(channelId)
      .then((m) => {
        memberLabels = new Map(m.flatMap((x) => (x.label ? [[x.pubkey.toLowerCase(), x.label] as const] : [])))
        members = sortRecipients(m.filter((x) => x.role !== 'owner'), recipientCounts(hive.agentTiles?.uses))
      })
      .catch(() => (membersError = 'Recipients unavailable. Open Reply to try again.'))
  })

  onMount(() => {
    let alive=true
    const refresh=async()=>{if(document.hidden)return;try{const next=await api.reactions(rootId);if(alive){reactions=next;reactionError=null}}catch(e){if(alive)reactionError=errorMessage(e)}}
    void refresh(); const timer=setInterval(()=>void refresh(),15000)
    const visible=()=>{if(document.hidden)undoQuickReply('left');else void refresh()};document.addEventListener('visibilitychange',visible)
    void hive.chatConfig().then((c) => (mediaHost = c?.mediaHost ?? null))
    return()=>{alive=false;clearInterval(timer);undoQuickReply();document.removeEventListener('visibilitychange',visible)}
  })

  // ---- reading progress: a message is reached once its bottom is in view ----
  function measure() {
    if (!scroller) return
    const top = scroller.getBoundingClientRect().top
    const bottoms: Record<string, number> = {}
    for (const el of scroller.querySelectorAll<HTMLElement>('[data-event]')) {
      bottoms[el.dataset.event!] = el.getBoundingClientRect().bottom - top
    }
    progress.reach(visibleBottoms(bottoms, scroller.clientHeight))
    reachedTick++
    // Messages seen before the opening scroll would otherwise count as read.
    const ids = events.map((e) => e.id)
    const furthest = progress.furthest(ids)
    // A search hit (focused or server-anchored) parks the viewport on an old
    // region; do not let it move the bookmark, including mid-reload.
    const focused = highlightId !== null || read?.anchored === true || pendingJump
    if (openedRoot === loadedRoot && read && furthest && !focused) saveLastRead(loadedRoot, ids, furthest)
  }

  // Open at the first unread message; later refreshes keep the reader where it is.
  $effect(() => {
    if (!read || loadedRoot !== rootId) return
    untrack(() => {
      if (openedRoot === loadedRoot) return
      openedRoot = loadedRoot
      // Search hits have their own position.
      if (highlightId) return
      const ids = events.map((e) => e.id)
      const own = new Set(events.filter((e) => isOwner(e, read?.ownerPubkey)).map((e) => e.id))
      const target = openPosition(ids, loadLastRead(loadedRoot), own)
      if (!target) return
      // A message inside a progress card scrolls via its card.
      const item = items.find((i) => (i.kind === 'message' ? i.event.id === target : i.card.replies.some((r) => r.id === target)))
      const selector = item?.kind === 'card' ? `[data-testid="progress-${CSS.escape(latestReply(item.card).id)}"]` : `[data-event="${CSS.escape(target)}"]`
      void tick().then(() => scroller?.querySelector(selector)?.scrollIntoView({ block: 'start' }))
    })
  })

  $effect(() => {
    void read
    void tick().then(measure)
  })

  const events = $derived(read?.events ?? [])
  // Search results show the plain thread so the hit is never folded into a card.
  const items = $derived(highlightId ? events.map((event) => ({ kind: 'message' as const, event })) : threadItemsFromRead(read))

  // Re-measure when the viewport or any message changes size (screenshots load late).
  $effect(() => {
    void events.length
    if (!scroller) return
    const observer = new ResizeObserver(() => measure())
    observer.observe(scroller)
    for (const child of scroller.children) observer.observe(child)
    return () => observer.disconnect()
  })

  const newerBelow = $derived.by(() => {
    void reachedTick
    if (!thread) return null
    return newerBelowFor(progress, thread.lastId, events.map((e) => e.id), loadError !== null)
  })
  const settle = $derived(settleState(newerBelow))
  const showJump = $derived.by(() => {
    void reachedTick
    if (!thread || !read || loadError !== null || pendingJump) return false
    return offerJumpToLatest(newerBelow, highlightId !== null || read.anchored === true)
  })
  // Jump to latest leaves the search-hit view and scrolls to the newest message;
  // Settle stays locked until the reader has actually seen it (settleState/newerBelow).
  function jumpToLatest() {
    // If the newest page is already loaded (e.g. no focus or anchor active),
    // scrolling the current view is enough. Otherwise drop the search-hit focus
    // so the un-anchored newest page reloads and scrolls to the bottom on arrival.
    // Either way Settle stays locked until the reader has actually reached the
    // newest message (measure()/settleState).
    if (read && !highlightId && !read.anchored) {
      void tick().then(() => {
        scroller?.scrollTo({ top: scroller.scrollHeight })
        measure()
      })
      return
    }
    pendingJump = true
    highlightId = null
    if (hive.focusRequest?.rootId === rootId) {
      hive.focusRequest = null
    } else {
      jumpReloadTick++
    }
  }
  // The owner's display name, from the project's members or the owner's own posts.
  const ownerName = $derived.by(() => {
    const owner = read?.ownerPubkey
    if (!owner) return null
    return memberLabels.get(owner.toLowerCase()) ?? events.find((e) => isOwner(e, owner))?.label ?? null
  })
  const mentionNames = $derived([
    ...(ownerName ? [ownerName] : []),
    ...events.map((e) => e.label),
    ...(hive.payload?.channels ?? []).filter((c) => c.channelType === 'dm').map((c) => c.channelName),
  ])

  // ---- actions ----
  async function performAndAdvance(work: (current: TriageThread) => Promise<boolean>) {
    if (!thread || busy) return
    busy = true
    // Keep the original thread even if the refresh removes it from the inbox.
    const current = thread
    const canAdvance = hive.captureAdvance()
    const ok = await work(current)
    busy = false
    if (!ok) return
    if (canAdvance() && hive.screenRoot === current.rootId) hive.goNextFrom(current)
    else trace.record('superseded', current.rootId, hive.screenRoot)
  }

  async function doSettle() {
    if (!settle.canSettle || !hive.canTriage) return
    await performAndAdvance(current => hive.settleThread(current, settleItem(current, events)))
  }

  function dismissSnooze() {
    showSnooze = false
    pickTime = false
  }

  function toggleSnooze() {
    if (!thread || !hive.canTriage || canWake(thread.status)) return
    showSnooze = !showSnooze
  }

  async function doSnooze(preset: string) {
    dismissSnooze()
    await performAndAdvance(current => hive.snoozeThread(current, preset))
  }

  function openTimePicker() {
    snoozeAt = snoozeTimeSuggestion()
    pickTime = true
  }

  async function doSnoozeUntil() {
    const until = snoozeUntilIso(snoozeAt)
    if (!until) return
    dismissSnooze()
    await performAndAdvance(current => hive.snoozeThreadUntil(current, until))
  }

  async function doWake() {
    if (!busy && hive.canTriage) {
      busy = true
      await hive.wakeThread(rootId)
      busy = false
    }
  }

  function doNext() {
    hive.goNextFrom(thread ?? null)
  }

  async function accept() {
    if (!thread?.proposal || busy || !hive.canTriage) return
    busy = true
    acceptError = null
    try {
      const reply = await api.triageAction({ action: 'accept', items: [{ rootId: thread.rootId, proposalId: thread.proposal.id }] })
      const wasRefused = ((reply?.refused as string[] | undefined) ?? []).includes(thread.rootId)
      if (!wasRefused) {
        feedback.play('settled')
        hive.offerUndo('Settled', thread.rootId)
      } else {
        feedback.play('failed')
      }
    } catch (e) {
      acceptError = errorMessage(e)
      feedback.play('failed')
    }
    await hive.refresh()
    busy = false
  }

  onMount(() => { trace.record('visible', rootId) })

  $effect(() => {
    const channelId = thread?.channelId
    void read
    if (channelId) void loadSavedAnswers(channelId)
  })
  async function loadSavedAnswers(channelId: string) {
    savedAnswers = (await api.pendingAnswers(channelId, rootId).catch(() => null)) ?? {}
  }

  function checkThread(target: string) {
    if (!trace.allows(target, hive.screenRoot, 'submit')) {
      throw new Error('The thread changed. Reopen the original thread.')
    }
  }

  function reply(recipient?: string) {
    if (!thread) return
    hive.modal = {
      kind: 'composer',
      channelId: thread.channelId,
      rootId: thread.rootId,
      recipient,
      isDm: thread.channelType === 'dm',
    }
  }

  // Approval cards (2026-11-17): the tap posts the owner's signed reply tied
  // to the request event itself; the agent acts only on that reply.
  async function decideApproval(card: ProgressCardData, decision: ApprovalDecision, note?: string) {
    if (!thread) return
    const last = latestReply(card)
    const action = card.approval?.action ?? null
    if (!action) return
    const recipient = last.pubkey
    if (!recipient) throw new Error('Cannot identify the agent to notify.')
    feedback.play('choiceTap')
    const proposal = decision === 'approved' ? (card.approval?.routine ?? null) : null
    const nudge = trackSend('approval', thread.rootId)
    nudge.sending()
    try {
      checkThread(thread.rootId)
      if (proposal) {
        // The routine first, then the reply with its receipt, in one Rust call on one connection.
        await createProposedRoutine(proposal, card.agent, action, last.id, recipient, thread.channelId, thread.rootId)
        feedback.noteLocalSend(thread.rootId)
      } else {
        const outcome = await api.sendMessage(thread.channelId, thread.rootId, approvalReply(card.agent, decision, action, note), [recipient], last.id)
        feedback.noteLocalSend(thread.rootId, outcome.eventId)
      }
      nudge.ended()
      trace.record('sent', rootId)
      feedback.play('sent')
    } catch (e) {
      nudge.failed()
      feedback.play('failed')
      throw e
    }
    await hive.refresh()
  }

  function quickOwner(event: ThreadEvent): string | null {
    const owner = read?.ownerPubkey
    if (!thread || !owner || !hive.signing.saved || hive.signing.pubkey !== owner ||
        !event.pubkey || owner === event.pubkey || !offersQuickReply(event)) return null
    return members.some(member => member.pubkey === event.pubkey && member.role === 'bot') ? owner : null
  }

  function answered(event: ThreadEvent): boolean {
    return !!quickDelivered[event.id] || quickReplyAnswered(event)
  }

  function sendChoices(event: ThreadEvent, questions: ChoiceQuestion[], picks: string[][]) {
    const owner = quickOwner(event)
    if (thread && owner && !answered(event) && choicesComplete(questions, picks)) {
      scheduleQuickReply({ event, text: choiceReplyText(event.label, questions, picks),
        summary: choiceSummary(questions, picks), owner, channelId: thread.channelId, rootId })
    }
  }

  function pickChoice(event: ThreadEvent, questions: ChoiceQuestion[], index: number, option: string) {
    feedback.play('choiceTap')
    if (answersOnTap(questions)) return sendChoices(event, questions, [[option]])
    const picks = questions.map((_, i) => quickPicks[event.id]?.[i] ?? [])
    picks[index] = togglePick(questions[index], picks[index], option)
    quickPicks[event.id] = picks
  }

  function scheduleQuickReply(selection: QuickSelection) {
    if (quickPending || quickSending) return
    trace.record('reply', selection.rootId, hive.screenRoot)
    quickPending = selection
    const nudge = trackSend('choice', selection.rootId)
    quickNudge = nudge
    quickTimer = setTimeout(() => {
      quickPending = null
      quickTimer = undefined
      void sendQuickReply(selection, nudge)
    }, 2000)
  }

  /** `tapped`: the owner pressed Undo. `left`: the app went to the background. */
  function undoQuickReply(why?: 'tapped' | 'left') {
    if (!quickPending) return
    clearTimeout(quickTimer)
    quickTimer = undefined
    quickPending = null
    if (why === 'left') quickNudge?.left()
    else quickNudge?.ended()
    if (why === 'tapped') feedback.play('undo')
  }

  async function sendQuickReply(selection: QuickSelection, nudge: ReturnType<typeof trackSend>) {
    const { event, owner, channelId } = selection
    if (!event.pubkey || rootId !== selection.rootId || thread?.channelId !== channelId) return nudge.ended()
    nudge.sending()
    quickSending = true
    delete quickFailures[event.id]
    try {
      const latest = await api.thread(selection.rootId, event.id)
      const current = latest.events.find(candidate =>
        candidate.id === event.id && candidate.pubkey === event.pubkey && offersQuickReply(candidate))
      if (latest.ownerPubkey !== owner || !current) {
        throw new Error('This question could not be verified.')
      }
      if (!quickReplyAnswered(current)) {
        checkThread(selection.rootId)
        const outcome = await api.sendMessage(channelId, selection.rootId, selection.text, [event.pubkey], event.id)
        trace.record('sent', selection.rootId)
        feedback.noteLocalSend(selection.rootId, outcome.eventId)
        feedback.play('sent')
      }
      nudge.ended()
      quickDelivered[event.id] = true
      await hive.refresh()
    } catch (error) {
      nudge.failed()
      quickFailures[event.id] = { selection, message: errorMessage(error) }
      feedback.play('failed')
      await loadSavedAnswers(channelId)
    } finally {
      quickSending = false
    }
  }

  /** A Talk reply to a message without buttons, signed but never confirmed. */
  async function retrySavedReply(event: ThreadEvent) {
    const channelId = thread?.channelId
    if (!channelId || !event.pubkey || quickPending || quickSending) return
    quickSending = true
    try {
      checkThread(rootId)
      const { eventId } = await api.sendMessage(channelId, rootId, savedAnswers[event.id], [event.pubkey], event.id)
      feedback.noteLocalSend(rootId, eventId)
      feedback.play('sent')
      await hive.refresh()
    } catch (error) {
      hive.notice = errorMessage(error)
      feedback.play('failed')
    } finally {
      quickSending = false
      await loadSavedAnswers(channelId)
    }
  }

  // Routines from chat (2026-11-23): sign the agent's proposed routine with the
  // owner key, the same draft the Jobs form saves. The id comes from the request
  // event; Rust looks it up exactly and writes at most once, so a retry or a
  // second device never overwrites a later edit, pause or delete. The server is
  // read first and every step is refused if it changes underneath.
  async function createProposedRoutine(proposal: RoutineProposal, agentLabel: string, action: string, requestId: string,
    author: string, channelId: string, rootId: string) {
    const server = await api.getServer()
    const config = await api.chatConfig()
    const problem = proposalProblem(proposal, author, config.ownerPubkey)
    if (problem) throw new Error(problem)
    const id = proposalRoutineId(requestId)
    if (!id) throw new Error('Cannot identify this request.')
    // Agents only, in this project: a person's reply must never mark a run Answered.
    const member = (await api.members(channelId)).find((m) => m.pubkey.toLowerCase() === proposal.agentPubkey && m.label)
    if (!member) throw new Error("This agent isn't in this project.")
    let directory = new Set<string>()
    try { directory = new Set((await api.agents()).map((a) => a.pubkey.toLowerCase())) } catch { /* bot role still counts */ }
    if (member.role !== 'bot' && !directory.has(proposal.agentPubkey)) throw new Error('Only an agent can propose a routine.')
    const content = approvalReply(agentLabel, 'approved', action, receiptNote(id))
    await api.routineFromCard(server, proposalDraft(proposal, id, channelId, member.title), channelId, rootId, content, [author], requestId)
  }

  onMount(() => {
    hive.threadHandlers = {
      settle: () => void doSettle(),
      next: doNext,
      snooze: toggleSnooze,
      reply: () => reply(),
      dismiss: () => {
        if (!showSnooze) return false
        dismissSnooze()
        return true
      },
    }
    return () => {
      hive.threadHandlers = null
      hive.notice = null
    }
  })
</script>

<div class="screen" bind:clientWidth={width}>
  <!-- On a phone the header names the thread, in the colour of its state, and leaves the action bar to buttons. -->
  <div class="row" class:thread-bar={narrow} style={narrow && thread ? `--tone:${toneFill(hive.threadTone(thread))}` : undefined}>
    <button class="btn" onclick={() => hive.back()}>← <span class="wide-only">Back</span></button>
    {#if narrow && thread}
      <div class="thread-head">
        <h1 class="subject" data-testid="thread-subject">{thread.title ?? thread.rootSnippet}</h1>
        <div class="muted small" data-testid="thread-state"><span class="dot" style="background:var(--tone)"></span>{channelTitle(thread)} · {threadStatusLine(thread)}</div>
      </div>
    {/if}
    {#if thread}
      <button class="btn" onclick={()=>hive.modal={kind:'canvas',channelId:thread.channelId}}>
        <span class="wide-only">Canvas</span>
        <svg class="narrow-only" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6v18h12V7z M14 3v4h4 M9 12h6 M9 16h6" /></svg>
      </button>
    {/if}
    {#if thread && !narrow}<h1 class="title">{channelTitle(thread)}</h1>{/if}
    <span class="keys"><kbd>n</kbd> next · <kbd>e</kbd> settle · <kbd>s</kbd> snooze · <kbd>r</kbd> reply · <kbd>Esc</kbd> back</span>
    <button class="btn icon" aria-label="Search this thread" data-testid="thread-search" onclick={() => (hive.modal = { kind: 'search', rootId })}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
    </button>
  </div>
  {#if quickPending}
    <div class="row" role="status" data-testid="quick-reply-pending">
      <span>Sending {quickPending.summary} to {quickPending.event.label}…</span>
      <button class="btn" onclick={() => undoQuickReply('tapped')}>Undo</button>
    </div>
  {/if}

  <div class="thread-layout" class:compact>
    <div class="messages" bind:this={scroller} onscroll={measure} data-testid="messages">
      {#if loadError}<div class="error" role="alert">{loadError}</div>{/if}
      {#if !read && !loadError}<div class="muted">Loading…</div>{/if}
      {#if read?.anchored}<div class="muted small">Showing messages around this result.</div>
      {:else if read?.truncated}<div class="muted small">Showing the newest messages only.</div>{/if}
      {#if reactionError}<p class="muted small">Reactions unavailable: {reactionError}</p>{/if}
      {#if reactions.truncated}<p class="muted small">Showing a limited set of reactions.</p>{/if}
      {#snippet row(event: ThreadEvent)}
        {@const owner = quickOwner(event)}
        <!-- No right-click menu: the browser's own menu keeps Copy (27 Nov). -->
        <div class="relative" role="group" aria-label={owner ? `Question from ${event.label}` : undefined}>
          <Message {event} {rootId} {mentionNames} ownerPubkey={read?.ownerPubkey} {ownerName} {mediaHost} now={hive.now} highlight={event.id === highlightId} />
          {#if owner}
            {#if answered(event)}
              <span class="muted small" data-testid="quick-reply-answered-{event.id}">Answered</span>
            {:else if quickFailures[event.id]}
              <div class="buttons">
                <span class="error" role="alert">{quickFailures[event.id].message}</span>
                <button class="btn" disabled={!!quickPending || quickSending}
                  onclick={() => scheduleQuickReply(quickFailures[event.id].selection)}>Retry {quickFailures[event.id].selection.summary}</button>
                <button class="btn" disabled={!!quickPending || quickSending} onclick={() => delete quickFailures[event.id]}>Choose again</button>
              </div>
            {:else if savedAnswers[event.id]}
              <div class="buttons">
                <button class="btn" data-testid="retry-saved-answer" disabled={!!quickPending || quickSending} title={savedAnswers[event.id]}
                  onclick={() => thread && scheduleQuickReply({ event, text: savedAnswers[event.id], summary: 'your answer', owner, channelId: thread.channelId, rootId })}>Retry sending your answer</button>
              </div>
            {:else}
              {@const questions = eventChoices(event)}
              {@const picks = questions.map((_, i) => quickPicks[event.id]?.[i] ?? [])}
              <div data-testid="quick-replies-{event.id}">
                {#each questions as question, index}
                  <div role="group" aria-label={question.prompt ?? `Question ${index + 1}`}>
                    {#if (questions.length > 1 && question.prompt) || question.multiple}
                      <div class="muted small">{[questions.length > 1 ? question.prompt : null, question.multiple ? 'All that apply' : null].filter(Boolean).join(' · ')}</div>
                    {/if}
                    <div class="buttons" style="display:flex;gap:8px;flex-wrap:wrap;margin:4px 0">
                      {#each question.options as option}
                        {#if answersOnTap(questions)}
                          <button class="btn" aria-label={`${option} to ${event.label}`} disabled={!!quickPending || quickSending}
                            onclick={() => pickChoice(event, questions, index, option)}>{option}</button>
                        {:else}
                          <button class="btn" class:primary={picks[index].includes(option)} aria-pressed={picks[index].includes(option)}
                            disabled={!!quickPending || quickSending}
                            onclick={() => pickChoice(event, questions, index, option)}>{question.multiple && picks[index].includes(option) ? '✓ ' : ''}{option}</button>
                        {/if}
                      {/each}
                    </div>
                  </div>
                {/each}
                {#if !answersOnTap(questions)}
                  <button class="btn primary" data-testid="quick-reply-send-{event.id}" aria-label={`Send answers to ${event.label}`}
                    disabled={!!quickPending || quickSending || !choicesComplete(questions, picks)}
                    onclick={() => { feedback.play('choiceTap'); sendChoices(event, questions, picks) }}>Send</button>
                {/if}
              </div>
            {/if}
          {:else if savedAnswers[event.id]}
            <button class="btn" data-testid="retry-saved-reply" disabled={!!quickPending || quickSending} title={savedAnswers[event.id]}
              onclick={() => retrySavedReply(event)}>Retry sending your voice reply</button>
          {/if}
        </div>
        <Reactions {event} snapshot={reactions} />
      {/snippet}
      {#each items as item (itemKey(item))}
        {#if item.kind === 'message'}{@render row(item.event)}{:else}<ProgressCard card={item.card} {row} ownerPubkey={read?.ownerPubkey} canApprove={hive.canTriage && !!read?.ownerPubkey} ondecide={(decision, note) => decideApproval(item.card, decision, note)} />{/if}
      {/each}
    </div>

    {#if thread}
      <div class="actions">
        {#if !narrow}
          <h2 class="subject" data-testid="thread-subject">{thread.title ?? thread.rootSnippet}</h2>
          <div class="muted small">{threadStatusLine(thread)}</div>
        {/if}

        {#if thread.proposal && !thread.proposal.stale}
          <div class="small muted">Fizz suggests {thread.proposal.verdict}: {thread.proposal.reason}</div>
          {#if thread.proposal.verdict === 'settle' && thread.proposal.blocked}
            <div class="small muted">Not offered: an agent is still waiting on your answer.</div>
          {:else if thread.proposal.verdict === 'settle' && thread.status !== 'settled'}
            <div>
              <button class="btn" disabled={busy || !settle.canSettle || !hive.canTriage} onclick={accept}>Accept suggested settlement</button>
              {#if acceptError}<div class="small error">{acceptError}</div>{/if}
            </div>
          {/if}
        {/if}

        {#if showJump}
          <div class="buttons relative">
            <button class="btn" data-testid="jump-to-latest" onclick={jumpToLatest}>Jump to latest</button>
          </div>
        {/if}
        {#if !hive.canTriage}
          <div class="small muted">
            {#if hive.inboxSavedAt !== null}Settle and snooze return when the server answers.{:else}Connect this device in Settings (pair it, or save your signing identity) to settle and snooze.{/if}
          </div>
        {:else}
          <div class="buttons relative">
            {#if thread.status !== 'settled'}
              <button class="btn primary" data-testid="settle" disabled={!settle.canSettle || busy} onclick={doSettle}>
                Settle
                {#if settle.hint}<span class="hint">{settle.hint}</span>{/if}
              </button>
            {/if}
            {#if canWake(thread.status)}
              <button class="btn" data-testid="wake" onclick={doWake} disabled={busy}>Wake</button>
            {:else}
              <button type="button" class="btn" data-testid="snooze" onclick={toggleSnooze} aria-haspopup="menu" aria-expanded={showSnooze}>Snooze…</button>
            {/if}
            <button class="btn" data-testid="next" onclick={doNext}>Next</button>
            {#if showSnooze}
              <button
                type="button"
                class="snooze-dismiss"
                aria-label="Close snooze"
                data-testid="snooze-dismiss"
                onclick={dismissSnooze}
              ></button>
              <div class="menu snooze-menu" role="menu">
                {#each SNOOZE_PRESETS as preset}
                  <button type="button" role="menuitem" onclick={() => doSnooze(preset.id)}>{preset.label}</button>
                {/each}
                {#if pickTime}
                  <div class="snooze-time">
                    <!-- svelte-ignore a11y_autofocus -->
                    <input type="datetime-local" bind:value={snoozeAt} min={localInputValue(new Date())} aria-label="Snooze until" data-testid="snooze-time-picker" autofocus />
                    <div class="snooze-time-actions">
                      <button type="button" class="btn" onclick={dismissSnooze} data-testid="snooze-time-cancel">Cancel</button>
                      <button type="button" class="btn primary" onclick={doSnoozeUntil} disabled={busy || !snoozeUntilIso(snoozeAt)} data-testid="snooze-time-confirm">Snooze</button>
                    </div>
                  </div>
                {:else}
                  <button type="button" role="menuitem" onclick={openTimePicker}>Set time…</button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
        {#if !hive.canTriage}
          <div class="buttons"><button class="btn" onclick={doNext}>Next</button></div>
        {/if}

        <div class="card">
          <div class="row">
            <b>Reply</b>
            <span class="spacer"></span>
            <button class="btn" data-testid="reply" onclick={() => reply()}>Reply</button>
          </div>
          <div class="tiles">
            {#each members as m (m.pubkey)}
              <AgentTile pubkey={m.pubkey} title={m.title} testId="recipient-{m.pubkey}"
                working={hive.working({ rootId, pubkey: m.pubkey })} ring={hive.agentRing(m.pubkey)} onclick={() => reply(m.pubkey)} />
            {/each}
          </div>
          {#if membersError}<div class="small muted">{membersError}</div>{/if}
        </div>

        {#if hive.notice}<div class="small muted" role="status">{hive.notice}</div>{/if}
      </div>
    {:else if read}
      <div class="actions">
        <div class="muted small">This thread is no longer in the hive (settled).</div>
        {#if !hive.canTriage}
          <div class="small muted">
            {#if hive.inboxSavedAt !== null}Settle and snooze return when the server answers.{:else}Connect this device in Settings (pair it, or save your signing identity) to settle and snooze.{/if}
          </div>
        {:else}
          <div class="buttons">
            <button class="btn" data-testid="wake" onclick={doWake} disabled={busy}>Wake</button>
          </div>
        {/if}
        {#if hive.notice}<div class="small muted" role="status">{hive.notice}</div>{/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .snooze-dismiss {
    position: fixed;
    inset: 0;
    z-index: 4;
    border: 0;
    padding: 0;
    background: transparent;
    cursor: default;
  }
  .snooze-time {
    display: grid;
    gap: 8px;
    padding: 6px;
  }
  .snooze-time input {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 8px;
    width: 100%;
    min-width: 0;
  }
  .snooze-time-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .snooze-time-actions .btn {
    background: var(--border);
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 6px 14px;
    text-align: center;
  }
  .snooze-time-actions .btn:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .snooze-time-actions .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .snooze-time-actions .btn.primary {
    background: var(--primary);
    color: var(--dark);
    font-weight: 600;
  }
  @media (max-width: 600px) {
    .snooze-dismiss {
      background: rgba(17, 17, 27, 0.4);
    }
    .snooze-time-actions .btn {
      padding: 10px 14px;
    }
  }
</style>
