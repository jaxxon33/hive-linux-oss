import { isRecent, parse } from './dates'
import type { TriageChannel, TriagePayload, TriageThread } from './types'

export const channelTitle = (c: { channelType: string; channelName: string }) =>
  c.channelType === 'dm' ? `@${c.channelName}` : `#${c.channelName}`

export const isAsk = (t: TriageThread) => t.reportKind === 'question' || t.reportKind === 'review'

/** Latest activity first (hive-apple #9), then name, then id, so ties are stable. */
export function sortChannels(channels: TriageChannel[]): TriageChannel[] {
  return [...channels].sort((a, b) => {
    const at = (parse(b.lastAt) ?? -Infinity) - (parse(a.lastAt) ?? -Infinity)
    if (at !== 0 && !Number.isNaN(at)) return at
    const name = a.channelName.localeCompare(b.channelName, undefined, { sensitivity: 'base' })
    if (name !== 0) return name
    return a.channelId < b.channelId ? -1 : a.channelId > b.channelId ? 1 : 0
  })
}

/** Needs the owner now: an ask, a due follow-up, or recent. */
export function isFresh(t: TriageThread, now = Date.now()): boolean {
  if (isAsk(t)) return true
  const due = parse(t.followUp)
  if (due !== null && due <= now) return true
  return isRecent(t.lastAt, 48, now)
}

/** Every thread the owner has not settled or snoozed, however old: nothing open
 *  may be hidden (2026-10-11). */
export function isLive(t: TriageThread): boolean {
  return t.status === 'needs_you' || t.status === 'in_flight'
}

export function threadsIn(payload: TriagePayload | null, channelId: string, now = Date.now()): TriageThread[] {
  return (payload?.threads ?? [])
    .filter((t) => t.channelId === channelId && isLive(t))
    // Latest activity first (hive-apple #9), then root id for stable ties.
    .sort((a, b) => {
      const at = (parse(b.lastAt) ?? -Infinity) - (parse(a.lastAt) ?? -Infinity)
      if (at !== 0 && !Number.isNaN(at)) return at
      return a.rootId < b.rootId ? -1 : a.rootId > b.rootId ? 1 : 0
    })
}

export function channelStats(payload: TriagePayload | null, channelId: string, now = Date.now()) {
  const needs = (payload?.threads ?? []).filter((t) => t.channelId === channelId && t.status === 'needs_you')
  const fresh = needs.filter((t) => isFresh(t, now)).length
  return { fresh, backlog: needs.length - fresh }
}

/** Next walks one ordered list and wraps: asks, other needs, done reports. */
/**
 * Next and Settle order: asks, then other needs, then done reports. From inside a
 * thread only that thread's project counts, and null means the project is clear
 * (go home). From home (no current thread) the most-needed thread anywhere.
 */
export function nextThread(
  payload: TriagePayload | null,
  current: { rootId: string; channelId: string } | null,
): TriageThread | null {
  const rank = (t: TriageThread) => (isAsk(t) ? 0 : t.reportKind === 'done' ? 2 : 1)
  const ordered = (payload?.threads ?? [])
    .map((t, offset) => ({ t, offset }))
    .filter(({ t }) => t.status === 'needs_you' && (!current || t.channelId === current.channelId))
    .sort((a, b) => rank(a.t) - rank(b.t) || a.offset - b.offset)
    .map(({ t }) => t)
  if (ordered.length === 0) return null
  const index = current ? ordered.findIndex((t) => t.rootId === current.rootId) : -1
  const next = ordered[(index + 1) % ordered.length]
  return next.rootId === current?.rootId ? null : next
}


export type DeckScope = { kind: 'home' } | { kind: 'project'; channelId: string }

export interface DeckQueue {
  rootIds: string[]
  index: number
}

export type DeckEnd = { kind: 'all-clear' } | { kind: 'pending'; count: number }
export type DeckPlace = { kind: 'card'; rootId: string } | { kind: 'end'; end: DeckEnd }

function deckInScope(t: TriageThread, scope: DeckScope): boolean {
  return scope.kind === 'home' || t.channelId === scope.channelId
}

function deckRank(t: TriageThread): number {
  return isAsk(t) ? 0 : t.reportKind === 'done' ? 2 : 1
}

/** One pass, in the same order as nextThread. Built once; do not walk nextThread (it wraps). */
export function deckQueue(threads: TriageThread[], scope: DeckScope): DeckQueue {
  const rootIds = threads
    .map((t, offset) => ({ t, offset }))
    .filter(({ t }) => t.status === 'needs_you' && deckInScope(t, scope))
    .sort((a, b) => deckRank(a.t) - deckRank(b.t) || a.offset - b.offset)
    .map(({ t }) => t.rootId)
  return { rootIds, index: 0 }
}

/** Walk past cards that are no longer needs-you. Does not wrap. */
export function deckResolve(queue: DeckQueue, threads: TriageThread[], scope: DeckScope): DeckQueue {
  const byId = new Map(threads.map((t) => [t.rootId, t]))
  let index = queue.index
  while (index < queue.rootIds.length) {
    const t = byId.get(queue.rootIds[index])
    if (t && t.status === 'needs_you' && deckInScope(t, scope)) break
    index += 1
  }
  return index === queue.index ? queue : { rootIds: queue.rootIds, index }
}

/**
 * Drop rootId when it is still the card on screen.
 * A card that has already left needs-you is not followed by an extra skip.
 */
export function deckDrop(queue: DeckQueue, threads: TriageThread[], scope: DeckScope, rootId: string): DeckQueue {
  const resolved = deckResolve(queue, threads, scope)
  if (resolved.index >= resolved.rootIds.length || resolved.rootIds[resolved.index] !== rootId) return resolved
  return deckResolve({ rootIds: resolved.rootIds, index: resolved.index + 1 }, threads, scope)
}

export function deckPlace(queue: DeckQueue, threads: TriageThread[], scope: DeckScope): DeckPlace {
  const resolved = deckResolve(queue, threads, scope)
  if (resolved.index < resolved.rootIds.length) return { kind: 'card', rootId: resolved.rootIds[resolved.index] }
  const count = threads.filter((t) => t.status === 'needs_you' && deckInScope(t, scope)).length
  return { kind: 'end', end: count === 0 ? { kind: 'all-clear' } : { kind: 'pending', count } }
}

export function deckEndLabel(end: DeckEnd): string {
  return end.kind === 'all-clear' ? 'All clear' : `End of review, ${end.count} left pending`
}

export interface ReadOnlyContext {
  inboxSavedAt: number | null
  device: { paired: boolean; scope?: 'view' | 'triage' | null } | null
}

/** Read-only banner shown under a Deck card when triage writes are unavailable (matching iPhone). */
export function deckReadOnlyBanner(ctx: ReadOnlyContext): string {
  if (ctx.inboxSavedAt !== null) return 'Connect to the server to settle and snooze.'
  if (ctx.device?.paired && ctx.device.scope === 'view') return 'This device is view-only.'
  return 'Connect this device in Settings (pair it, or save your signing identity) to snooze.'
}

/** Error shown when attempting to snooze from the Deck while read-only (matching iPhone). */
export function deckReadOnlyError(ctx: ReadOnlyContext): string {
  if (ctx.inboxSavedAt !== null) return 'Connect to the server to make changes.'
  if (ctx.device?.paired && ctx.device.scope === 'view') return 'This device is view-only.'
  return 'Connect this device in Settings to snooze.'
}

/** Read-only banner shown in Thread actions when triage writes are unavailable (matching iPhone). */
export function threadReadOnlyBanner(ctx: ReadOnlyContext): string {
  if (ctx.inboxSavedAt !== null) return 'Settle and snooze return when the server answers.'
  if (ctx.device?.paired && ctx.device.scope === 'view') return 'This device is view-only.'
  return 'Connect this device in Settings (pair it, or save your signing identity) to settle and snooze.'
}

export type HiveFilter = 'needsYou' | 'decisions' | 'done' | 'waiting' | 'suggestions'

export const FILTER_TITLES: Record<HiveFilter, string> = {
  needsYou: 'need you',
  decisions: 'decisions',
  done: 'done reports',
  waiting: 'waiting too long',
  suggestions: 'Fizz suggests settling',
}

export function filterIncludes(filter: HiveFilter, t: TriageThread): boolean {
  switch (filter) {
    case 'needsYou':
      return t.status === 'needs_you'
    case 'decisions':
      return t.status === 'needs_you' && isAsk(t)
    case 'done':
      return t.status === 'needs_you' && t.reportKind === 'done'
    case 'waiting':
      return t.status === 'in_flight' && t.waiting?.overdue === true
    case 'suggestions':
      return offersSettle(t) && t.status !== 'settled'
  }
}

/** A settle suggestion the owner can act on now: fresh, and no agent waiting on them. */
export function offersSettle(t: TriageThread): boolean {
  return t.proposal?.verdict === 'settle' && t.proposal.stale === false && t.proposal.blocked !== true
}

export function threadBadge(t: TriageThread, now = Date.now()): string {
  if (t.status === 'needs_you' && t.reportKind) return t.reportKind
  if (t.waiting?.overdue === true) return 'waiting'
  return relativeBadge(t.lastAt, now)
}

import { relative } from './dates'
const relativeBadge = (text: string, now: number) => relative(text, now)

export function threadStatusLine(t: TriageThread): string {
  const parts: string[] = []
  parts.push({ needs_you: 'Needs you', in_flight: 'In flight', snoozed: 'Snoozed', settled: 'Settled' }[t.status])
  if (isAsk(t) && t.reportKind) parts.push(t.reportKind)
  if (t.waiting?.overdue === true) parts.push('waiting too long')
  parts.push(`${t.count} ${t.count === 1 ? 'message' : 'messages'}`)
  return parts.join(' · ')
}

export const SNOOZE_PRESETS = [
  { id: '1h', label: '1 hour' },
  { id: 'tomorrow', label: 'Tomorrow 9am' },
  { id: 'monday', label: 'Monday 9am' },
] as const

const pad = (n: number) => String(n).padStart(2, '0')

/** A Date as a local `<input type="datetime-local">` value. */
export function localInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** "Set time…" starts three hours ahead, on the hour (same as Apple). */
export function snoozeTimeSuggestion(now = new Date()): string {
  const later = new Date(now.getTime() + 3 * 3600_000)
  later.setMinutes(0, 0, 0)
  return localInputValue(later)
}

/** The picked local time as an ISO instant, or null unless it is more than a minute ahead. */
export function snoozeUntilIso(value: string, now = Date.now()): string | null {
  const ms = new Date(value).getTime()
  if (!value || Number.isNaN(ms) || ms <= now + 60_000) return null
  return new Date(ms).toISOString()
}

/** A thread can be woken when it is snoozed or settled (including settled threads dropped from triage). */
export function canWake(status: TriageThread['status'] | null | undefined): boolean {
  return status === 'snoozed' || status === 'settled' || status == null
}
