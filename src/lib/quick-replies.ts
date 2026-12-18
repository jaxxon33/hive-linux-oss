import type { ChoiceQuestion, ThreadEvent } from './types'

export type { ChoiceQuestion } from './types'

// Multiple-choice questions parsed by hive-api on `ThreadEvent.choices`.
// The client keeps selection state and builds the signed reply text.

/** Server-parsed choice questions for an event; empty when none. */
export function eventChoices(event: ThreadEvent): ChoiceQuestion[] {
  return event.choices?.questions ?? []
}

export function offersQuickReply(event: ThreadEvent): boolean {
  return eventChoices(event).length > 0
}

export function quickReplyAnswered(event: ThreadEvent): boolean {
  return event.choices?.answered === true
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
