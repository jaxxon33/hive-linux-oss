import { describe, expect, it } from 'vitest'
import {
  ageLabel,
  emptyFrame,
  frameAge,
  shownFrameCurrent,
  statusWarnings,
  agentHolds,
  canResume,
  frameCurrent,
  holderLine,
  isStale,
  keepFrame,
  nextFrame,
  nextStatus,
  resumeSummary,
  showsTile,
  stopSummary,
  type DesktopFrame,
  type DesktopHttp,
  type DesktopStatus,
} from './desktop'

const status = (over: Partial<DesktopStatus> = {}): DesktopStatus => ({
  enabled: true,
  state: 'agent',
  holder: 'Cursor',
  epoch: 'epoch-1',
  gen: 4,
  ...over,
})

const http = (code: number, body: DesktopHttp['body']): DesktopHttp => ({ status: code, body })

describe('desktop live view', () => {
  it('shows the tile only when the feature is on', () => {
    expect(showsTile(http(200, status()))).toBe(true)
    expect(nextStatus(status(), http(200, { enabled: false }))).toBeNull()
    expect(nextStatus(status(), http(403, { error: 'no' }))).toBeNull()
    expect(nextStatus(status(), http(502, {}))?.state).toBe('agent')
  })

  it('drops a frame from an older epoch or generation', () => {
    const frame = (over: Partial<DesktopFrame> = {}): DesktopFrame => ({
      status: 200,
      epoch: 'epoch-1',
      gen: 4,
      state: 'agent',
      ageMs: 200,
      jpegBase64: 'qq==',
      ...over,
    })
    expect(frameCurrent(status(), frame())).toBe(true)
    expect(frameCurrent(status(), frame({ gen: 5 }))).toBe(false)
    expect(frameCurrent(status(), frame({ epoch: 'other' }))).toBe(false)
    expect(frameCurrent(status(), frame({ gen: 3 }))).toBe(false)
    expect(frameCurrent(status({ epoch: 'bad epoch' }), frame({ epoch: 'bad epoch' }))).toBe(false)
  })

  it('keeps the picture across a temporary empty reply', () => {
    expect(keepFrame('rate_limited')).toBe(true)
    expect(keepFrame('no_display')).toBe(false)
    const previous = nextFrame(emptyFrame(), status(), { status: 200, jpegBase64: 'qq==', epoch: 'epoch-1', gen: 4, state: 'agent', ageMs: 200 }, 1000)
    expect(nextFrame(previous, status(), { status: 204, reason: 'rate_limited' }, 1100)).toEqual(previous)
    const missing = nextFrame(previous, status(), { status: 204, reason: 'no_display' })
    expect(missing.jpegBase64).toBeNull()
    expect(missing.note).toBe('No picture.')
    expect(missing.identity).toBe(previous.identity)
    expect(nextFrame(previous, null, { status: 200, jpegBase64: 'aa==', epoch: 'epoch-1', gen: 4 }).jpegBase64).toBeNull()
  })

  it('words the holder, the age, and resume', () => {
    expect(ageLabel(280)).toBe('updated 0s ago')
    expect(holderLine(status())).toBe('Agent · Cursor')
    expect(agentHolds(status())).toBe(true)
    expect(canResume(status({ state: 'stopped', resume_available: true }), true)).toBe(true)
    expect(canResume(status({ state: 'stopped', resume_available: false }), true)).toBe(false)
    expect(canResume(status({ state: 'stopped' }), true)).toBe(false)
    expect(canResume(status({ state: 'stopped' }), false)).toBe(false)
    expect(canResume(status(), true)).toBe(false)
  })

  it('does not call an unknown stop or a stale resume a success', () => {
    const stopped = stopSummary(http(200, { ok: true, state: 'stopped', persisted: false, draining: true, uncontained: true, reconciled: true }))
    expect(stopped).toBe('Stopped. Still shutting down. Not saved yet. Not fully contained. Confirmed after a slow stop.')
    const unknown = stopSummary(http(504, { outcome: 'unknown', observed_state: 'agent' }))
    expect(unknown).toBe("Stop didn't confirm. Last state: agent.")
    expect(unknown.startsWith('Stopped')).toBe(false)
    const stale = http(409, { code: 'stale_owner_request' })
    expect(isStale(stale)).toBe(true)
    expect(resumeSummary(stale)).toBe('The desktop changed. Look again before resuming.')
    expect(resumeSummary(http(200, { ok: true, state: 'free' }))).toBe('Resumed.')
  })
})


describe('desktop picture freshness', () => {
  const picture: DesktopFrame = { status: 200, epoch: 'epoch-1', gen: 4, state: 'agent', ageMs: 200, jpegBase64: 'qq==' }
  const shown = nextFrame(emptyFrame(), status(), picture, 1000)

  it('never retains a picture across an authority, holder or display change', () => {
    for (const changed of [status({ epoch: 'new' }), status({ gen: 5 }), status({ state: 'stopped' }), status({ holder: 'other' }), status({ display: { instance_id: 'new' } })]) {
      expect(nextFrame(shown, changed, { status: 204, reason: 'rate_limited' }, 1100).jpegBase64).toBeNull()
      expect(nextFrame(shown, changed, { status: 502 }, 1100).jpegBase64).toBeNull()
    }
  })

  it('advances age while retained and expires after three seconds', () => {
    expect(frameAge(shown, 3300)).toBe(2500)
    expect(shownFrameCurrent(shown, status(), 3300)).toBe(true)
    expect(shownFrameCurrent(shown, status(), 4000)).toBe(false)
    expect(nextFrame(shown, status(), { status: 204, reason: 'rate_limited' }, 4000).jpegBase64).toBeNull()
    expect(nextFrame(shown, status(), { status: 502 }, 1100).note).toContain('unavailable')
  })

  it('refuses mismatched display/state and absent or invalid ages', () => {
    const displayed = status({ display: { instance_id: 'd1' } })
    expect(frameCurrent(displayed, { ...picture, displayId: 'd1' })).toBe(true)
    expect(frameCurrent(displayed, { ...picture, displayId: 'd2' })).toBe(false)
    expect(frameCurrent(status(), { ...picture, state: 'stopped' })).toBe(false)
    expect(frameCurrent(status(), { ...picture, ageMs: null })).toBe(false)
    expect(frameCurrent(status(), { ...picture, ageMs: NaN })).toBe(false)
  })

  it('reports faults independently of a local Stop receipt', () => {
    const warnings = statusWarnings(status({ state: 'stopped', uncontained: true, persist_ok: false, egress_ok: false, frame_capture: 'unproven' }))
    expect(warnings).toEqual(['Stopped, but not fully contained.', 'Not saved yet.', 'Transport unavailable.', 'Picture capture is unproven.'])
    expect(statusWarnings(status({ frame_capture: 'failed' }))).toEqual(['Picture capture is failed.'])
    expect(statusWarnings(status({ frame_capture: ' idle ' }))).toEqual([])
    expect(statusWarnings(status({ state: 'draining' }))).toEqual(['Shutting down.'])
    expect(statusWarnings(status())).toEqual([])
  })
})
