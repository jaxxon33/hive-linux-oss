import { describe, expect, it } from 'vitest'
import { proposalDraft, proposalProblem, proposalRoutineId, proposalSummary, receiptNote, type RoutineProposal } from './routineProposal'
import { approvalReply } from './approvals'
import { draftFor, routineMessage } from './routines'

const agent = 'a'.repeat(64)
const owner = 'b'.repeat(64)
const baseProposal = (overrides: Partial<RoutineProposal> = {}): RoutineProposal => ({
  name: 'Check backups',
  schedule: { repeat: 'days', days: [1], hour: 7, minute: 0, everyHours: 6, timeZone: 'Australia/Melbourne' },
  agentPubkey: agent,
  task: 'check the backups and tell me if any failed',
  ...overrides,
})

describe('routine proposals', () => {
  it('applies on-device safety rules before signing', () => {
    const p = baseProposal()
    expect(proposalProblem(p, agent, owner)).toBeNull()
    expect(proposalProblem(p, 'c'.repeat(64), owner)).not.toBeNull()
    expect(proposalProblem(p, null, owner)).not.toBeNull()
    expect(proposalProblem(baseProposal({ agentPubkey: owner }), owner, owner)).not.toBeNull()
    expect(proposalProblem(baseProposal({ task: 'ping @Owner about backups' }), agent, owner)).toBe("The task can't tag anyone.")
    expect(proposalProblem(baseProposal({ task: 'x'.repeat(501) }), agent, owner)).not.toBeNull()
    expect(proposalProblem(baseProposal({ task: 'x'.repeat(500) }), agent, owner)).toBeNull()
    expect(proposalProblem(baseProposal({ name: 'n'.repeat(101) }), agent, owner)).not.toBeNull()
    expect(proposalProblem(baseProposal({ schedule: { repeat: 'hours', days: [], hour: 7, minute: 0, everyHours: 0, timeZone: 'UTC' } }), agent, owner)).not.toBeNull()
  })

  it('makes the same draft as the Jobs form', () => {
    const p = baseProposal()
    const now = new Date('2026-11-21T00:00:00Z')
    const id = '01234567-89ab-8def-8123-456789abcdef'
    const form = draftFor({ id, channelId: 'c', revision: null, enabled: true }, 'Check backups',
      routineMessage('Helper', 'check the backups and tell me if any failed'), p.schedule, agent, now)
    expect(proposalDraft(p, id, 'c', 'Helper', now)).toEqual(form)
    expect(form.cron).toBe('0 20 * * SUN')
    expect(proposalSummary(p, 'Helper').endsWith(' → Helper: check the backups and tell me if any failed')).toBe(true)
    expect(approvalReply('Helper', 'approved', 'create routine "Check backups"', receiptNote(id)).endsWith(` — routine ${id}`)).toBe(true)
  })

  it('derives a stable UUID from the request', () => {
    const request = '0123456789abcdef'.repeat(4)
    expect(proposalRoutineId(request)).toBe('01234567-89ab-8def-8123-456789abcdef')
    expect(proposalRoutineId(request.toUpperCase())).toBe('01234567-89ab-8def-8123-456789abcdef')
    expect(proposalRoutineId('short')).toBeNull()
  })
})
