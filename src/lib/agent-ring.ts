import type { AgentQuota } from './types'
import { resetCountdown } from './usage'

/** What the ring round an idle agent's badge shows (Paul, 2026-12-13): the
 *  share of its pool left, or a red ring while the pool is blocked. Free
 *  local models and unknown pools have no ring. */
export type TileRing = { kind: 'left'; fraction: number; label: string } | { kind: 'blocked'; label: string }

const until = (iso: string | null, now: number) =>
  iso ? resetCountdown({ label: '', value: 0, unit: 'percent', resetsAt: iso }, now) : null

export function tileRing(quota: AgentQuota | undefined | null, now: number): TileRing | null {
  if (!quota || quota.free) return null
  const reset = quota.resetsAt ? Date.parse(quota.resetsAt) : NaN
  if (quota.blocked) {
    // Past its reset the reading is stale until the next refresh.
    if (reset <= now) return null
    const back = until(quota.resetsAt, now)
    return { kind: 'blocked', label: `${quota.poolTitle}: out of quota${back ? `, back in ${back}` : ''}` }
  }
  if (quota.left === null || !Number.isFinite(quota.left)) return null
  const left = Math.min(100, Math.max(0, quota.left))
  const resets = reset > now ? until(quota.resetsAt, now) : null
  const small = quota.small ? ' (small pool)' : ''
  return {
    kind: 'left',
    fraction: left / 100,
    label: `${quota.poolTitle}${small}: ${Math.round(left)}% left${resets ? `, resets in ${resets}` : ''}`,
  }
}

export function quotaFor(agents: AgentQuota[] | undefined, pubkey: string): AgentQuota | undefined {
  const key = pubkey.toLowerCase()
  return agents?.find((a) => a.pubkey === key)
}
