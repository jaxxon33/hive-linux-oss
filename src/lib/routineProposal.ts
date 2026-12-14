import { approvalAction } from './approvals'
import type { ThreadEvent } from './types'
import { draftFor, parseSchedule, routineMessage, summary, type RoutineDraft, type RoutineSchedule } from './routines'

/**
 * Routines from chat: an agent proposes a routine for
 * itself in a review card. Its reply ends with four lines:
 *
 *     Routine: Check backups
 *     Every: hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON agent=<own hex>
 *     Task: check the backups and tell me if any failed
 *     Approve: create routine "Check backups"
 *
 * The card then offers Create routine: one tap signs the same kind 30620
 * definition the Jobs form makes, with the owner's key, then posts the usual
 * `Approved:` reply. The agent can only schedule itself, in the card's own
 * project, with a short task that tags nobody. Mirrors hive-apple
 * Sources/Models/RoutineProposal.swift.
 */

export const MAX_TASK = 500
export const MAX_NAME = 100
const HEX64 = /^[0-9a-f]{64}$/

export interface RoutineProposal {
  name: string
  schedule: RoutineSchedule
  /** The `agent=` key from the `Every:` line, lowercased. */
  agentPubkey: string
  task: string
}

export const proposalAction = (p: RoutineProposal) => `create routine "${p.name}"`

const norm = (s: string) => s.replace(/[*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** The proposal in a reply, or null when it has no complete, well-formed one (then it stays an ordinary approval card). */
export function parseProposal(content: string): RoutineProposal | null {
  const fields: Record<string, string> = {}
  for (const raw of content.split(/\r?\n/)) {
    const m = /^\**\s*(routine|every|task)\s*:\s*\**\s*(.*)$/iu.exec(raw.trim())
    // The last line of each kind wins, like the Approve: line.
    if (m) fields[m[1].toLowerCase()] = m[2].trim()
  }
  const name = fields.routine
  const every = fields.every
  const task = fields.task
  if (!name || name.length > MAX_NAME || !every || !task) return null
  const schedule = parseSchedule(every)
  if (!schedule) return null
  const agents = every.split(' ').filter((p) => p.startsWith('agent='))
  const agentPubkey = agents[0]?.slice('agent='.length).toLowerCase() ?? ''
  if (!HEX64.test(agentPubkey)) return null
  const asked = approvalAction(content)
  const proposal = { name, schedule, agentPubkey, task }
  if (!asked || norm(asked) !== norm(proposalAction(proposal))) return null
  return proposal
}

/** Why Hive won't create this routine for the card's author, or null when it may. */
export function proposalProblem(p: RoutineProposal, author: string | null | undefined, ownerPubkey: string | null | undefined): string | null {
  const key = author?.toLowerCase()
  if (!key || !HEX64.test(key)) return "Hive can't tell which agent sent this."
  if (ownerPubkey && key === ownerPubkey.toLowerCase()) return 'Only an agent can propose a routine.'
  if (key !== p.agentPubkey) return 'An agent can only schedule itself.'
  if (p.task.length > MAX_TASK) return `The task is longer than ${MAX_TASK} characters.`
  if (p.task.includes('@')) return "The task can't tag anyone."
  return null
}

/**
 * The routine id, derived from the request event so every device and every
 * retry addresses the same routine (a second tap can't duplicate it). A
 * version-8 UUID made of the event id's first 32 hex.
 */
export function proposalRoutineId(requestId: string): string | null {
  const h = requestId.toLowerCase()
  if (!HEX64.test(h)) return null
  const variant = ((parseInt(h[16], 16) & 3) | 8).toString(16)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/**
 * The note the Approved reply carries once the routine exists on the server:
 * `@Agent Approved: create routine "X" — routine <id>`. Only a client that
 * confirmed the write (or found it already there) adds it.
 */
export const receiptNote = (routineId: string) => `routine ${routineId}`

/** True when the owner's reply to this request carries the receipt; a plain Approved (older client) does not. */
export function hasReceipt(events: ThreadEvent[], requestId: string, ownerPubkey: string | null | undefined): boolean {
  const owner = ownerPubkey?.toLowerCase()
  const id = proposalRoutineId(requestId)
  if (!owner || !id) return false
  const mark = ` — ${receiptNote(id)}`
  return events.some((e) => e.pubkey?.toLowerCase() === owner && e.replyTo === requestId
    && /approved:/i.test(e.content) && e.content.trim().endsWith(mark))
}

/** The card's plain line, e.g. "Mon at 7:00 AM → Helper: check the backups". */
export function proposalSummary(p: RoutineProposal, agentName: string): string {
  return `${summary(p.schedule)} → ${agentName}: ${p.task}`
}

/** The draft the Jobs form would save for the same choices. */
export function proposalDraft(p: RoutineProposal, id: string, channelId: string, agentName: string, now = new Date()): RoutineDraft {
  return draftFor({ id, channelId, revision: null, enabled: true }, p.name, routineMessage(agentName, p.task), p.schedule, p.agentPubkey, now)
}
