/** Hive desktop live view. Matches hive-api `/api/desktop` (snake_case). */

export interface DesktopStatus {
  enabled: boolean
  state?: string | null
  holder?: string | null
  epoch?: string | null
  gen?: number | null
  frame_age_ms?: number | null
  persist_ok?: boolean | null
  resume_available?: boolean | null
  control_origin?: string | null
  display?: { instance_id: string; name?: string | null } | null
  uncontained?: unknown
  egress_ok?: boolean | null
  frame_capture?: string | null
}

export interface DesktopHttp {
  status: number
  body: Partial<DesktopStatus> & {
    ok?: boolean
    error?: string
    code?: string
    outcome?: string
    observed_state?: string
    draining?: boolean
    persisted?: boolean | null
    uncontained?: unknown
    reconciled?: boolean
  }
}

export interface DesktopFrame {
  status: number
  reason?: string | null
  epoch?: string | null
  gen?: number | null
  state?: string | null
  ageMs?: number | null
  jpegBase64?: string | null
  displayId?: string | null
  capturedAt?: string | null
}

export interface ShownFrame {
  jpegBase64: string | null
  ageMs: number | null
  note: string | null
  identity: string | null
  receivedAt: number | null
  capturedAt: string | null
}

export function showsTile(http: DesktopHttp | null | undefined): boolean {
  return !!http && http.status === 200 && http.body?.enabled === true && typeof http.body.state === 'string'
}

/** A refusal hides the tile. A blip keeps the last status. */
export function nextStatus(previous: DesktopStatus | null, http: DesktopHttp | null): DesktopStatus | null {
  if (!http) return previous
  if (http.status === 401 || http.status === 403) return null
  if (http.status === 200 && http.body?.enabled === true && typeof http.body.state === 'string') {
    return { ...http.body, enabled: true }
  }
  if (http.status === 200) return null
  return previous
}

export function validEpoch(epoch: string | null | undefined): epoch is string {
  return !!epoch && epoch.length >= 1 && epoch.length <= 64 && /^[A-Za-z0-9_-]+$/.test(epoch)
}

export function frameCurrent(status: DesktopStatus, frame: DesktopFrame): boolean {
  if (frame.status !== 200 || !frame.jpegBase64) return false
  if (!validEpoch(status.epoch) || frame.epoch !== status.epoch) return false
  if (typeof status.gen !== 'number' || typeof frame.gen !== 'number') return false
  if (frame.gen !== status.gen || frame.state !== status.state) return false
  if (status.display?.instance_id && frame.displayId !== status.display.instance_id) return false
  return frame.ageMs != null && Number.isFinite(frame.ageMs) && frame.ageMs >= 0
}

export function keepFrame(reason: string | null | undefined): boolean {
  return reason === 'rate_limited' || reason === 'superseded' || reason === 'control_in_progress' || reason === 'capture_cancelled'
}

export function ageLabel(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null
  return `updated ${Math.floor(ms / 1000)}s ago`
}

export function holderLine(status: DesktopStatus): string {
  const holder = status.holder?.trim()
  const named = holder ? holder : null
  switch (status.state) {
    case 'free':
      return 'Free'
    case 'agent':
      return named ? `Agent · ${named}` : 'Agent'
    case 'human':
      return named ? `Human · ${named}` : 'Human'
    case 'stopped':
      return 'Stopped'
    case 'draining':
      return 'Shutting down'
    default:
      return status.state || 'Desktop'
  }
}

export function agentHolds(status: DesktopStatus): boolean {
  return status.state === 'agent'
}

export function canResume(status: DesktopStatus | null, ownerApp: boolean): boolean {
  return !!ownerApp && status?.resume_available === true && status.state === 'stopped' && validEpoch(status.epoch) && typeof status.gen === 'number'
}

export function stopSummary(http: DesktopHttp): string {
  const body = http.body ?? {}
  if (http.status === 504 || body.outcome === 'unknown') {
    const observed = typeof body.observed_state === 'string' ? body.observed_state : 'unknown'
    return `Stop didn't confirm. Last state: ${observed}.`
  }
  if (http.status === 200 && body.ok === true) {
    const parts = ['Stopped.']
    if (body.draining === true) parts.push('Still shutting down.')
    if (body.persisted === false) parts.push('Not saved yet.')
    if (body.uncontained != null && body.uncontained !== false) parts.push('Not fully contained.')
    if (body.reconciled === true) parts.push('Confirmed after a slow stop.')
    return parts.join(' ')
  }
  return typeof body.error === 'string' ? body.error : `HTTP ${http.status}`
}

export function resumeSummary(http: DesktopHttp): string {
  const body = http.body ?? {}
  if (http.status === 409 || body.code === 'stale_owner_request') return 'The desktop changed. Look again before resuming.'
  if (http.status === 504 || body.outcome === 'unknown') {
    const observed = typeof body.observed_state === 'string' ? body.observed_state : 'unknown'
    return `Resume didn't confirm. Last state: ${observed}.`
  }
  if (http.status === 200 && body.ok === true) return 'Resumed.'
  return typeof body.error === 'string' ? body.error : `HTTP ${http.status}`
}

export function isStale(http: DesktopHttp): boolean {
  return http.status === 409 || http.body?.code === 'stale_owner_request'
}

/** Identity of the observation the displayed picture belongs to. */
export function desktopIdentity(status: DesktopStatus | null): string | null {
  if (!status) return null
  return JSON.stringify([status.epoch, status.gen, status.state, status.holder ?? null, status.display?.instance_id ?? null])
}

export function emptyFrame(note: string | null = null): ShownFrame {
  return { jpegBase64: null, ageMs: null, note, identity: null, receivedAt: null, capturedAt: null }
}

export function frameAge(frame: ShownFrame, now: number): number | null {
  if (frame.ageMs == null || frame.receivedAt == null) return null
  return frame.ageMs + Math.max(0, now - frame.receivedAt)
}

export function shownFrameCurrent(frame: ShownFrame, status: DesktopStatus | null, now: number): boolean {
  const age = frameAge(frame, now)
  return !!frame.jpegBase64 && frame.identity === desktopIdentity(status) && age != null && age <= 3000
}

export function statusWarnings(status: DesktopStatus | null): string[] {
  if (!status) return []
  const warnings = []
  if (status.state === 'draining') warnings.push('Shutting down.')
  if (status.uncontained != null && status.uncontained !== false) {
    warnings.push(status.state === 'stopped' ? 'Stopped, but not fully contained.' : 'Not fully contained.')
  }
  if (status.persist_ok === false) warnings.push('Not saved yet.')
  if (status.egress_ok === false) warnings.push('Transport unavailable.')
  const capture = status.frame_capture?.trim()
  if (capture && capture !== 'idle') warnings.push(`Picture capture is ${capture}.`)
  return warnings
}

/** ISO-8601 capture times sort in time order. Anything else is not compared. */
export function captureIsOlder(held: string | null | undefined, incoming: string | null | undefined): boolean {
  if (!held || !incoming || !held.includes('T') || !incoming.includes('T')) return false
  return incoming < held
}

export function sameCapture(held: string | null | undefined, incoming: string | null | undefined): boolean {
  return !!held && !!incoming && held === incoming
}

export function nextFrame(previous: ShownFrame, status: DesktopStatus | null, frame: DesktopFrame, now = performance.now()): ShownFrame {
  if (!status) return emptyFrame()
  const identity = desktopIdentity(status)
  if (frameCurrent(status, frame)) {
    if (shownFrameCurrent(previous, status, now)) {
      if (captureIsOlder(previous.capturedAt, frame.capturedAt)) return previous
      if (sameCapture(previous.capturedAt, frame.capturedAt)) return previous.note ? { ...previous, note: null } : previous
    }
    return {
      jpegBase64: frame.jpegBase64 ?? null,
      ageMs: frame.ageMs ?? null,
      note: null,
      identity,
      receivedAt: now,
      capturedAt: frame.capturedAt ?? null,
    }
  }
  const blank = (note: string | null = null): ShownFrame => ({ ...emptyFrame(note), identity })
  const retained = shownFrameCurrent(previous, status, now) ? previous : blank()
  if (frame.status === 204 && keepFrame(frame.reason)) return retained
  if (frame.status === 204) {
    const note = frame.reason === 'no_display' ? 'No picture.' : frame.reason === 'draining' ? 'Shutting down.' : null
    return blank(note)
  }
  return { ...retained, note: 'Picture unavailable. Stop still works.' }
}
