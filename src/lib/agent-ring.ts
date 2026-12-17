import type { AgentQuota } from './types'
import { pace, resetCountdown } from './usage'

/** What the ring round an agent's badge shows. Owner request (2026-12-14): the
 *  share of its pool already used, like the Quota Monitor bars, with a white
 *  tick at how far through the window we are (`pace`, 0–1, when known).
 *  A red ring while the pool is blocked. Free local models and unknown pools
 *  have no ring. */
export type TileRing =
  | { kind: 'used'; fraction: number; pace: number | null; label: string }
  | { kind: 'blocked'; label: string }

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
  const used = 100 - Math.min(100, Math.max(0, quota.left))
  const live = reset > now
  const resets = live ? until(quota.resetsAt, now) : null
  const tick = live
    ? pace({ label: '', value: used, unit: 'percent', resetsAt: quota.resetsAt, windowSeconds: quota.windowSeconds }, now)
    : null
  const small = quota.small ? ' (small pool)' : ''
  return {
    kind: 'used',
    fraction: used / 100,
    pace: tick ? tick.elapsed / 100 : null,
    label: `${quota.poolTitle}${small}: ${Math.round(used)}% used${resets ? `, resets in ${resets}` : ''}`,
  }
}

export function quotaFor(agents: AgentQuota[] | undefined, pubkey: string): AgentQuota | undefined {
  const key = pubkey.toLowerCase()
  return agents?.find((a) => a.pubkey === key)
}
