import { describe, expect, it } from 'vitest'
import {
  ageLabel,
  emptyFrame,
  frameAge,
  shownFrameCurrent,
  statusWarnings,
  agentHolds,
  canResume,
  captureIsOlder,
  sameCapture,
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

describe('desktop capture-time ordering', () => {
  const baseStatus = () => status({ display: { instance_id: 'disp-a' } })
  const frame = (over: Partial<DesktopFrame> = {}): DesktopFrame => ({
    status: 200,
    epoch: 'epoch-1',
    gen: 4,
    state: 'agent',
    displayId: 'disp-a',
    ageMs: 200,
    jpegBase64: 'newer==',
    capturedAt: '2026-10-17T00:00:02.000Z',
    ...over,
  })

  it('drops an older x-desktop-captured-at frame inside the same epoch, generation and display', () => {
    const current = nextFrame(emptyFrame(), baseStatus(), frame(), 1000)
    const older = nextFrame(current, baseStatus(), frame({ jpegBase64: 'older==', ageMs: 100, capturedAt: '2026-10-17T00:00:01.000Z' }), 1500)
    expect(older).toEqual(current)
    expect(older.jpegBase64).toBe('newer==')
    expect(older.capturedAt).toBe('2026-10-17T00:00:02.000Z')
    expect(older.receivedAt).toBe(1000)
  })

  it('keeps the existing frame without resetting age when the identical capture arrives again', () => {
    const current = nextFrame(emptyFrame(), baseStatus(), frame(), 1000)
    const repeated = nextFrame(current, baseStatus(), frame({ jpegBase64: 'newer==', ageMs: 50 }), 1600)
    expect(repeated).toEqual(current)
    expect(repeated.receivedAt).toBe(1000)

    const afterBlip = nextFrame(current, baseStatus(), { status: 502 }, 1500)
    expect(afterBlip.note).toContain('unavailable')
    const recoveredSame = nextFrame(afterBlip, baseStatus(), frame(), 1700)
    expect(recoveredSame.note).toBeNull()
    expect(recoveredSame.receivedAt).toBe(1000)
  })

  it('adopts a newer capture in the same epoch and an earlier clock after an epoch or generation change', () => {
    const current = nextFrame(emptyFrame(), baseStatus(), frame(), 1000)
    const newer = nextFrame(current, baseStatus(), frame({ jpegBase64: 'freshest==', capturedAt: '2026-10-17T00:00:03.000Z' }), 1500)
    expect(newer.jpegBase64).toBe('freshest==')
    expect(newer.capturedAt).toBe('2026-10-17T00:00:03.000Z')
    expect(newer.receivedAt).toBe(1500)

    const restarted = status({ epoch: 'epoch-2', gen: 1, display: { instance_id: 'disp-a' } })
    const restartFrame = nextFrame(newer, restarted, frame({
      epoch: 'epoch-2',
      gen: 1,
      jpegBase64: 'restarted==',
      capturedAt: '2026-10-17T00:00:01.000Z',
    }), 2000)
    expect(restartFrame.jpegBase64).toBe('restarted==')
    expect(restartFrame.capturedAt).toBe('2026-10-17T00:00:01.000Z')

    const nextGen = status({ epoch: 'epoch-2', gen: 2, display: { instance_id: 'disp-a' } })
    const nextGenFrame = nextFrame(restartFrame, nextGen, frame({
      epoch: 'epoch-2',
      gen: 2,
      jpegBase64: 'gen2==',
      capturedAt: '2026-10-17T00:00:00.500Z',
    }), 2200)
    expect(nextGenFrame.jpegBase64).toBe('gen2==')
  })

  it('ignores absent or non-ISO capture headers so older servers keep working', () => {
    expect(captureIsOlder('2026-10-17T00:00:02.000Z', '2026-10-17T00:00:01.000Z')).toBe(true)
    expect(captureIsOlder('2026-10-17T00:00:02.000Z', 'not-a-timestamp')).toBe(false)
    expect(captureIsOlder(null, '2026-10-17T00:00:01.000Z')).toBe(false)
    expect(sameCapture(null, null)).toBe(false)
    expect(sameCapture('2026-10-17T00:00:02.000Z', '2026-10-17T00:00:02.000Z')).toBe(true)

    const current = nextFrame(emptyFrame(), baseStatus(), frame({ capturedAt: null, jpegBase64: 'a==' }), 1000)
    const next = nextFrame(current, baseStatus(), frame({ capturedAt: null, jpegBase64: 'b==' }), 1400)
    expect(next.jpegBase64).toBe('b==')
  })
})
