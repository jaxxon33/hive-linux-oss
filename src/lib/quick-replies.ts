import { approvalAction } from './approvals'
import type { ThreadEvent } from './types'

// Multiple-choice questions. An agent's message that ends
// with `Status: question` or `Status: review` and has `Choices:` lines gets
// tappable options under it:
//
//   Which platforms?
//   Choices (all that apply): iPhone / iPad / Mac
//   Status: question
//
// `Choices: A / B` is pick one; `Choices (all that apply): A / B` is pick any.
// The question is the nearest non-empty line above. Several questions may share
// one message. `Choices: Yes / No` keeps working exactly as before.
// Mirrors hive-apple Sources/Models/ApprovalCards.swift (ChoiceQuestion).

export interface ChoiceQuestion {
  prompt: string | null
  options: string[]
  multiple: boolean
}

const choicesLine = /^[*_]*choices[*_]*(?:\s*\((all that apply)\))?\s*[*_]*:[*_]*\s*(.+)$/iu
const maxQuestions = 10
const maxOptions = 12

function cleanPrompt(line: string): string | null {
  const text = line.trim()
    .replace(/^#{1,6}\s+/u, '')
    .replace(/^(?:[-*+]|\d{1,2}[.)])\s+/u, '')
    .replace(/\*\*|__/g, '')
    .trim()
  return text ? text.slice(0, 200) : null
}

/** The choice questions an explicit ask offers, in order; empty when none. */
export function choiceQuestions(content: string): ChoiceQuestion[] {
  const lines = content.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').map(line => line.trimEnd())
  if (lines.length < 2 || !['Status: question', 'Status: review'].includes(lines.at(-1) ?? '')) return []
  if (approvalAction(content) !== null) return []
  const questions: ChoiceQuestion[] = []
  for (let i = 0; i < lines.length - 1; i++) {
    const match = lines[i].trim().match(choicesLine)
    if (!match) continue
    const options: string[] = []
    for (const raw of match[2].split(' / ')) {
      const option = raw.trim()
      if (option && !options.some(o => o.toLowerCase() === option.toLowerCase())) options.push(option)
    }
    if (options.length < 2 || options.length > maxOptions) return []
    let prompt: string | null = null
    for (let j = i - 1; j >= 0; j--) {
      if (!lines[j].trim()) continue
      if (!choicesLine.test(lines[j].trim())) prompt = cleanPrompt(lines[j])
      break
    }
    questions.push({ prompt, options, multiple: !!match[1] })
  }
  return questions.length <= maxQuestions ? questions : []
}

export function offersQuickReply(content: string): boolean {
  return choiceQuestions(content).length > 0
}

/** One tap answers the message: a single pick-one question. */
export function answersOnTap(questions: ChoiceQuestion[]): boolean {
  return questions.length === 1 && !questions[0].multiple
}

/** Every pick-one question has its one answer and something was picked. */
export function choicesComplete(questions: ChoiceQuestion[], picks: string[][]): boolean {
  return questions.length > 0 && picks.some(p => p.length > 0)
    && questions.every((q, i) => q.multiple || (picks[i]?.length ?? 0) === 1)
}

function answerText(question: ChoiceQuestion, picked: string[] | undefined): string {
  const chosen = question.options.filter(option => picked?.includes(option))
  return chosen.length ? chosen.join(', ') : 'None'
}

/** A short summary for the Sending… toast and the Retry button. */
export function choiceSummary(questions: ChoiceQuestion[], picks: string[][]): string {
  return questions.length === 1 ? answerText(questions[0], picks[0]) : 'your answers'
}

/**
 * `@Agent Yes`, `@Agent iPhone, Mac`, or for several questions one numbered
 * line each: `1. Which platforms? → iPhone, Mac`.
 */
export function choiceReplyText(author: string, questions: ChoiceQuestion[], picks: string[][]): string {
  if (questions.length === 1) return `@${author} ${answerText(questions[0], picks[0])}`
  const lines = questions.map((q, i) => `${i + 1}. ${q.prompt ?? `Question ${i + 1}`} → ${answerText(q, picks[i])}`)
  return `@${author}\n${lines.join('\n')}`
}

/** Flip one option: pick-one replaces, all-that-apply toggles. */
export function togglePick(question: ChoiceQuestion, picked: string[], option: string): string[] {
  if (!question.multiple) return picked.includes(option) ? [] : [option]
  return picked.includes(option) ? picked.filter(o => o !== option) : [...picked, option]
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The owner already answered: a reply to this exact message that starts with
 * one of its options (or `None`), or the numbered form the buttons post.
 * Free text such as "Which build?" leaves the options open.
 */
export function quickReplyAnswered(question: ThreadEvent, events: ThreadEvent[], owner: string): boolean {
  const options = choiceQuestions(question.content).flatMap(q => q.options).concat('None')
  const starts = new RegExp(`^(?:${options.map(escape).join('|')})(?:[\\s.,!?]|$)`, 'iu')
  const mention = `@${question.label}`
  return events.some(event => {
    if (event.pubkey !== owner || event.replyTo !== question.id) return false
    let content = event.content.trim()
    if (content.toLowerCase().startsWith(mention.toLowerCase())) content = content.slice(mention.length).trim()
    return starts.test(content) || /^1\. .+ → /u.test(content)
  })
}
