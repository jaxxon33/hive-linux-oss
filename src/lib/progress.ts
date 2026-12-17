import type { Tone } from './tone'
import type { ThreadEvent } from './types'

/**
 * Owner request (2026-10-15): one card per task instead of a pile of agent replies.
 * A card starts when the owner @mentions an agent and holds that agent's replies
 * up to its next "Status:" line. Anything that doesn't clearly belong to a
 * task stays a normal message. Mirrors hive-apple ProgressCards.swift.
 */
export type ProgressState = 'inProgress' | 'question' | 'review' | 'done'

export interface ProgressCard {
  agent: string
  /** Oldest first; never empty. */
  replies: ThreadEvent[]
  state: ProgressState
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

/** The state from a reply's last non-empty line, e.g. "Status: done". */
export function progressStatus(content: string): ProgressState | null {
  const line = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop()
  const match = line?.replace(/[*_]/g, '').match(/^status:\s*(done|question|review)(?!\p{L})/iu)
  return match ? (match[1].toLowerCase() as ProgressState) : null
}

export function mentions(content: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_-])`, 'iu').test(content)
}

export const latestReply = (card: ProgressCard) => card.replies[card.replies.length - 1]
export const itemKey = (item: ThreadItem) => (item.kind === 'message' ? item.event.id : latestReply(item.card).id)

/** Cards sit where their latest reply is, so the newest state reads last. */
export function threadItems(events: ThreadEvent[], ownerPubkey?: string | null): ThreadItem[] {
  const agents = [...new Set(events.filter((e) => !isOwner(e, ownerPubkey)).map((e) => e.label))]
  const open = new Map<string, ThreadEvent[]>()
  const cards: ProgressCard[] = []
  const close = (agent: string, state: ProgressState) => {
    const replies = open.get(agent)
    open.delete(agent)
    if (replies?.length) cards.push({ agent, replies, state })
  }
  for (const event of events) {
    if (isOwner(event, ownerPubkey)) {
      // A new ask while a card is open joins the same task.
      for (const agent of agents) if (!open.has(agent) && mentions(event.content, agent)) open.set(agent, [])
    } else if (open.has(event.label)) {
      open.get(event.label)!.push(event)
      const state = progressStatus(event.content)
      if (state) close(event.label, state)
    }
  }
  for (const agent of [...open.keys()].sort()) close(agent, 'inProgress')

  const cardFor = new Map(cards.map((c) => [latestReply(c).id, c]))
  const grouped = new Set(cards.flatMap((c) => c.replies.map((r) => r.id)))
  const items: ThreadItem[] = []
  for (const event of events) {
    const card = cardFor.get(event.id)
    if (card) items.push({ kind: 'card', card })
    else if (!grouped.has(event.id)) items.push({ kind: 'message', event })
  }
  return items
}
