import { describe, expect, it } from 'vitest'
import {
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
