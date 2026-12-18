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

export function progressTone(state: ProgressState): Tone {
  return state === 'done' ? 'done' : state === 'inProgress' ? 'inFlight' : 'fresh'
}

/** Written by the server's owner. Matched by key, never by display name. */
export const isOwner = (e: ThreadEvent, ownerPubkey?: string | null) =>
  !!ownerPubkey && !!e.pubkey && e.pubkey.toLowerCase() === ownerPubkey.toLowerCase()

export const latestReply = (card: ProgressCard) => card.replies[card.replies.length - 1]
export const itemKey = (item: ThreadItem) => (item.kind === 'message' ? item.event.id : latestReply(item.card).id)

/** Resolve hive-api's parsed `items` against `events`, falling back to flat messages on older servers. */
export function threadItemsFromRead(read: ThreadRead | null | undefined): ThreadItem[] {
  if (!read) return []
  if (!read.items) return read.events.map((event) => ({ kind: 'message' as const, event }))
  const byId = new Map(read.events.map((event) => [event.id, event]))
  const items: ThreadItem[] = []
  for (const raw of read.items) {
    if (raw.kind === 'message') {
      const event = byId.get(raw.eventId)
      if (event) items.push({ kind: 'message', event })
    } else {
      const replies = raw.card.replyIds.map((id) => byId.get(id)).filter((e): e is ThreadEvent => !!e)
      if (replies.length) {
        items.push({
          kind: 'card',
          card: {
            agent: raw.card.agent,
            replies,
            state: raw.card.state,
            approval: raw.card.approval ?? null,
          },
        })
      }
    }
  }
  return items
}
