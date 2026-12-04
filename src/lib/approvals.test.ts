import { describe, expect, it } from 'vitest'
import { approvalAction, approvalDecision, approvalReply, latestApprovalIds } from './approvals'
import { offersQuickReply, quickReplyAnswered, quickReplyText } from './quick-replies'
import { threadItems, type ProgressCard } from './progress'
import type { ThreadEvent } from './types'

const OWNER = 'owner-key'

const post = (id: string, label: string, content: string): ThreadEvent => ({
  id, label, content, pubkey: label === 'Paul' ? OWNER : label, createdAt: '2026-11-17T03:00:00Z', mentionsOwner: false,
})
const card = (replies: ThreadEvent[]): ProgressCard => ({ agent: 'Sol', replies, state: 'review' })

it('offers quick choices only on an explicit ask and reads an exact owner reply', () => {
  const question = post('ask', 'Claude Opus', 'Continue?\nChoices: Yes / No\nStatus: question')
  expect(offersQuickReply(question.content + '\n')).toBe(true)
  expect(offersQuickReply('Choices: Yes / No\r\nStatus: review\r\n')).toBe(true)
  for (const content of ['Which build?\nStatus: question', 'Choices: Yes / No\n\nStatus: question',
    'Approve: Deploy\nChoices: Yes / No\nStatus: review']) expect(offersQuickReply(content)).toBe(false)
  const answer = { ...post('answer', 'Paul', quickReplyText(question.label, 'Yes')), pubkey: 'owner', replyTo: 'ask' }
  expect(answer.content).toBe('@Claude Opus Yes')
  expect(quickReplyAnswered(question, [answer], 'owner')).toBe(true)
  expect(quickReplyAnswered(question, [
    { ...answer, pubkey: 'agent' }, { ...answer, replyTo: 'other-ask' }, { ...answer, content: 'Which build?' },
  ], 'owner')).toBe(false)
})

describe('approval cards', () => {
  it('reads the action from the line above the status', () => {
    const content = 'Ready to merge.\nApprove: Merge PR #84 and install on iPhone\nStatus: review'
    expect(approvalAction(content)).toBe('Merge PR #84 and install on iPhone')
    expect(approvalAction('OK.\n**Approve:** Deploy v2\nStatus: review')).toBe('Deploy v2')
    expect(approvalAction('Just done.\nStatus: done')).toBeNull()
    expect(approvalAction('I can approve: if you want.\nStatus: review')).toBeNull()
  })

  it('uses the newest Approve line when a reply carries two', () => {
    expect(approvalAction('Approve: first\nApprove: second\nStatus: review')).toBe('second')
  })

  it('posts the reply text the plan names', () => {
    expect(approvalReply('Sol', 'approved', 'Merge PR #84')).toBe('@Sol Approved: Merge PR #84')
    expect(approvalReply('Sol', 'denied', 'Merge PR #84', 'not yet')).toBe('@Sol Denied: Merge PR #84 — not yet')
  })

  it('requires the owner pubkey and the exact request', () => {
    const owner = '1'.repeat(64)
    const request = post('r', 'Sol', 'Approve: Deploy v2\nStatus: review')
    const approved = { ...post('a', 'Owner', '@Sol Agent Approved: Deploy v2'), pubkey: owner, replyTo: request.id }
    const denied = { ...approved, id: 'd', content: '@Sol Denied: Deploy v2 — hold until Monday' }
    const review = card([request])

    expect(approvalDecision([request, approved], review, owner)).toBe('approved')
    expect(approvalDecision([request, denied], review, owner)).toBe('denied')
    expect(approvalDecision([request, { ...approved, label: 'Paul', pubkey: '2'.repeat(64) }], review, owner)).toBeNull()
    expect(approvalDecision([request, { ...approved, replyTo: 'earlier' }], review, owner)).toBeNull()
    expect(approvalDecision([request, { ...approved, replyTo: undefined }], review, owner)).toBeNull()
    expect(approvalDecision([request, { ...approved, content: 'Approved: Deploy v3' }], review, owner)).toBeNull()
    expect(approvalDecision([request, approved], review)).toBeNull()
    expect(approvalDecision([approved, request], review, owner)).toBeNull()
  })

  it('the newest request per agent owns the buttons; older ones are superseded', () => {
    const items = threadItems([
      post('ask', 'Paul', '@Sol ship it'),
      post('r1', 'Sol', 'Approve: Deploy v2\nStatus: review'),
      post('p', 'Paul', '@Sol wrong one, ship v3'),
      post('r2', 'Sol', 'Approve: Deploy v3\nStatus: review'),
    ], OWNER)
    const heads = latestApprovalIds(items)
    const cards = items.filter((i) => i.kind === 'card') as { kind: 'card'; card: ProgressCard }[]
    expect(cards).toHaveLength(2)
    expect(heads.get('Sol')).toBe('r2')
  })
})
