import { describe, expect, it } from 'vitest'
import {
  TelemetryFlightGuard,
  TELEMETRY_MAX_BACKOFF_MS,
  TELEMETRY_POLL_MS,
  VERSION_REFRESH_MS,
  nextTelemetryDelay,
  shouldFetchVersion,
} from './telemetry-poll'

describe('telemetry-poll (P1-18)', () => {
  it('uses 30s steady-state polling and backs off exponentially up to 120s on failures', () => {
    expect(nextTelemetryDelay(0)).toBe(TELEMETRY_POLL_MS)
    expect(nextTelemetryDelay(1)).toBe(60_000)
    expect(nextTelemetryDelay(2)).toBe(TELEMETRY_MAX_BACKOFF_MS)
    expect(nextTelemetryDelay(5)).toBe(TELEMETRY_MAX_BACKOFF_MS)
    expect(nextTelemetryDelay(-2)).toBe(TELEMETRY_POLL_MS)
  })

  it('fetches /api/version once per connection and then at most every 5 minutes', () => {
    expect(shouldFetchVersion(null, 1_000)).toBe(true)
    expect(shouldFetchVersion(1_000, 1_000 + 10_000)).toBe(false)
    expect(shouldFetchVersion(1_000, 1_000 + VERSION_REFRESH_MS - 1)).toBe(false)
    expect(shouldFetchVersion(1_000, 1_000 + VERSION_REFRESH_MS)).toBe(true)
  })
})

describe('TelemetryFlightGuard', () => {
  it('deduplicates overlapping polls within the same connection', () => {
    const guard = new TelemetryFlightGuard()
    const first = guard.tryStart()
    expect(first).not.toBeNull()
    expect(guard.tryStart()).toBeNull()
    expect(guard.finish(first!)).toBe(true)
    expect(guard.tryStart()).not.toBeNull()
  })

  it('prevents a slow stale poll from blocking or cancelling a new server connection', () => {
    const guard = new TelemetryFlightGuard()
    const oldToken = guard.tryStart()!
    expect(oldToken).toBe(0)

    // Switch server -> stop() invalidates the previous generation.
    guard.invalidate()

    // New server can poll immediately even while old request is still hanging.
    const newToken = guard.tryStart()
    expect(newToken).toBe(1)
    expect(guard.isCurrent(oldToken)).toBe(false)
    expect(guard.isCurrent(newToken!)).toBe(true)

    // Old request finishes while new request is still running: must not clear new slot or reschedule.
    expect(guard.finish(oldToken)).toBe(false)
    expect(guard.tryStart()).toBeNull()

    // New request finishes: frees its slot and signals caller to schedule next poll.
    expect(guard.finish(newToken!)).toBe(true)
    expect(guard.tryStart()).toBe(1)
  })
})
