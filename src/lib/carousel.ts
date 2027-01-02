import { parse } from './dates'
import type { TriageChannel, TriageThread } from './types'

/** Rules for the project carousel on home, shared with hive-apple's ProjectCarousel. */

/** How many columns fit side by side. Never more than there are projects. */
export function columnsThatFit(width: number, minimum: number, gap: number, count: number): number {
  const fit = Math.floor((width + gap) / (minimum + gap))
  return Math.max(1, Math.min(fit, count))
}

/** "1–3 of 6" for the projects on screen, "2 of 6" for one. */
export function rangeLabel(first: number, visible: number, total: number): string {
  const last = Math.min(total, first + visible)
  return last - first <= 1 ? `${last} of ${total}` : `${first + 1}–${last} of ${total}`
}

/** The first project after moving a page left or right, stopping at the ends. */
export function pageTarget(first: number, visible: number, total: number, direction: -1 | 1): number {
  return Math.max(0, Math.min(total - visible, first + direction * visible))
}

/**
 * Which project leads after the list changes. New activity reorders projects, so stay with
 * the one being read. `followStart`: several columns showing the newest project first keep
 * showing the newest first. A project that closed hands over to its nearest neighbour.
 */
export function leadAfter(before: string[], after: string[], lead: string | null, followStart: boolean): string | null {
  if (after.length === 0) return null
  const at = lead === null ? -1 : before.indexOf(lead)
  if (lead === null || (followStart && at === 0)) return after[0]
  if (after.includes(lead)) return lead
  const still = new Set(after)
  return before.slice(at + 1).find((id) => still.has(id)) ?? before.slice(0, Math.max(0, at)).reverse().find((id) => still.has(id)) ?? after[0]
}

/**
 * Keeps every project and thread on home where it is while home is in front, so a reply that
 * arrives just before a tap cannot put another project or thread under the finger (2026-12-19).
 * Newcomers join at the end and closed ones stay, as last seen. Leaving home sorts everything again.
 */
export class HeldOrder {
  private lists = new Map<string, unknown[]>()

  /** `live` in the order to show it. */
  place<T>(live: T[], id: (item: T) => string, list: string, holding: boolean): T[] {
    if (!holding) {
      this.lists.delete(list)
      return live
    }
    const now = new Map(live.map((item) => [id(item), item]))
    const held = ((this.lists.get(list) ?? []) as T[]).map((item) => now.get(id(item)) ?? item)
    const placed = new Set(held.map(id))
    const shown = [...held, ...live.filter((item) => !placed.has(id(item)))]
    this.lists.set(list, shown)
    return shown
  }
}

/** Wait before holding home's order so a reload on return can put the newest first (matches hive-apple). */
export const HOLD_GRACE_MS = 2000

/**
 * Start or cancel the hold grace period when home becomes active.
 * Always starts unheld (`false`), waits `delayMs` while `inUse` stays true, then holds (`true`).
 */
export function scheduleHoldGrace(
  inUse: boolean,
  setSteady: (steady: boolean) => void,
  delayMs = HOLD_GRACE_MS,
): (() => void) | undefined {
  setSteady(false)
  if (!inUse) return undefined
  const timer = setTimeout(() => setSteady(true), delayMs)
  return () => clearTimeout(timer)
}

/** A tap this soon after the cards moved was aimed at what was there before. */
export const MOVED_MS = 500

/** The first project to show so that the selected one is on screen, moving no further than needed. */
export function firstShowing(selected: number, first: number, visible: number): number {
  if (selected < 0) return first
  return Math.max(0, selected < first ? selected : Math.max(first, selected - visible + 1))
}

/** The next project with a thread to select. A project can be empty while its agent is working. */
export function nextWithThreads(counts: number[], from: number, direction: -1 | 1): number | null {
  for (let i = from + direction; i >= 0 && i < counts.length; i += direction) if (counts[i] > 0) return i
  return null
}

/** Columns hold projects with something open; the rest stay one tap away in All projects. */
export function splitOpen(channels: TriageChannel[], isOpen: (c: TriageChannel) => boolean) {
  return { open: channels.filter(isOpen), closed: channels.filter((c) => !isOpen(c)) }
}

export type CardStatus = { icon: 'question' | 'review' | 'done' | 'waiting' | 'bell'; label: string }

/** The word and symbol on a thread card. Its colour comes from threadTone. */
export function cardStatus(t: TriageThread, now = Date.now()): CardStatus {
  if (t.status === 'in_flight') return { icon: 'waiting', label: t.waiting?.overdue ? 'Waiting too long' : 'Waiting' }
  if (t.reportKind === 'question') return { icon: 'question', label: 'Question' }
  if (t.reportKind === 'review') return { icon: 'review', label: 'Review' }
  if ((parse(t.followUp) ?? Infinity) <= now) return { icon: 'bell', label: 'Follow up' }
  if (t.reportKind === 'done') return { icon: 'done', label: 'Done' }
  return { icon: 'bell', label: 'Needs you' }
}
