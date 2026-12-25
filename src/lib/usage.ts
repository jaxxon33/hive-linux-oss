// Quota rendering rules, ported from Telemetry.swift (same window/pacing rules as Buzz UI).
import { parse } from './dates'
import { theme } from './theme.svelte'
import { PALETTE } from './tone'
import type { ChatConfig, Gx10Activity, UsageMetric, UsagePayload, UsageProvider } from './types'

const HEADER_ORDER = ['claude-code', 'codex', 'cursor', 'cursor-grok-bot']

/** Quotas show only when the server says an owner-configured feed is set up. */
export const usageEnabled = (config: Pick<ChatConfig, 'usageConfigured'> | null) => config?.usageConfigured === true

/** Every working provider in the feed: the familiar ones first, then the rest in feed order. */
export function headerProviders(usage: UsagePayload | null): UsageProvider[] {
  if (!usage) return []
  const rank = (id: string) => {
    const i = HEADER_ORDER.indexOf(id)
    return i === -1 ? HEADER_ORDER.length : i
  }
  return usage.providers
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => p.status === 'ok')
    .sort((a, b) => rank(a.p.id) - rank(b.p.id) || a.index - b.index)
    .map(({ p }) => p)
}

export function providerTitle(p: UsageProvider): string {
  switch (p.id) {
    case 'claude-code':
      return 'Claude'
    case 'codex':
      return 'Codex'
    case 'cursor':
      return 'Cursor'
    case 'cursor-grok-bot':
      return 'Grok Bot'
    default:
      return p.label || p.id
  }
}

/** The meter shown on the home screen: the provider's longest metered period. */
export function headline(p: UsageProvider): UsageMetric | undefined {
  let preferred: string[]
  switch (p.id) {
    case 'cursor':
      // Cursor Models (Auto) is the main bucket; Other Models is detail-only.
      preferred = ['Cursor Models', 'Other Models']
      break
    case 'cursor-grok-bot':
      preferred = ['Weekly', 'Model-cost equivalent', 'Included-plan usage', 'Events']
      break
    default: {
      let longest: UsageMetric | undefined
      for (const m of p.metrics) {
        if (m.unit !== 'percent' || !m.windowSeconds) continue
        // First wins on ties, so "Weekly" beats "Weekly · Opus".
        if (!longest || m.windowSeconds > (longest.windowSeconds ?? 0)) longest = m
      }
      if (longest) return longest
      preferred = ['1wk window', 'Weekly', '5h window', 'Month to date']
    }
  }
  for (const label of preferred) {
    const m = p.metrics.find((m) => m.label === label)
    if (m) return m
  }
  return p.metrics[0]
}

/** Other meters raised on the home screen once this much is used. */
export const ALERT_PERCENT = 80

/** Non-headline percent meters at ALERT_PERCENT or more, highest first. */
export function secondaryAlerts(p: UsageProvider, main: UsageMetric | undefined, now: number): UsageMetric[] {
  return p.metrics
    .filter((m) => m !== main && m.unit === 'percent' && m.value >= ALERT_PERCENT)
    .filter((m) => {
      const reset = parse(m.resetsAt)
      return reset === null || reset > now
    })
    .sort((a, b) => b.value - a.value)
}

/** "5h window" -> "5h", "Weekly · Opus" -> "Opus", "Other Models" -> "Other". */
export function shortLabel(label: string): string {
  const sub = label.split(' · ')[1]
  if (sub) return sub
  return label.replace(/ window$/, '').replace(/ Models$/, '')
}

/** A healthy short window must never hide an exhausted weekly bucket. */
export function exhausted(p: UsageProvider, now = Date.now()): boolean {
  return p.metrics.some((m) => {
    const reset = parse(m.resetsAt)
    return m.unit === 'percent' && m.value >= 100 && (reset === null || reset > now)
  })
}

export const usedPercent = (m: UsageMetric): number | null =>
  m.unit === 'percent' ? Math.min(100, Math.max(0, m.value)) : null

export function formatMetric(m: UsageMetric): string {
  const pct = usedPercent(m)
  if (pct !== null) return `${Math.round(pct)}% used`
  if (m.unit === 'usd') return `${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(m.value)} used`
  return `${new Intl.NumberFormat('en-US').format(m.value)} ${m.unit} used`
}

export type UsageLevel = 'under' | 'onTrack' | 'over' | 'critical' | 'none'

/** Bar colour by pace (same as Apple's QuotaMetricView). */
export const levelColour = (l: UsageLevel): string =>
  ({ under: theme.light ? '#1e1e2e' : '#fff', onTrack: PALETTE.green, over: PALETTE.yellow, critical: PALETTE.red, none: '#7f849c' })[l]

export const LEVEL_TITLES: Record<UsageLevel, string> = {
  under: 'Well under pace',
  onTrack: 'On track',
  over: 'Ahead of pace',
  critical: 'Likely to exhaust early',
  none: 'No pace signal',
}

export interface UsagePace {
  elapsed: number
  projected: number
  reliable: boolean
  level: UsageLevel
}

export function pace(m: UsageMetric, now: number): UsagePace | null {
  const used = usedPercent(m)
  const seconds = m.windowSeconds
  const reset = parse(m.resetsAt)
  if (used === null || !seconds || seconds <= 0 || reset === null) return null
  const start = parse(m.startsAt)
  const explicit = start !== null && start < reset
  const fraction = explicit ? (now - start!) / (reset - start!) : (seconds - (reset - now) / 1000) / seconds
  if (!(fraction > 0) || (!explicit && fraction < 0.01)) return null
  const elapsed = Math.min(100, Math.max(0, fraction * 100))
  const projected = Math.min(999, Math.round((used / elapsed) * 100))
  const reliable = elapsed >= 10
  let level: UsageLevel
  if (projected >= 125) level = reliable ? 'critical' : 'over'
  else if (used > elapsed + 8) level = 'over'
  else if (used < elapsed - 8) level = 'under'
  else level = 'onTrack'
  return { elapsed, projected, reliable, level }
}

export function level(m: UsageMetric, now: number): UsageLevel {
  return pace(m, now)?.level ?? (m.unit === 'percent' && m.value >= 90 ? 'critical' : 'none')
}

/** From here the quota chip also shows when it resets. The colour stays on
 *  pace: the owner uses every last token (2026-10-09). */
export const NEARLY_USED = 90

export function resetCountdown(m: UsageMetric, now: number): string | null {
  const reset = parse(m.resetsAt)
  if (reset === null) return null
  if (reset <= now) return 'Reset due'
  const minutes = Math.trunc((reset - now) / 60000)
  if (minutes === 0) return '<1m'
  if (minutes >= 1440) return `${Math.trunc(minutes / 1440)}d ${Math.trunc((minutes % 1440) / 60)}h`
  if (minutes < 60) return `${minutes}m`
  return `${Math.trunc(minutes / 60)}h ${minutes % 60}m`
}

/** GX10 numbers are shown only when ok, not stale, error-free and under 15 s old. */
export function gx10Fresh(a: Gx10Activity | null, now: number): boolean {
  if (!a || !a.ok || a.stale || a.error) return false
  const at = parse(a.collectedAt)
  return at !== null && now - at <= 15_000
}

/** Fresh GX10 GPU usage clamped to 0-100, or null (hive-apple #14). */
export function gpuUsage(a: Gx10Activity | null, now: number): number | null {
  if (!gx10Fresh(a, now) || !a) return null
  const value = a.gpuPercent
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return Math.min(100, Math.max(0, value))
}

/** Bar colour: red from 90%, yellow from 65%, otherwise green. */
export function gpuLevel(value: number | null): 'fresh' | 'inFlight' | 'quiet' | null {
  if (value === null) return null
  return value >= 90 ? 'fresh' : value >= 65 ? 'inFlight' : 'quiet'
}

export function percentText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${Math.round(Math.min(100, Math.max(0, value)))}%`
}

const GX10_SEEN = 'hive.gx10.seen.'

/**
 * Whether to show the GX10 GPU row for this server. A new owner's server has no
 * GPU service, so the row stays hidden until the server sends a real sample once;
 * after that it is remembered per address, so the row shows "Unavailable" while
 * the service is down (matches hive-apple).
 */
export function gx10Known(storage: Pick<Storage, 'getItem' | 'setItem'>, server: string | null, sample: Gx10Activity | null): boolean {
  if (!server) return false
  if (sample?.collectedAt) storage.setItem(GX10_SEEN + server, '1')
  return storage.getItem(GX10_SEEN + server) === '1'
}
