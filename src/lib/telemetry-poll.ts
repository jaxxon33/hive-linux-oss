/** Steady-state interval between background telemetry polls when visible. */
export const TELEMETRY_POLL_MS = 30_000
/** Upper bound for exponential backoff when consecutive telemetry polls fail. */
export const TELEMETRY_MAX_BACKOFF_MS = 120_000
/** Minimum interval between `/api/version` checks (version only changes on deploy). */
export const VERSION_REFRESH_MS = 300_000

/**
 * Computes the next telemetry polling delay in milliseconds.
 * Healthy polls run every 30s; consecutive all-failed polls double up to 120s.
 */
export function nextTelemetryDelay(consecutiveFailures: number): number {
  const failures = Math.max(0, Math.floor(consecutiveFailures))
  if (failures === 0) return TELEMETRY_POLL_MS
  return Math.min(TELEMETRY_POLL_MS * 2 ** failures, TELEMETRY_MAX_BACKOFF_MS)
}

/**
 * Returns true when `/api/version` has never been fetched for the current server
 * connection or the cache window has elapsed.
 */
export function shouldFetchVersion(lastFetchedAt: number | null, now: number): boolean {
  if (lastFetchedAt === null) return true
  return now - lastFetchedAt >= VERSION_REFRESH_MS
}

/**
 * Connection-scoped single-flight guard for background telemetry polls.
 *
 * Each connection/start cycle gets its own generation so a slow request from a
 * previous server can never block a new server's poll or cancel its timer.
 */
export class TelemetryFlightGuard {
  private generation = 0
  private inFlightGeneration: number | null = null

  /** Invalidates any in-flight poll (call on stop() or server switch). */
  invalidate(): number {
    this.generation += 1
    return this.generation
  }

  /** Acquires the single-flight slot for the current generation, or returns null if busy. */
  tryStart(): number | null {
    if (this.inFlightGeneration === this.generation) return null
    this.inFlightGeneration = this.generation
    return this.generation
  }

  /** True only while `token` still belongs to the active generation. */
  isCurrent(token: number): boolean {
    return token === this.generation
  }

  /** Releases the slot only if `token` still owns it, returning whether `token` is still current. */
  finish(token: number): boolean {
    if (this.inFlightGeneration === token) {
      this.inFlightGeneration = null
    }
    return token === this.generation
  }
}
