<script lang="ts">
  import { trace } from '../lib/thread-trace'
  import { onDestroy, onMount, untrack } from 'svelte'
  import { api as serverApi, errorMessage, ApiError } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { feedback } from '../lib/feedback.svelte'
  import { bindConnection } from '../lib/connection'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import { appendMention, COMPOSER_QUICK_PROMPTS, composeQuickPrompt, enterSends, hasMessageContent, sniffImageType, type ComposerQuickPrompt } from '../lib/text'
  import { withShared } from '../lib/shared-text'
  import { pastedFiles } from '../lib/paste'
  import { phone, trackSend } from '../lib/phone'
  import type { Attachment, Member } from '../lib/types'
  import Modal from './Modal.svelte'
  import AgentTile from './AgentTile.svelte'
  import MicIcon from './MicIcon.svelte'
  import { listenProblem, prepareVoice, startVoice, voice, type VoiceTurn } from '../lib/voice/audio'
  import { MANUAL } from '../lib/voice/listening'
  import { voiceDrafts, voiceThreads } from '../lib/voice/reply-watch'
  import { replies } from '../lib/voice/replies.svelte'
  import { recipientCounts, recordRecipients, sortRecipients } from '../lib/recipient-order'
  import { addablePeople, type Person } from '../lib/tools'

  let {
    channelId,
    rootId,
    initialRecipient,
    isDm = false,
    shared,
    dictate = false,
  }: { channelId: string; rootId: string | null; initialRecipient?: string; isDm?: boolean; shared?: string; dictate?: boolean } = $props()

  const LIMIT = 32_000

  let attachments = $state<Attachment[]>([])
  // Thumbnails of images attached on this screen, keyed by sha256, so the owner
  // sees the photo before sending (2026-11-22). Drafts reopened later show the
  // name only: their bytes are already on the server.
  let thumbs = $state<Record<string, string>>({})
  onDestroy(() => Object.values(thumbs).forEach((u) => URL.revokeObjectURL(u)))

  async function rememberThumb(prepared: Uint8Array) {
    const bytes = new Uint8Array(prepared)
    const type = sniffImageType(bytes)
    if (!type.startsWith('image/')) return
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const sha = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
    if (!thumbs[sha]) thumbs[sha] = URL.createObjectURL(new Blob([bytes], { type }))
  }
  let uploading = $state(false)
  let filePicker: HTMLInputElement | undefined = $state()
  let camera: HTMLInputElement | undefined = $state()
  let text = $state('')
  let recipients = $state<string[]>([])
  let members = $state<Member[]>([])
  let loaded = $state(false)
  let error = $state<string | null>(null)
  /** What `error` said when the recipients could not be read. */
  let membersError: string | null = null
  let errorKind = $state<string | null>(null)
  let busy = $state(false)
  let pending = $state(false)
  let confirmEdit = $state(false)
  /** Speak: 'starting' until the microphone is on. */
  let speaking = $state<'starting' | 'listening' | 'stopping' | null>(null)
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let field: HTMLTextAreaElement | undefined = $state()
  // Add people who are not in the project yet, from the tiles (2026-11-20).
  let adding = $state(false)
  let addLoading = $state(false)
  let addBusy = $state(false)
  let addError = $state<string | null>(null)
  let addCanEdit = $state(false)
  let addCandidates = $state<Person[]>([])

  $effect(() => {
    hive.modalBusy = busy || uploading || addBusy
    return () => (hive.modalBusy = false)
  })

  const length = $derived([...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0xffff ? 2 : 1), 0))
  const memberKeys = $derived(new Set(members.map((m) => m.pubkey)))
  const canSend = $derived(
    !busy && !uploading && !speaking &&
      loaded &&
      (text.trim().length > 0 || attachments.length > 0) &&
      length <= LIMIT &&
      recipients.length > 0 &&
      recipients.every((r) => memberKeys.has(r)),
  )
  const selectedMemberTitles = $derived(members.filter((m) => recipients.includes(m.pubkey)).map((m) => m.title))
  const canQuickBase = $derived(
    !busy && !uploading && !pending && !speaking &&
      loaded &&
      recipients.length > 0 &&
      recipients.every((r) => memberKeys.has(r)),
  )
  function canQuickSend(prompt: ComposerQuickPrompt): boolean {
    if (!canQuickBase) return false
    return composeQuickPrompt(text, selectedMemberTitles, prompt.text).length <= LIMIT
  }
  async function quickSend(prompt: ComposerQuickPrompt) {
    if (!canQuickSend(prompt)) return
    feedback.play('choiceTap')
    text = composeQuickPrompt(text, selectedMemberTitles, prompt.text)
    await send()
  }
  const title = $derived(rootId ? 'Reply' : 'New Thread')
  /** Where the message goes, in words, so a reply is never sent to the wrong thread (like the iPhone app). */
  const destination = $derived.by(() => {
    const project = hive.titleOf(channelId)
    if (!rootId) return `New thread in ${project}`
    const thread = hive.threadById(rootId)
    return `Replying in ${project}${thread ? ` · ${thread.title ?? thread.rootSnippet}` : ''}`
  })

  onMount(async () => {
    if (rootId) trace.record('reply', rootId, hive.screenRoot)
    // The keyboard would only be in the way of Speak.
    if (!dictate) field?.focus()
    try {
      const draft = await api.draftGet(channelId, rootId)
      attachments = draft.attachments ?? []
      text = draft.text
      recipients = draft.recipients
      pending = draft.pending !== null
    } catch {
      /* start empty */
    }
    await loadMembers()
    if (shared && pending) error = 'The message below is still waiting to be sent. Send it first, then share again.'
    else if (shared) {
      text = withShared(text, shared)
      scheduleSave()
    }
    firstRead = true
    if (dictate && !pending && !closed) void speak()
  })

  /** The first read of who can be messaged has finished, well or not. */
  let firstRead = $state(false)
  let membersLoading = false
  /** Who can be messaged. Offline this fails, and is tried again with each new inbox. */
  async function loadMembers() {
    if (loaded || membersLoading) return
    membersLoading = true
    try {
      // You don't message yourself: the owner is not a recipient tile.
      members = sortRecipients((await api.members(channelId)).filter((m) => m.role !== 'owner'), recipientCounts(hive.agentTiles?.uses))
      if (error === membersError) error = null
      membersError = null
      loaded = true
    } catch (e) {
      error = membersError = errorMessage(e)
      return
    } finally {
      membersLoading = false
    }
    if (!pending) {
      if (initialRecipient && !recipients.includes(initialRecipient) && memberKeys.has(initialRecipient)) {
        const m = members.find((m) => m.pubkey === initialRecipient)!
        recipients = [...recipients, initialRecipient]
        text = appendMention(text, m.title)
      }
      // A DM's recipient is automatic.
      if (isDm && recipients.length === 0) {
        recipients = members.map((m) => m.pubkey)
      }
    }
  }
  $effect(() => {
    void hive.payload
    if (firstRead && hive.error === null) untrack(() => void loadMembers())
  })

  // Closing the dialog clears the props, and the last words typed still need saving then.
  // svelte-ignore state_referenced_locally
  const [draftChannel, draftRoot] = [channelId, rootId]

  // Speak: the words join the message, and the reply is read aloud when it comes.
  const voiceDraft = `${draftChannel}|${draftRoot ?? ''}`
  let usedVoice = $state(voiceDrafts.has(voiceDraft))
  let turn: VoiceTurn | null = null
  let closed = false
  onDestroy(() => {
    closed = true
    turn?.end()
  })

  function setUsedVoice(used: boolean) {
    if (used === usedVoice) return
    usedVoice = used
    voiceDrafts.set(voiceDraft, used)
  }

  async function speak() {
    if (speaking || busy || pending) return
    speaking = 'starting'
    error = errorKind = null
    replies.stopSpeaking()
    const state = await prepareVoice()
    if (closed) return
    if (state !== 'ready') {
      speaking = null
      error = `${listenProblem(state)} ${state === 'denied' ? 'Turn it on in the phone settings, or type' : 'Type'} your message instead.`
      errorKind = state === 'denied' ? 'microphone' : null
      return
    }
    // A call or leaving Hive ends it; the words so far are still wanted.
    let soFar = ''
    turn = startVoice(() => add(soFar))
    if (!turn) {
      speaking = null
      error = "Couldn't start the microphone."
      return
    }
    field?.blur()
    const names = [...members.map((m) => m.title), ...hive.channels.map((c) => c.channelName)]
    const heard = await turn.listen(MANUAL, {
      hints: [...new Set(names)],
      onReady: () => { if (speaking) speaking = 'listening' },
      onWords: (words) => (soFar = words),
    })
    turn.end()
    turn = null
    speaking = null
    if (heard.result === 'words') add(heard.text)
    else if (heard.result === 'silence') error = "I didn't hear anything."
    else if (heard.result === 'failed') {
      add(heard.text)
      error = heard.message
    }
  }

  function add(words: string) {
    if (!words) return
    text += (text === '' || /\s$/.test(text) ? '' : ' ') + words
    setUsedVoice(true)
    saveNow()
  }

  function doneSpeaking() {
    speaking = 'stopping'
    turn?.finishListening()
  }

  /** The message went out: wait for the agents' answer. */
  function watchForReply(eventId: string) {
    const agents = members.filter((m) => recipients.includes(m.pubkey)).map((m) => ({ pubkey: m.pubkey, name: m.title }))
    if (!agents.length) return
    const root = draftRoot ?? eventId
    if (!draftRoot) voiceThreads.set(root)
    replies.begin({ channelId: draftChannel, rootId: root, sentEventId: eventId, sentAt: Date.now(), agents, voiceThread: voiceThreads.has(root) })
  }

  function saveNow() {
    clearTimeout(saveTimer)
    saveTimer = undefined
    // Opening a reply and closing it again leaves no draft of just "@Name".
    const worth = attachments.length > 0 || hasMessageContent(text, selectedMemberTitles)
    if (!worth) setUsedVoice(false)
    void api.draftSave(draftChannel, draftRoot, worth ? text : '', worth ? recipients : []).catch(() => {})
  }
  function scheduleSave() {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(saveNow, 250)
  }
  onDestroy(() => {
    if (saveTimer !== undefined) saveNow()
  })

  function toggle(m: Member) {
    if (busy || pending || uploading) return
    if (recipients.includes(m.pubkey)) recipients = recipients.filter((r) => r !== m.pubkey)
    else {
      recipients = [...recipients, m.pubkey]
      text = appendMention(text, m.title)
    }
    scheduleSave()
  }

  async function openAddPeople() {
    if (busy || pending || uploading || addLoading) return
    adding = true; addLoading = true; addError = null; addCandidates = []
    try {
      const roster = await api.members(channelId)
      addCanEdit = roster.some((m) => m.pubkey === hive.signing.pubkey && ['owner', 'admin'].includes(m.role))
      if (addCanEdit) addCandidates = addablePeople((await api.people()).members, roster, hive.signing.pubkey)
    } catch (e) { addError = errorMessage(e) }
    addLoading = false
  }

  async function addPerson(person: Person) {
    if (addBusy) return
    addBusy = true; addError = null
    try {
      const roster = await api.memberChange(channelId, person.pubkey, true)
      members = sortRecipients(roster.filter((m) => m.role !== 'owner'), recipientCounts(hive.agentTiles?.uses))
      const m = members.find((m) => m.pubkey === person.pubkey)
      if (m && !recipients.includes(m.pubkey)) toggle(m)
      adding = false
      void hive.refresh()
    } catch (e) { addError = errorMessage(e) }
    addBusy = false
  }

  async function send() {
    if (!(canSend || pending) || busy || uploading) return
    busy = true
    error = null
    errorKind = null
    clearTimeout(saveTimer)
    saveTimer = undefined
    const opened = hive.modal
    // Closing the dialog clears these props, so keep them for afterwards.
    const target = rootId
    const channel = channelId
    const nudge = trackSend('reply', target)
    nudge.sending()
    try {
      const matched = target === null || trace.allows(target, hive.screenRoot, 'send')
      if (!pending) await api.draftSave(channel, target, text, recipients)
      // Navigation (including a push) can replace the thread while saving the draft.
      if (target !== null && (!matched || !trace.allows(target, hive.screenRoot, 'submit') || hive.modal !== opened)) {
        error = 'The thread changed. Reopen your draft in the original thread.'
        nudge.failed()
        return
      }
      const outcome = await api.sendMessage(channel, target, text, recipients)
      nudge.ended()
      if (target) trace.record('sent', target)
      recordRecipients(recipients)
      if (usedVoice) watchForReply(outcome.eventId)
      setUsedVoice(false)
      feedback.noteLocalSend(target ?? outcome.eventId, outcome.eventId)
      feedback.play('sent')
      if (hive.modal === opened) hive.modal = null
      void hive.refreshAfterSend(target ?? outcome.eventId, outcome.eventId)
    } catch (e) {
      nudge.failed()
      error = errorMessage(e)
      feedback.play('failed')
      errorKind = e instanceof ApiError ? e.kind : null
      if (target) trace.record('failed', target)
      // The signed event may now be stored; reflect that so Retry keeps its id.
      pending = (await api.draftGet(channel, target).catch(() => null))?.pending != null
    } finally {
      busy = false
    }
  }

  // Enter sends when Send is enabled; otherwise it stays a new line.
  function onkeydown(e: KeyboardEvent) {
    if (!enterSends(e) || !canSend) return
    e.preventDefault()
    void send()
  }

  async function chooseAttachments(picker = filePicker) {
    if (busy || pending || uploading) return
    uploading = true; error = null
    try { await api.attachmentCheckIdentity(); picker?.click() }
    catch (e) { error = errorMessage(e); errorKind = e instanceof ApiError ? e.kind : null }
    uploading = false
  }

  async function prepareFile(file: File): Promise<{ name: string; bytes: Uint8Array }> {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
    }
    // Re-encoding a photo drops location metadata, like the native photo picker.
    const source = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = source
      await image.decode()
      if (image.naturalWidth * image.naturalHeight > 64_000_000) throw new Error('Choose a photo smaller than 64 megapixels.')
      // The relay refuses images above 25 megapixels, so scale larger photos down.
      const scale = Math.min(1, Math.sqrt(25_000_000 / (image.naturalWidth * image.naturalHeight)))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('This photo could not be prepared.')
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('This photo could not be prepared.')), file.type, 0.9))
      if (blob.size > 50 * 1024 * 1024) throw new Error('The prepared photo exceeds 50 MB.')
      return { name: file.name, bytes: new Uint8Array(await blob.arrayBuffer()) }
    } finally { URL.revokeObjectURL(source) }
  }

  async function attachFiles(files: File[]) {
    if (busy || pending || uploading) return
    uploading = true
    error = null
    clearTimeout(saveTimer)
    saveTimer = undefined
    try {
      await api.draftSave(channelId, rootId, text, recipients)
      if (files.length + attachments.length > 8) throw new Error('Choose up to eight attachments.')
      for (const file of files) {
        if (!file.size || file.size > 50 * 1024 * 1024) throw new Error(`${file.name || 'pasted image'}: choose a nonempty file up to 50 MB.`)
        const prepared = await prepareFile(file)
        const draft = await api.attachmentUpload(channelId, rootId, prepared.name, Array.from(prepared.bytes))
        attachments = draft.attachments
        await rememberThumb(prepared.bytes).catch(() => {})
      }
    } catch (e) { error = errorMessage(e) }
    uploading = false
  }

  async function attach(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    await attachFiles(files)
  }

  // Images on the clipboard attach like picked photos (2026-11-19); text
  // pastes stay a plain text edit.
  function onpaste(e: ClipboardEvent) {
    const files = pastedFiles(e.clipboardData)
    if (files.length === 0) return
    e.preventDefault()
    void attachFiles(files)
  }

  async function removeAttachment(index: number) {
    if (busy || pending || uploading) return
    try { attachments = (await api.attachmentRemove(channelId, rootId, index)).attachments }
    catch (e) { error = errorMessage(e) }
  }

  async function clearPending() {
    confirmEdit = false
    const d = await api.draftClearPending(channelId, rootId)
    pending = d.pending !== null
  }
</script>

<Modal {title} onclose={() => (hive.modal = null)} busy={busy || uploading}>
  {#snippet actions()}
    <!-- Quick-prompt buttons sit between Close and Send. -->
    {#each COMPOSER_QUICK_PROMPTS as prompt (prompt.id)}
      <button
        class="btn"
        data-testid={prompt.testId}
        title={prompt.text}
        disabled={!canQuickSend(prompt)}
        onclick={() => void quickSend(prompt)}
      >
        {prompt.label}
      </button>
    {/each}
    <!-- Send sits top right, like the Apple apps (2026-10-11). -->
    <button class="btn primary" data-testid="send" disabled={!(canSend || (pending && !busy && !uploading))} onclick={send}>
      {pending ? 'Retry Send' : 'Send'}
    </button>
  {/snippet}
  <div class="destination" data-testid="composer-destination">{destination}</div>
  <textarea
    bind:this={field}
    bind:value={text}
    oninput={scheduleSave}
    {onkeydown}
    onpaste={onpaste}
    disabled={busy || pending || uploading}
    aria-label="Message text"
    data-testid="composer-text"
    placeholder={rootId ? 'Reply in this thread…' : 'Start a new thread…'}
  ></textarea>
  <input type="file" multiple bind:this={filePicker} onchange={attach} style="display:none" aria-label="Choose photos or files" />
  <input type="file" accept="image/*" capture="environment" bind:this={camera} onchange={attach} style="display:none" aria-label="Take a photo" />
  <div class="row">
    {#if voice()}
      <button class="btn speak" class:danger={!!speaking} data-testid="composer-speak" aria-pressed={!!speaking}
        disabled={busy || pending || uploading || speaking === 'starting' || speaking === 'stopping'}
        onclick={() => (speaking ? doneSpeaking() : void speak())}><MicIcon /> {speaking ? 'Done' : 'Speak'}</button>
    {/if}
    <button class="btn" onclick={() => chooseAttachments()} disabled={busy || pending || uploading || attachments.length >= 8}>Add Photos or Files</button>
    {#if phone()}
      <button class="btn" data-testid="take-photo" onclick={() => chooseAttachments(camera)} disabled={busy || pending || uploading || attachments.length >= 8}>Take Photo</button>
    {/if}
  </div>
  {#if speaking === 'starting'}
    <div class="muted" role="status">Turning on the microphone…</div>
  {:else if speaking === 'listening'}
    <div role="status" data-testid="composer-voice">Listening on this phone. Tap Done when you've finished.</div>
  {:else if usedVoice && !speaking}
    <div class="small muted" data-testid="composer-voice">Check the words and who gets it, then Send. Hive will read the reply aloud.</div>
  {/if}
  <div class="small muted">Up to eight attachments, 50 MB each. Images can also be pasted.</div>
  {#each attachments as attachment, index}
    <div class="card row">
      {#if thumbs[attachment.sha256]}<img src={thumbs[attachment.sha256]} alt="Preview of {attachment.name}" data-testid="composer-thumb" style="width:64px;height:64px;object-fit:cover;border-radius:6px;flex:none" />{/if}
      <span>{attachment.type.startsWith('image/') ? 'Photo' : 'File'}: {attachment.name} · {(attachment.size / 1024).toFixed(0)} KB</span>
      <button class="btn" aria-label="Remove {attachment.name}" onclick={() => removeAttachment(index)} disabled={busy || pending || uploading}>Remove</button>
    </div>
  {/each}
  {#if uploading}<div role="status">Uploading attachment…</div>{/if}
  <div class="muted small">Choose who receives this message.</div>
  <div class="tiles">
    {#each members as m (m.pubkey)}
      <AgentTile pubkey={m.pubkey} title={m.title} testId="recipient-{m.pubkey}"
        selected={recipients.includes(m.pubkey)} disabled={busy || !!pending || uploading}
        working={hive.working({ channelId, rootId: rootId ?? undefined, pubkey: m.pubkey })}
        ring={hive.agentRing(m.pubkey)} onclick={() => toggle(m)} />
    {/each}
    {#if loaded && !isDm}
      <button class="btn add-people" data-testid="composer-add-people" onclick={() => (adding ? (adding = false) : void openAddPeople())}
        disabled={busy || !!pending || uploading || addBusy} aria-expanded={adding}>+ Add people</button>
    {/if}
  </div>
  {#if adding}
    <div class="card" data-testid="add-people">
      <div class="muted small">Choose someone who is not in this project yet. They join the project and receive this message.</div>
      {#if addLoading}<div role="status">Loading people…</div>
      {:else if !addCanEdit && !addError}<div class="muted">Use the project owner's or an admin's signing identity to add people.</div>
      {:else if addCanEdit && addCandidates.length === 0}<div class="muted">Everyone is already in this project.</div>{/if}
      {#each addCandidates as person (person.pubkey)}
        <div class="row">
          <span>{person.label ?? person.pubkey.slice(0, 12)}</span><span class="muted small">{person.isAgent ? 'Agent' : 'Person'}</span>
          <span class="spacer"></span>
          <button class="btn" data-testid="add-person-{person.pubkey}" onclick={() => addPerson(person)} disabled={addBusy}>Add</button>
        </div>
      {/each}
      {#if addError}<div class="error" role="alert">{addError}</div>{/if}
      {#if addBusy}<div role="status">Adding…</div>{/if}
    </div>
  {/if}
  {#if loaded && members.length === 0}
    <div class="muted">This project has no recipients yet. Add agents to the project first.</div>
  {/if}
  <div class="small muted">{length.toLocaleString()}/32,000</div>
  {#if error}
    <div class="error" role="alert">{error}</div>
    {#if errorKind === 'missing_key' || errorKind === 'no_secret_service'}
      <button class="btn" onclick={() => { hive.modal = null; hive.go({ name: 'settings' }) }}>Open Settings</button>
    {:else if errorKind === 'microphone'}
      <button class="btn" data-testid="microphone-settings" onclick={() => voice()?.openSettings()}>Open Phone Settings</button>
    {/if}
  {/if}
  {#if pending}
    <div class="small muted">
      Confirmation is pending. Retry checks older sends before renewing their timestamp.
    </div>
    <div class="row">
      <button class="btn" onclick={() => (confirmEdit = true)} disabled={busy}>Edit Draft</button>
    </div>
    {#if confirmEdit}
      <div class="card" role="alertdialog">
        <div>This message may already have reached the relay. Check the thread before sending a changed version.</div>
        <div class="row">
          <button class="btn danger" onclick={clearPending}>Clear pending send and edit</button>
          <button class="btn" onclick={() => (confirmEdit = false)}>Keep it</button>
        </div>
      </div>
    {/if}
  {/if}
  {#if busy}<div class="muted">Waiting for confirmation…</div>{/if}
</Modal>

<style>
  .speak { display: inline-flex; align-items: center; gap: 6px; }
</style>
