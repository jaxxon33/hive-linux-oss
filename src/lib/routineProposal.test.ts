import { describe, expect, it } from 'vitest'
import { hasReceipt, parseProposal, proposalDraft, proposalProblem, proposalRoutineId, proposalSummary, receiptNote } from './routineProposal'
import { approvalReply } from './approvals'
import type { ThreadEvent } from './types'
import { draftFor, routineMessage } from './routines'

const agent = 'a'.repeat(64)
const owner = 'b'.repeat(64)
const reply = (o: { name?: string; every?: string; task?: string; approve?: string } = {}) => {
  const name = o.name ?? 'Check backups'
  return [
    "Here's the routine you asked for.",
    `Routine: ${name}`,
    `Every: ${o.every ?? `hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON agent=${agent}`}`,
    `Task: ${o.task ?? 'check the backups and tell me if any failed'}`,
    `Approve: ${o.approve ?? `create routine "${name}"`}`,
    'Status: review',
  ].join('\n')
}

describe('routine proposals', () => {
  it('parses the four lines', () => {
    const p = parseProposal(reply())!
    expect(p.name).toBe('Check backups')
    expect(p.agentPubkey).toBe(agent)
    expect(p.task).toBe('check the backups and tell me if any failed')
    expect(p.schedule).toMatchObject({ repeat: 'days', days: [1], hour: 7, minute: 0, timeZone: 'Australia/Melbourne' })
    expect(proposalProblem(p, agent, owner)).toBeNull()
    const bold = reply().replace('Routine:', '**Routine:**').replace('Task:', '**Task:**').replace(agent, agent.toUpperCase())
    expect(parseProposal(bold)).toEqual(p)
  })

  it('leaves incomplete or mismatched proposals as ordinary approvals', () => {
    expect(parseProposal('Approve: create routine "x"\nStatus: review')).toBeNull()
    expect(parseProposal(reply({ approve: 'create routine "Something else"' }))).toBeNull()
    expect(parseProposal(reply({ approve: 'Merge PR #4' }))).toBeNull()
    expect(parseProposal(reply({ task: '' }))).toBeNull()
    expect(parseProposal(reply({ name: 'n'.repeat(101) }))).toBeNull()
    expect(parseProposal(reply({ every: 'hive-routine v1 repeat=hours every=6' }))).toBeNull()
    expect(parseProposal(reply({ every: 'hive-routine v1 repeat=hours every=6 agent=xyz' }))).toBeNull()
    expect(parseProposal(reply({ every: `every Monday at 7 agent=${agent}` }))).toBeNull()
    // The shortest repeat Hive writes is every hour.
    expect(parseProposal(reply({ every: `hive-routine v1 repeat=hours every=0 agent=${agent}` }))).toBeNull()
    expect(parseProposal(reply({ every: `hive-routine v1 repeat=hours every=1 agent=${agent}` }))).not.toBeNull()
  })

  it('applies the safety rules', () => {
    const p = parseProposal(reply())!
    expect(proposalProblem(p, 'c'.repeat(64), owner)).not.toBeNull()
    expect(proposalProblem(p, null, owner)).not.toBeNull()
    const own = parseProposal(reply().replace(agent, owner))!
    expect(proposalProblem(own, owner, owner)).not.toBeNull()
    expect(proposalProblem(parseProposal(reply({ task: 'ping @Owner about backups' }))!, agent, owner)).toBe("The task can't tag anyone.")
    expect(proposalProblem(parseProposal(reply({ task: 'x'.repeat(501) }))!, agent, owner)).not.toBeNull()
    expect(proposalProblem(parseProposal(reply({ task: 'x'.repeat(500) }))!, agent, owner)).toBeNull()
  })

  it('makes the same draft as the Jobs form', () => {
    const p = parseProposal(reply())!
    const now = new Date('2026-11-21T00:00:00Z')
    const id = '01234567-89ab-8def-8123-456789abcdef'
    const form = draftFor({ id, channelId: 'c', revision: null, enabled: true }, 'Check backups',
      routineMessage('Helper', 'check the backups and tell me if any failed'), p.schedule, agent, now)
    expect(proposalDraft(p, id, 'c', 'Helper', now)).toEqual(form)
    expect(form.cron).toBe('0 20 * * SUN')
    expect(proposalSummary(p, 'Helper').endsWith(' → Helper: check the backups and tell me if any failed')).toBe(true)
  })

  it('shows Routine created only for the receipt of a confirmed write', () => {
    const request = '0123456789abcdef'.repeat(4)
    const id = proposalRoutineId(request)!
    const reply = (pubkey: string, replyTo: string, content: string): ThreadEvent =>
      ({ id: 'r', pubkey, replyTo, label: 'Owner', content, createdAt: '2026-11-23T00:00:00Z', mentionsOwner: false })
    const receipt = approvalReply('Helper', 'approved', 'create routine "Check backups"', receiptNote(id))
    expect(receipt.endsWith(` — routine ${id}`)).toBe(true)
    expect(hasReceipt([reply(owner, request, receipt)], request, owner)).toBe(true)
    expect(hasReceipt([reply(owner.toUpperCase(), request, receipt)], request, owner)).toBe(true)
    // A plain Approved from an older client is not a receipt.
    expect(hasReceipt([reply(owner, request, approvalReply('Helper', 'approved', 'create routine "Check backups"'))], request, owner)).toBe(false)
    expect(hasReceipt([reply(agent, request, receipt)], request, owner)).toBe(false)
    expect(hasReceipt([reply(owner, 'other', receipt)], request, owner)).toBe(false)
    expect(hasReceipt([reply(owner, request, receipt.replace(id, '01234567-89ab-8def-8123-456789abcde0'))], request, owner)).toBe(false)
    expect(hasReceipt([reply(owner, request, approvalReply('Helper', 'denied', 'create routine "Check backups"', receiptNote(id)))], request, owner)).toBe(false)
    expect(hasReceipt([reply(owner, request, receipt)], request, null)).toBe(false)
  })

  it('derives a stable UUID from the request', () => {
    const request = '0123456789abcdef'.repeat(4)
    expect(proposalRoutineId(request)).toBe('01234567-89ab-8def-8123-456789abcdef')
    expect(proposalRoutineId(request.toUpperCase())).toBe('01234567-89ab-8def-8123-456789abcdef')
    expect(proposalRoutineId('short')).toBeNull()
  })
})
