import { describe, expect, it } from 'vitest'
import { approvalAction, approvalDecision, approvalReply, latestApprovalIds } from './approvals'
import { answersOnTap, choiceQuestions, choiceReplyText, choiceSummary, choicesComplete, offersQuickReply, quickReplyAnswered, togglePick } from './quick-replies'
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
  for (const content of ['Which build?\nStatus: question', 'Approve: Deploy\nChoices: Yes / No\nStatus: review',
    'Choices: Yes / No\nStatus: done', 'Choices: Yes\nStatus: question']) expect(offersQuickReply(content)).toBe(false)
  const questions = choiceQuestions(question.content)
  expect(questions).toEqual([{ prompt: 'Continue?', options: ['Yes', 'No'], multiple: false }])
  expect(answersOnTap(questions)).toBe(true)
  const answer = { ...post('answer', 'Paul', choiceReplyText(question.label, questions, [['Yes']])), pubkey: 'owner', replyTo: 'ask' }
  expect(answer.content).toBe('@Claude Opus Yes')
  expect(quickReplyAnswered(question, [answer], 'owner')).toBe(true)
  expect(quickReplyAnswered(question, [
    { ...answer, pubkey: 'agent' }, { ...answer, replyTo: 'other-ask' }, { ...answer, content: 'Which build?' },
  ], 'owner')).toBe(false)
})

describe('multiple choice', () => {
  const ask = [
    'Three quick ones for Cyan:', '',
    '1. **Serving customers?**', 'Choices: Ice cream & drinks / Tickets & pool floats / Both', '',
    'Which headsets?', '**Choices (all that apply):** Quest 3 / Quest 3S / Quest 2', '',
    'Status: question',
  ].join('\n')

  it('reads every question, its prompt and whether it is pick one or all that apply', () => {
    expect(choiceQuestions(ask)).toEqual([
      { prompt: 'Serving customers?', options: ['Ice cream & drinks', 'Tickets & pool floats', 'Both'], multiple: false },
      { prompt: 'Which headsets?', options: ['Quest 3', 'Quest 3S', 'Quest 2'], multiple: true },
    ])
    expect(choiceQuestions('Pick:\nChoices (all that apply): A / B\nChoices: C / D\nStatus: review').map(q => q.prompt))
      .toEqual(['Pick:', null])
    expect(choiceQuestions('Which?\nChoices: A/B / C / c\nStatus: question')[0].options).toEqual(['A/B', 'C'])
  })

  it('needs one pick for each pick-one question before Send, and toggles all-that-apply', () => {
    const questions = choiceQuestions(ask)
    expect(answersOnTap(questions)).toBe(false)
    expect(choicesComplete(questions, [[], ['Quest 3']])).toBe(false)
    expect(choicesComplete(questions, [['Both'], []])).toBe(true)
    expect(togglePick(questions[0], ['Both'], 'Ice cream & drinks')).toEqual(['Ice cream & drinks'])
    expect(togglePick(questions[1], ['Quest 3'], 'Quest 2')).toEqual(['Quest 3', 'Quest 2'])
    expect(togglePick(questions[1], ['Quest 3', 'Quest 2'], 'Quest 3')).toEqual(['Quest 2'])
  })

  it('posts one numbered line per question, in option order', () => {
    const questions = choiceQuestions(ask)
    const text = choiceReplyText('Neon', questions, [['Both'], ['Quest 2', 'Quest 3']])
    expect(text).toBe('@Neon\n1. Serving customers? → Both\n2. Which headsets? → Quest 3, Quest 2')
    expect(choiceReplyText('Neon', questions, [['Both'], []])).toContain('2. Which headsets? → None')
    expect(choiceSummary(questions, [['Both'], []])).toBe('your answers')
    const single = choiceQuestions('Which headsets?\nChoices (all that apply): Quest 3 / Quest 2\nStatus: question')
    expect(choiceReplyText('Neon', single, [['Quest 2', 'Quest 3']])).toBe('@Neon Quest 3, Quest 2')
    const event = post('ask', 'Neon', ask)
    const reply = (content: string) => ({ ...post('r', 'Paul', content), pubkey: 'owner', replyTo: 'ask' })
    expect(quickReplyAnswered(event, [reply(text)], 'owner')).toBe(true)
    expect(quickReplyAnswered(event, [reply('@Neon both please')], 'owner')).toBe(true)
    expect(quickReplyAnswered(event, [reply('@Neon what is a Quest 3S?')], 'owner')).toBe(false)
  })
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
