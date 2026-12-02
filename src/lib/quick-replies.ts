import { approvalAction } from './approvals'
import type { ThreadEvent } from './types'

export const quickReplies = ['Yes', 'No'] as const
export type QuickReply = typeof quickReplies[number]

export function offersQuickReply(content: string): boolean {
  const lines = content.replace(/(?:\r?\n)+$/, '').split(/\r?\n/)
  return lines.at(-2) === 'Choices: Yes / No'
    && ['Status: question', 'Status: review'].includes(lines.at(-1) ?? '')
    && approvalAction(content) === null
}

export function quickReplyText(author: string, reply: QuickReply): string {
  return `@${author} ${reply}`
}

export function quickReplyAnswered(question: ThreadEvent, events: ThreadEvent[], owner: string): boolean {
  const mention = `@${question.label} `
  return events.some(event => {
    if (event.pubkey !== owner || event.replyTo !== question.id) return false
    const content = event.content.trim()
    const answer = content.toLowerCase().startsWith(mention.toLowerCase()) ? content.slice(mention.length) : content
    return /^(yes|no)(?:[\s.,!?]|$)/i.test(answer)
  })
}
