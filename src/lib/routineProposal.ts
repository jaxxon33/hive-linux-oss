import { draftFor, routineMessage, scheduleValid, summary, type RoutineDraft, type RoutineSchedule } from './routines'

/**
 * Routines from chat: hive-api parses the agent's proposal lines and receipt;
 * the client keeps safety re-checks, deterministic ID derivation, and draft
 * building so signing stays strictly verified on device.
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

/** Why Hive won't create this routine for the card's author, or null when it may. */
export function proposalProblem(p: RoutineProposal, author: string | null | undefined, ownerPubkey: string | null | undefined): string | null {
  const key = author?.toLowerCase()
  if (!key || !HEX64.test(key)) return "Hive can't tell which agent sent this."
  if (ownerPubkey && key === ownerPubkey.toLowerCase()) return 'Only an agent can propose a routine.'
  if (!HEX64.test(p.agentPubkey.toLowerCase()) || key !== p.agentPubkey.toLowerCase()) return 'An agent can only schedule itself.'
  if (!p.name || p.name.length > MAX_NAME) return 'The routine name is not valid.'
  if (!scheduleValid(p.schedule)) return 'The routine schedule is not valid.'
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

/** The card's plain line, e.g. "Mon at 7:00 AM → Helper: check the backups". */
export function proposalSummary(p: RoutineProposal, agentName: string): string {
  return `${summary(p.schedule)} → ${agentName}: ${p.task}`
}

/** The draft the Jobs form would save for the same choices. */
export function proposalDraft(p: RoutineProposal, id: string, channelId: string, agentName: string, now = new Date()): RoutineDraft {
  return draftFor({ id, channelId, revision: null, enabled: true }, p.name, routineMessage(agentName, p.task), p.schedule, p.agentPubkey, now)
}
