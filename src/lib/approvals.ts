import type { ApprovalDecision } from './types'

export type { ApprovalDecision } from './types'

/**
 * Owner request (2026-11-17, approval cards plan): a tap posts the owner's
 * signed reply tied to that exact request with an extra `e` tag. Parsing of
 * `Approve:` lines, decision readback, and superseding live in hive-api.
 */

/** `@Agent Approved: action` / `@Agent Denied: action — note` as the buttons post them. */
export function approvalReply(agent: string, decision: ApprovalDecision, action: string, note?: string): string {
  const word = decision === 'approved' ? 'Approved' : 'Denied'
  return `@${agent} ${word}: ${action}${note ? ` — ${note}` : ''}`
}
