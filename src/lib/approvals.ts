import { latestReply, type ProgressCard, type ThreadItem } from './progress'
import type { ThreadEvent } from './types'

/**
 * Owner request (2026-11-17, approval cards plan): a review card whose latest reply ends
 * with an `Approve:` line gets Approve/Deny buttons. A tap posts the owner's signed
 * reply tied to that exact request with an extra `e` tag (see core.rs
 * `send_message`, `request_id`). Decisions are read back from the thread so
 * every device agrees. A decision must be from the configured owner and
 * reply to the exact request. Mirrors hive-apple ApprovalCards.swift.
 */

export type ApprovalDecision = 'approved' | 'denied'

/** The action from the last `Approve:` line of a reply, or null when it has none. */
export function approvalAction(content: string): string | null {
  const lines = content.split(/\r?\n/).map((l) => l.trim().replace(/[*_]/g, '')).filter(Boolean)
  for (const line of [...lines].reverse()) {
    const match = line.match(/^approve:\s*(.+)$/iu)
    if (match?.[1]) return match[1].trim()
  }
  return null
}

const norm = (s: string) => s.replace(/[*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** `@Agent Approved: action` / `@Agent Denied: action — note` as the buttons post them. */
export function approvalReply(agent: string, decision: ApprovalDecision, action: string, note?: string): string {
  const word = decision === 'approved' ? 'Approved' : 'Denied'
  return `@${agent} ${word}: ${action}${note ? ` — ${note}` : ''}`
}

function decisionIn(content: string, action: string): ApprovalDecision | null {
  const body = norm(content).replace(/^@.+? (?=approved:|denied:)/u, '')
  const a = norm(action)
  for (const [word, decision] of [['approved:', 'approved'], ['denied:', 'denied']] as const) {
    if (!body.startsWith(word)) continue
    const rest = body.slice(word.length).trim()
    if (rest === a || rest.startsWith(`${a} — `)) return decision
  }
  return null
}

/**
 * The owner's signed decision for this card's request, read from the thread. Only
 * owner messages at or after the request count; anything else is no.
 */
export function approvalDecision(events: ThreadEvent[], card: ProgressCard, ownerPubkey?: string | null): ApprovalDecision | null {
  const request = latestReply(card)
  if (!ownerPubkey || request.pubkey === ownerPubkey) return null
  const action = approvalAction(request.content)
  if (!action) return null
  const at = events.findIndex((e) => e.id === request.id)
  if (at < 0) return null
  for (const event of events.slice(at + 1)) {
    if (event.pubkey !== ownerPubkey || event.replyTo !== request.id) continue
    const decision = decisionIn(event.content, action)
    if (decision) return decision
  }
  return null
}

/** The newest request event per agent across the thread's cards. */
export function latestApprovalIds(items: ThreadItem[]): Map<string, string> {
  const heads = new Map<string, string>()
  for (const item of items) {
    if (item.kind !== 'card') continue
    if (!approvalAction(latestReply(item.card).content)) continue
    heads.set(item.card.agent, latestReply(item.card).id)
  }
  return heads
}
