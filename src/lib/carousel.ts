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
