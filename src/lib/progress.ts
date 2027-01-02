import type { Tone } from './tone'
import type { ParsedApproval, ProgressState, ThreadEvent, ThreadRead } from './types'

export type { ProgressState } from './types'

/**
 * Owner request (2026-10-15): one card per task instead of a pile of agent replies.
 * Grouping and status parsing live in hive-api (`ThreadRead.items`); the client
 * resolves event IDs and renders the result.
 */
export interface ProgressCard {
  agent: string
  /** Oldest first; never empty. */
  replies: ThreadEvent[]
  state: ProgressState
  approval?: ParsedApproval | null
}

export type ThreadItem = { kind: 'message'; event: ThreadEvent } | { kind: 'card'; card: ProgressCard }

export const PROGRESS_LABEL: Record<ProgressState, string> = {
  inProgress: 'In progress',
  question: 'Needs you',
  review: 'Review',
  done: 'Done',
}

/** A state added by a newer server reads as in progress: not asking, not done (matches hive-apple). */
export function normalizeProgressState(state: unknown): ProgressState {
  return state === 'inProgress' || state === 'question' || state === 'review' || state === 'done'
    ? state
    : 'inProgress'
}

export function progressTone(state: ProgressState | string): Tone {
  const known = normalizeProgressState(state)
  return known === 'done' ? 'done' : known === 'inProgress' ? 'inFlight' : 'fresh'
}

/** Written by the server's owner. Matched by key, never by display name. */
export const isOwner = (e: ThreadEvent, ownerPubkey?: string | null) =>
  !!ownerPubkey && !!e.pubkey && e.pubkey.toLowerCase() === ownerPubkey.toLowerCase()

export const latestReply = (card: ProgressCard) => card.replies[card.replies.length - 1]
export const itemKey = (item: ThreadItem) => (item.kind === 'message' ? item.event.id : latestReply(item.card).id)

/**
 * Resolve hive-api's parsed `items` against `events`, falling back to flat messages on older
 * servers, or when a newer one sends an item kind this version would otherwise drop.
 */
export function threadItemsFromRead(read: ThreadRead | null | undefined): ThreadItem[] {
  if (!read) return []
  const flat = (): ThreadItem[] => read.events.map((event) => ({ kind: 'message' as const, event }))
  if (!read.items) return flat()
  const byId = new Map(read.events.map((event) => [event.id, event]))
  const items: ThreadItem[] = []
  for (const raw of read.items as readonly unknown[]) {
    if (!raw || typeof raw !== 'object') return flat()
    const item = raw as {
      kind?: unknown
      eventId?: unknown
      card?: { agent?: unknown; replyIds?: unknown; state?: unknown; approval?: ParsedApproval | null }
    }
    if (item.kind === 'message') {
      if (typeof item.eventId !== 'string') return flat()
      const event = byId.get(item.eventId)
      if (event) items.push({ kind: 'message', event })
    } else if (item.kind === 'card') {
      if (!item.card || typeof item.card !== 'object' || !Array.isArray(item.card.replyIds)) return flat()
      const replies = item.card.replyIds
        .map((id) => (typeof id === 'string' ? byId.get(id) : undefined))
        .filter((e): e is ThreadEvent => !!e)
      if (replies.length) {
        items.push({
          kind: 'card',
          card: {
            agent: typeof item.card.agent === 'string' ? item.card.agent : replies[replies.length - 1].label,
            replies,
            state: normalizeProgressState(item.card.state),
            approval: item.card.approval ?? null,
          },
        })
      }
    } else {
      return flat()
    }
  }
  return items
}
