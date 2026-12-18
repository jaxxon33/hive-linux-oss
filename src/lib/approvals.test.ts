import { describe, expect, it } from 'vitest'
import { approvalReply } from './approvals'
import {
  answersOnTap, choiceReplyText, choiceSummary, choicesComplete, eventChoices, offersQuickReply, quickReplyAnswered, togglePick,
} from './quick-replies'
import type { ChoiceQuestion, ThreadEvent } from './types'

const post = (id: string, label: string, content: string, choices?: ThreadEvent['choices']): ThreadEvent => ({
  id, label, content, pubkey: label, createdAt: '2026-11-17T03:00:00Z', mentionsOwner: false, choices,
})

describe('quick replies', () => {
  const questions: ChoiceQuestion[] = [
    { prompt: 'Serving customers?', options: ['Ice cream & drinks', 'Tickets & pool floats', 'Both'], multiple: false },
    { prompt: 'Which headsets?', options: ['Quest 3', 'Quest 3S', 'Quest 2'], multiple: true },
  ]

  it('reads server-parsed choices and answered state', () => {
    const open = post('ask', 'Claude Opus', 'Continue?', {
      questions: [{ prompt: 'Continue?', options: ['Yes', 'No'], multiple: false }],
      answered: false,
    })
    const done = post('ask2', 'Claude Opus', 'Continue?', {
      questions: [{ prompt: 'Continue?', options: ['Yes', 'No'], multiple: false }],
      answered: true,
    })
    const plain = post('plain', 'Claude Opus', 'Which build?')
    expect(offersQuickReply(open)).toBe(true)
    expect(quickReplyAnswered(open)).toBe(false)
    expect(quickReplyAnswered(done)).toBe(true)
    expect(offersQuickReply(plain)).toBe(false)
    expect(eventChoices(plain)).toEqual([])
    expect(answersOnTap(eventChoices(open))).toBe(true)
  })

  it('needs one pick for each pick-one question before Send, and toggles all-that-apply', () => {
    expect(answersOnTap(questions)).toBe(false)
    expect(choicesComplete(questions, [[], ['Quest 3']])).toBe(false)
    expect(choicesComplete(questions, [['Both'], []])).toBe(true)
    expect(togglePick(questions[0], ['Both'], 'Ice cream & drinks')).toEqual(['Ice cream & drinks'])
    expect(togglePick(questions[1], ['Quest 3'], 'Quest 2')).toEqual(['Quest 3', 'Quest 2'])
    expect(togglePick(questions[1], ['Quest 3', 'Quest 2'], 'Quest 3')).toEqual(['Quest 2'])
  })

  it('posts one numbered line per question, in option order', () => {
    const text = choiceReplyText('Neon', questions, [['Both'], ['Quest 2', 'Quest 3']])
    expect(text).toBe('@Neon\n1. Serving customers? → Both\n2. Which headsets? → Quest 3, Quest 2')
    expect(choiceReplyText('Neon', questions, [['Both'], []])).toContain('2. Which headsets? → None')
    expect(choiceSummary(questions, [['Both'], []])).toBe('your answers')
    const single: ChoiceQuestion[] = [{ prompt: 'Which headsets?', options: ['Quest 3', 'Quest 2'], multiple: true }]
    expect(choiceReplyText('Neon', single, [['Quest 2', 'Quest 3']])).toBe('@Neon Quest 3, Quest 2')
  })
})

describe('approval cards', () => {
  it('posts the reply text the plan names', () => {
    expect(approvalReply('Sol', 'approved', 'Merge PR #84')).toBe('@Sol Approved: Merge PR #84')
    expect(approvalReply('Sol', 'denied', 'Merge PR #84', 'not yet')).toBe('@Sol Denied: Merge PR #84 — not yet')
  })
})
