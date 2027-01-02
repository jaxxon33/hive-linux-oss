import { isWorking, type WorkingActivity } from './working'
import { api, ApiError, errorMessage, type DeviceStatus, type SetupStatus, type SigningStatus } from './api'
import { desktopIdentity, nextStatus, type DesktopStatus } from './desktop'
import { displayAccess, type DisplayAccess, type DisplayList, type TvItem } from './displays'
import type { AgentTilesPayload, ChatConfig, Gx10Activity, ThreadEvent, TriageChannel, TriagePayload, TriageThread, UsagePayload } from './types'
import { splitOpen } from './carousel'
import { parse } from './dates'
import { splitQuiet } from './quiet'
import { channelTone, threadTone, type Tone } from './tone'
import { channelStats, channelTitle, deckQueue, isFresh, nextThread, sortChannels, threadsIn, type DeckQueue, type HiveFilter } from './triage'
import { gx10Known, usageEnabled } from './usage'
import { quotaFor, tileRing } from './agent-ring'
import { whileVisible } from './visibility'
import { TelemetryFlightGuard, nextTelemetryDelay, shouldFetchVersion } from './telemetry-poll'
import { trace } from './thread-trace'
import { clearInbox, loadInbox, saveInbox } from './inbox-cache'
import { feedback } from './feedback.svelte'
import { needsYouSnapshot, phone } from './phone'
import { isSetupGated, readSetupPending, setupPendingFromStatus, writeSetupPending } from './setup-gate'

/** How long the Undo toast shows. */
export const UNDO_MS = 5000

export type Route =
  | { name: 'home' }
  | { name: 'channel'; channelId: string }
  | { name: 'thread'; rootId: string }
  | { name: 'filtered'; filter: HiveFilter }
  | { name: 'projects' }
  | { name: 'quiet' }
  | { name: 'settings' }
  | { name: 'desktop' }
  | { name: 'displays' }
  | { name: 'jobs' }
  | { name: 'deck' }

export type Modal =
  /** `shared`: text another app shared, to start the message with. */
  | { kind: 'newThread'; shared?: string }
  /** `dictate`: open listening. */
  | { kind: 'composer'; channelId: string; rootId: string | null; recipient?: string; isDm?: boolean; shared?: string; dictate?: boolean }
  | { kind: 'talk' }
  | { kind: 'newProject'; hostedAgents?: { pubkey: string; name: string }[] }
  | { kind: 'newDM' }
  | { kind: 'canvas'; channelId: string }
  | { kind: 'members'; channelId: string }
  | { kind: 'restartAgents' }
  | { kind: 'quota'; providerId: string }
  | { kind: 'tv'; rootId: string; items: TvItem[] }
  | { kind: 'search'; rootId: string | null }
  | null

/** What the open thread view lets the keyboard do. */
export interface DeckHandlers {
  snoozeOpen: boolean
  skip(): void
  snooze(): void
  open(): void
  dismiss(): boolean
}

export interface ThreadHandlers {
  settle(): void
  next(): void
  snooze(): void
  reply(): void
  /** Close an open menu (Snooze); true if one was open. */
  dismiss(): boolean
}

const setupStorage = () => (typeof localStorage === 'undefined' ? null : localStorage)

class Hive {
  server = $state<string | null>(null)
  /** True while the saved server has not been claimed by its first owner yet. */
  needsOwnerSetup = $state(false)
  payload = $state<TriagePayload | null>(null)
  /** Showing the saved inbox from this time; null once a live refresh lands. */
  inboxSavedAt = $state<number | null>(null)
  error = $state<string | null>(null)
  /** The server refused the last read: sign in or pair again. */
  refused = $state(false)
  workingActivity = $state<WorkingActivity | null>(null)
  private activityGeneration = 0
  /** The quota ring for an agent's tile, or null when it has none. */
  agentRing(pubkey: string) {
    return tileRing(quotaFor(this.agentTiles?.agents, pubkey), this.now)
  }

  working(match: { channelId?: string; rootId?: string; pubkey?: string }) {
    return isWorking(this.workingActivity, this.now, match)
  }
  async followChanges(generation: number) {
    let cursor = '', dataCursor = ''
    while (generation === this.activityGeneration && this.server && !this.needsOwnerSetup) {
      if (document.hidden) {
        this.workingActivity = null
        cursor = ''; dataCursor = ''
        await new Promise(resolve => setTimeout(resolve, 1000))
        continue
      }
      try {
        const change = await api.changes(cursor)
        if (generation !== this.activityGeneration || this.needsOwnerSetup) return
        if (document.hidden) { cursor = ''; dataCursor = ''; this.workingActivity = null; continue }
        this.workingActivity = change.working
        cursor = change.cursor
        // An error still showing means the last read failed: read again, even
        // when nothing has changed since.
        if (change.dataCursor !== dataCursor || this.error !== null) {
          dataCursor = change.dataCursor
          await this.refresh()
          if (this.error !== null) throw new Error('The inbox could not be read.')
        }
      } catch {
        if (generation !== this.activityGeneration || this.needsOwnerSetup) return
        this.workingActivity = null
        // Start over, so the server answers at once and the inbox is read again.
        cursor = ''; dataCursor = ''
        await new Promise(resolve => setTimeout(resolve, 5000))
      }
    }
  }

  usage = $state<UsagePayload | null>(null)
  /** This server advertises a quota feed; otherwise quotas stay hidden and unpolled. */
  usageOn = $state(false)
  /** Pool readings and use counts for agent tiles; null on older servers. */
  agentTiles = $state<AgentTilesPayload | null>(null)
  gx10 = $state<Gx10Activity | null>(null)
  /** This server has ever sent a GPU sample; otherwise the GPU row is hidden. */
  hasGx10 = $state(false)
  backend = $state<{ version: string; commit: string } | null>(null)
  app = $state<{ version: string; commit: string } | null>(null)
  device = $state<DeviceStatus | null>(null)
  /** Last desktop status this app may see. Null hides the home tile. */
  desktop = $state<DesktopStatus | null>(null)
  desktopError = $state<string | null>(null)
  desktopFence = $state(0)
  desktopControl = $state(false)
  /** TVs, once this server and device can use them. */
  displays = $state<DisplayList | null>(null)
  displayAccess = $state<DisplayAccess>('none')
  private displaysRead = 0
  private desktopRead = 0
  private desktopControlTicket = 0

  beginDesktopControl() {
    this.desktopControl = true
    this.desktopRead++
    this.desktopFence++
    return ++this.desktopControlTicket
  }

  endDesktopControl(ticket: number) {
    if (ticket === this.desktopControlTicket) this.desktopControl = false
  }
  signing = $state<SigningStatus>({ saved: false, pubkey: null })
  notice = $state<string | null>(null)
  path = $state<Route[]>([])
  modal = $state<Modal>(null)
  /** A dialog is mid-send: Esc must not dismiss it. */
  modalBusy = $state(false)
  /** Ticks every few seconds so relative times and GPU freshness stay current. */
  now = $state(Date.now())
  threadHandlers: ThreadHandlers | null = null
  /** Where home was: the project in front, and how far each project is scrolled. */
  homeView: { lead: string | null; scroll: Record<string, number> } = { lead: null, scroll: {} }
  deck: DeckQueue | null = $state(null)
  deckHandlers: DeckHandlers | null = null
  /** Set when a search hit should open, including one older than the newest page. */
  focusRequest = $state<{ rootId: string; eventId: string } | null>(null)

  private pollTimer: ReturnType<typeof setInterval> | undefined
  private telemetryTimer: ReturnType<typeof setTimeout> | undefined
  private telemetryGuard = new TelemetryFlightGuard()
  private telemetryFailures = 0
  private versionFetchedAt: number | null = null
  private clock: ReturnType<typeof setInterval> | undefined
  private config: { value: ChatConfig; at: number } | null = null

  get route(): Route {
    return this.path.length ? this.path[this.path.length - 1] : { name: 'home' }
  }

  get screenRoot() {
    return this.route.name === 'thread' ? this.route.rootId : null
  }

  get channels() {
    return sortChannels(this.payload?.channels ?? [])
  }

  get hasServer() {
    return !!this.server
  }

  /** True until a server is configured and, when self-hosted, claimed by its first owner. */
  get needsSetup() {
    return isSetupGated(this.hasServer, this.needsOwnerSetup)
  }

  /** Triage writes need the owner key or a triage-scope device. */
  get canTriage() {
    // Triage writes wait for a live refresh, never act on the saved inbox.
    return (this.signing.saved || this.device?.scope === 'triage') && this.inboxSavedAt === null
  }

  channelById(id: string) {
    return this.payload?.channels.find((c) => c.channelId === id)
  }

  threadById(rootId: string): TriageThread | undefined {
    return this.payload?.threads.find((t) => t.rootId === rootId)
  }

  threadsIn(channelId: string) {
    return threadsIn(this.payload, channelId, this.now)
  }

  stats(channelId: string) {
    return channelStats(this.payload, channelId, this.now)
  }

  isFresh(t: TriageThread) {
    return isFresh(t, this.now)
  }

  threadTone(t: TriageThread): Tone {
    return threadTone(t.status, this.isFresh(t), t.reportKind, (parse(t.followUp) ?? Infinity) <= this.now)
  }

  projectTone(c: TriageChannel): Tone {
    const threads = (this.payload?.threads ?? []).filter((t) => t.channelId === c.channelId)
    return channelTone(c.status, this.stats(c.channelId).fresh, threads.map((t) => this.threadTone(t)))
  }

  /** Home shows projects with something open or an agent working. `quiet` are the closed ones idle for a week. */
  homeProjects() {
    const working = (c: TriageChannel) => this.working({ channelId: c.channelId })
    const { open, closed } = splitOpen(this.channels, (c) => working(c) || this.threadsIn(c.channelId).length > 0)
    return { open, closed, quiet: splitQuiet(closed, (c) => this.projectTone(c) === 'quiet', this.now).quiet }
  }

  next(after: { rootId: string; channelId: string } | null) {
    return nextThread(this.payload, after)
  }

  /** Home Next: one queue, captured now. Empty when nothing needs you. */
  openDeck() {
    if (this.needsSetup) return
    const queue = deckQueue(this.payload?.threads ?? [], { kind: 'home' })
    if (queue.rootIds.length === 0) return
    this.deck = queue
    this.go({ name: 'deck' })
  }

  titleOf(channelId: string) {
    const c = this.channelById(channelId)
    return c ? channelTitle(c) : '#project'
  }

  // ---- navigation ----
  go(route: Route) {
    if (this.needsSetup && route.name !== 'settings') return
    this.path = [...this.path, route]
  }
  back() {
    if (this.needsSetup && this.route.name === 'settings') return
    this.path = this.path.slice(0, -1)
  }
  goHome() {
    if (this.needsSetup) {
      this.path = [{ name: 'settings' }]
      return
    }
    this.path = []
  }
  /** Replace the stack with a thread (Next/Settle walk the list, like Apple).
   *  Back then goes Home on every platform, Android included. */
  openThread(t: { rootId: string; channelId?: string }) {
    if (this.needsSetup) return
    if (this.focusRequest?.rootId !== t.rootId) this.focusRequest = null
    this.path = [{ name: 'thread', rootId: t.rootId }]
  }
  openSearchHit(hit: { rootId: string; eventId: string }) {
    if (this.needsSetup) return
    this.modal = null
    trace.record('search', hit.rootId)
    this.focusRequest = { rootId: hit.rootId, eventId: hit.eventId }
    if (!(this.route.name === 'thread' && this.route.rootId === hit.rootId)) {
      this.openThread({ rootId: hit.rootId })
    }
  }
  goNextFrom(t: TriageThread | null) {
    const n = this.next(t)
    if (n) this.openThread(n)
    else this.goHome()
  }

  // A startup or resume check can still be in flight when Settings confirms a claim.
  private setupRevision = 0

  /** Record whether the active server still needs first-owner setup. */
  applySetupStatus(server: string | null, status: Pick<SetupStatus, 'claimed'> | null | undefined) {
    if (!server || server !== this.server) return
    const pending = setupPendingFromStatus(status)
    if (pending === null) return
    this.setupRevision++
    const wasGated = this.needsOwnerSetup
    this.needsOwnerSetup = pending
    writeSetupPending(setupStorage(), server, pending)
    if (pending) {
      this.stop()
      this.payload = null
      this.inboxSavedAt = null
      this.error = null
      this.modal = null
      if (this.route.name !== 'settings' || this.path.length !== 1) {
        this.path = [{ name: 'settings' }]
      }
    } else if (wasGated && !this.switching) {
      this.start()
    }
  }

  /** Clear the unclaimed-server gate once first-owner setup or owner pairing completes. */
  completeOwnerSetup() {
    if (!this.server) return
    this.setupRevision++
    const wasGated = this.needsOwnerSetup
    this.needsOwnerSetup = false
    writeSetupPending(setupStorage(), this.server, false)
    if (wasGated && !this.switching) this.start()
  }

  /** Persist a reviewed server's setup gate before switching to it. */
  rememberSetupPending(server: string, status: Pick<SetupStatus, 'claimed'> | null | undefined) {
    const pending = setupPendingFromStatus(status)
    if (pending === null) return
    writeSetupPending(setupStorage(), server, pending)
  }

  private async syncSetupStatus(epoch: number, server: string) {
    const revision = ++this.setupRevision
    const status = await api.setupStatus().catch(() => null)
    if (epoch !== this.connectionEpoch || server !== this.server || revision !== this.setupRevision) return
    this.applySetupStatus(server, status)
  }

  // ---- loading ----
  async init() {
    this.app = await api.appInfo().catch(() => null)
    this.server = await api.getServer().catch(() => '')
    this.needsOwnerSetup = readSetupPending(setupStorage(), this.server)
    this.signing = await api.signingStatus().catch(() => ({ saved: false, pubkey: null }))
    // Hidden windows make no requests and skip the clock; showing the window catches up.
    this.clock = setInterval(whileVisible(document, () => (this.now = Date.now())), 5000)
    if (this.server && !this.needsOwnerSetup) await this.restoreInbox()
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) feedback.disarmIncoming()
      else {
        trace.record('resume', this.screenRoot)
        this.caughtUp()
      }
    })
    if (this.server) {
      if (!this.needsOwnerSetup) this.start()
      void this.syncSetupStatus(this.connectionEpoch, this.server)
    }
  }

  /** Show the saved inbox for this server and pairing until the first live refresh. */
  private async restoreInbox() {
    const key = await api.inboxCacheKey().catch(() => null)
    const saved = loadInbox(localStorage, key, Date.now())
    if (saved && !this.payload) {
      this.payload = saved.payload
      this.inboxSavedAt = saved.savedAt
    }
  }

  /** Save a live inbox, or forget the saved one once this device is no longer paired. */
  private async keepInbox(epoch: number, payload: TriagePayload | null) {
    const key = await api.inboxCacheKey().catch(() => null)
    if (epoch !== this.connectionEpoch || this.switching) return
    if (!key) this.forgetSavedInbox()
    else if (payload) saveInbox(localStorage, key, payload, Date.now())
  }

  /** Remove the saved inbox from disk, and from screen if it is showing. */
  forgetSavedInbox() {
    clearInbox(localStorage)
    if (this.inboxSavedAt !== null) {
      this.payload = null
      this.inboxSavedAt = null
    }
  }

  start() {
    this.stop()
    this.telemetryFailures = 0
    this.versionFetchedAt = null
    void this.refresh()
    void this.refreshTelemetry()
    void this.followChanges(this.activityGeneration)
    this.pollTimer = setInterval(whileVisible(document, () => void this.refresh()), 60_000)
    this.scheduleTelemetry()
  }

  private scheduleTelemetry() {
    clearTimeout(this.telemetryTimer)
    if (!this.server || this.switching) return
    const delay = nextTelemetryDelay(this.telemetryFailures)
    this.telemetryTimer = setTimeout(() => {
      if (!document.hidden && this.server && !this.switching) {
        void this.refreshTelemetry()
      } else {
        this.scheduleTelemetry()
      }
    }, delay)
  }

  /** The window is shown again: refresh what the paused timers skipped. */
  private caughtUp() {
    if (document.hidden) return
    this.now = Date.now()
    if (!this.server || this.switching) return
    if (this.needsOwnerSetup) {
      void this.syncSetupStatus(this.connectionEpoch, this.server)
      return
    }
    this.telemetryFailures = 0
    void this.refresh()
    void this.refreshTelemetry()
  }

  stop() {
    feedback.disarmIncoming()
    this.desktopRead++
    this.desktopFence++
    this.activityGeneration++
    this.workingActivity = null
    clearInterval(this.pollTimer)
    this.telemetryGuard.invalidate()
    clearTimeout(this.telemetryTimer)
    this.telemetryTimer = undefined
  }

  connectionEpoch = $state(0)
  switching = $state(false)
  connectionError = $state<string | null>(null)
  connectionNotice = $state<string | null>(null)
  /** A first address that could not be saved, so it can be tried again without typing it. */
  refusedAddress = $state<string | null>(null)
  async setServer(url: string) {
    if (this.switching) return
    this.switching = true
    this.connectionError = null
    this.connectionNotice = null
    this.refusedAddress = null
    this.stop()
    trace.clear()
    this.connectionEpoch++
    this.path = []
    this.modal = null
    this.signing = { saved: false, pubkey: null }
    this.undoOffer = null
    this.notice = null
    this.focusRequest = null
    this.homeView = { lead: null, scroll: {} }
    this.desktopControlTicket++
    this.desktopControl = false
    this.desktopRead++
    this.desktopFence++
    this.desktop = null
    this.desktopError = null
    this.displaysRead++
    this.displays = null
    this.displayAccess = 'none'
    this.payload = null
    this.inboxSavedAt = null
    clearInbox(localStorage)
    phone()?.needsYou('')
    this.usage = null
    this.usageOn = false
    this.agentTiles = null
    this.gx10 = null
    this.hasGx10 = false
    this.backend = null
    this.device = null
    this.config = null
    this.error = null
    try {
      this.server = await api.setServer(url)
      this.needsOwnerSetup = readSetupPending(setupStorage(), this.server)
      if (this.server) await this.syncSetupStatus(this.connectionEpoch, this.server)
      // Settings remounts for the new connection; carry its result with it.
      this.connectionNotice = this.server ? 'Saved.' : 'Server address cleared.'
      this.path = [{ name: 'settings' }]
    } catch (e) {
      this.connectionError = errorMessage(e)
      if (!this.server) this.refusedAddress = url
      this.path = [{ name: 'settings' }]
      throw e
    } finally {
      this.signing = await api.signingStatus().catch(() => ({ saved: false, pubkey: null }))
      this.switching = false
      if (this.server && !this.needsOwnerSetup) this.start()
      else this.stop()
    }
  }

  async refreshTelemetry() {
    if (!this.server || this.switching || this.needsOwnerSetup) return
    // Connection-scoped single-flight guard: slow links never pile up overlapping
    // polls, and a slow request from an old server can never block or cancel a new one.
    const flightToken = this.telemetryGuard.tryStart()
    if (flightToken === null) return
    const epoch = this.connectionEpoch
    try {
      // Telemetry failures must not stop projects or threads from loading.
      const quotas = usageEnabled(await this.chatConfig())
      const now = Date.now()
      const fetchVersion = shouldFetchVersion(this.versionFetchedAt, now)
      const [usage, agentTiles, gx10, backend] = await Promise.all([
        quotas ? api.usage().catch(() => null) : null,
        api.agentTiles().catch(() => null),
        api.gx10().catch(() => null),
        fetchVersion ? api.version().catch(() => null) : null,
      ])
      if (epoch !== this.connectionEpoch || !this.telemetryGuard.isCurrent(flightToken) || this.switching || this.needsOwnerSetup) return
      const anyOk = Boolean(usage || agentTiles || gx10 || backend)
      this.telemetryFailures = anyOk ? 0 : this.telemetryFailures + 1
      this.usageOn = quotas
      this.usage = usage
      this.agentTiles = agentTiles
      this.gx10 = gx10
      this.hasGx10 = gx10Known(localStorage, this.server, gx10)
      if (backend) {
        this.backend = backend
        this.versionFetchedAt = now
      }
    } finally {
      const stillCurrent = this.telemetryGuard.finish(flightToken)
      if (stillCurrent && epoch === this.connectionEpoch && this.server && !this.switching && !this.needsOwnerSetup) {
        this.scheduleTelemetry()
      }
    }
  }

  async refreshAfterSend(rootId: string, eventId: string) {
    feedback.noteLocalSend(rootId, eventId)
    const server = this.server
    for (let attempt = 0; attempt < 6 && this.server === server; attempt++) {
      await this.refresh()
      const thread = this.payload?.threads.find(t => t.rootId === rootId)
      if (thread && (thread.lastId === eventId || rootId === eventId)) return
      if (attempt < 5) await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }

  // A response started before Undo may still describe the settled or snoozed state.
  private undoRevision = 0
  // Reads can overlap (the minute timer, a change, a send). One that was asked
  // for before the newest answer on screen is out of date, whatever it says.
  private readsStarted = 0
  private readShown = 0

  async refresh() {
    if (!this.server || this.switching || this.needsOwnerSetup) return
    const epoch = this.connectionEpoch
    const revision = this.undoRevision
    const read = ++this.readsStarted
    const superseded = () =>
      epoch !== this.connectionEpoch || this.switching || this.needsOwnerSetup || revision !== this.undoRevision || read < this.readShown
    let device: DeviceStatus | null = null
    try {
      device = await api.deviceStatus().catch(() => null)
      const payload = await api.triage()
      if (superseded()) return
      this.readShown = read
      if (this.device?.paired && device?.paired === false) trace.clear()
      this.device = device
      this.payload = payload
      this.inboxSavedAt = null
      this.error = null
      this.refused = false
      const viewingRootId = this.route.name === 'thread' ? this.route.rootId : null
      feedback.observeTriage(payload.threads, viewingRootId)
      phone()?.needsYou(needsYouSnapshot(payload, Date.now()))
      void this.keepInbox(epoch, payload)
    } catch (e) {
      if (superseded()) return
      this.error = errorMessage(e)
      // Offline keeps the saved inbox; refused credentials or a lost pairing drop it.
      if (e instanceof ApiError && e.kind === 'auth_rejected') {
        this.refused = true
        // Settings offers to sign in or connect again only once it knows.
        if (device) this.device = device
        void this.refreshSigning()
        phone()?.needsYou('')
        trace.clear()
        this.forgetSavedInbox()
      } else void this.keepInbox(epoch, null)
    }
    await Promise.all([this.refreshDesktop(), this.refreshDisplays()])
  }

  /** A blip keeps the last list; a server without displays, or a refusal, clears it. */
  async refreshDisplays(): Promise<void> {
    if (!this.server) return
    const ticket = ++this.displaysRead
    try {
      const reply = await api.displays()
      if (ticket !== this.displaysRead) return
      const access = displayAccess(reply)
      if (access === null) return
      this.displayAccess = access
      this.displays = access === 'ready' ? { displays: reply.body.displays ?? [], addUrl: reply.body.addUrl ?? '' } : null
    } catch {
      // Offline, or nothing to sign with: the list stays as it was.
    }
  }

  async refreshDesktop(): Promise<boolean> {
    if (!this.server) {
      this.desktop = null
      return false
    }
    if (this.desktopControl) return false
    const ticket = ++this.desktopRead
    const server = this.server
    try {
      const reply = await api.desktopStatus()
      if (ticket !== this.desktopRead || server !== this.server || this.desktopControl) return false
      const next = nextStatus(this.desktop, reply)
      if (desktopIdentity(next) !== desktopIdentity(this.desktop)) this.desktopFence++
      this.desktop = next
      if (reply.status !== 200) {
        this.desktopError = reply.status === 401 || reply.status === 403
          ? 'Desktop access is not granted on this device.'
          : 'Desktop status unavailable. Last state may be out of date. Stop still works.'
        return false
      }
      this.desktopError = null
      return true
    } catch {
      if (ticket !== this.desktopRead || server !== this.server || this.desktopControl) return false
      this.desktopError = 'Desktop status unavailable. Last state may be out of date. Stop still works.'
      return false
    }
  }

  async refreshSigning() {
    this.signing = await api.signingStatus().catch(() => this.signing)
  }

  async chatConfig(): Promise<ChatConfig | null> {
    if (this.config && Date.now() - this.config.at < 5 * 60_000) return this.config.value
    try {
      const epoch = this.connectionEpoch
      const value = await api.chatConfig()
      if (epoch !== this.connectionEpoch || this.switching) return null
      this.config = { value, at: Date.now() }
      return value
    } catch {
      return null
    }
  }

  /** The latest settle or snooze, undoable while its toast shows (T3 Code's
   *  pattern, agreed 2026-10-30). The server allows a minute of slack. */
  undoOffer = $state<{ id: number; label: string; rootId: string } | null>(null)
  private undoSeq = 0

  offerUndo(label: string, rootId: string) {
    const offer = { id: ++this.undoSeq, label, rootId }
    this.undoOffer = offer
    setTimeout(() => {
      if (this.undoOffer?.id === offer.id) this.undoOffer = null
    }, UNDO_MS)
  }

  async undo() {
    const offer = this.undoOffer
    if (!offer) return
    this.undoRevision++
    this.undoOffer = null
    try {
      const reply = await api.triageAction({ action: 'undo', rootIds: [offer.rootId] })
      const refused = (reply?.refused as string[] | undefined) ?? []
      const wasRefused = refused.includes(offer.rootId)
      this.notice = wasRefused ? 'Too late to undo: the thread changed.' : 'Undone'
      feedback.play(wasRefused ? 'failed' : 'undo')
    } catch (e) {
      this.notice = errorMessage(e)
      feedback.play('failed')
    }
    await this.refresh()
  }

  /** Navigation replaces the path array, even when returning to the same root.
   *  Only the original screen can advance after a successful write and refresh. */
  captureAdvance() {
    const path = this.path
    const epoch = this.connectionEpoch
    const revision = this.undoRevision
    return () => this.path === path && !this.modal && !this.switching &&
      epoch === this.connectionEpoch && revision === this.undoRevision
  }

  /** Run a triage action, then reload. Failures show as a notice. With
   *  `undoRoot`, an Undo toast follows a success. */
  async perform(label: string, work: () => Promise<unknown>, undoRoot?: string): Promise<boolean> {
    const epoch = this.connectionEpoch
    try {
      await work()
      if (epoch !== this.connectionEpoch || this.switching) return false
      this.notice = label
      feedback.play('settled')
      if (undoRoot) this.offerUndo(label, undoRoot)
      await this.refresh()
      return true
    } catch (e) {
      if (epoch !== this.connectionEpoch || this.switching) return false
      this.notice = errorMessage(e)
      feedback.play('failed')
      await this.refresh()
      return false
    }
  }

  settleThread(thread: TriageThread, item: { rootId: string; upTo: string; upToAt: string }) {
    return this.perform('Settled', () => api.triageAction({ action: 'settle', items: [item] }), thread.rootId)
  }
  snoozeThread(thread: TriageThread, preset: string) {
    return this.perform('Snoozed', () => api.triageAction({ action: 'snooze', rootIds: [thread.rootId], preset }), thread.rootId)
  }
  snoozeThreadUntil(thread: TriageThread, until: string) {
    return this.perform('Snoozed', () => api.triageAction({ action: 'snooze', rootIds: [thread.rootId], until }), thread.rootId)
  }
  wakeThread(target: string | { rootId: string }) {
    const id = typeof target === 'string' ? target : target.rootId
    return this.perform('Woken', () => api.triageAction({ action: 'wake', rootIds: [id] }))
  }
}

export const hive = new Hive()
export type { ThreadEvent }
