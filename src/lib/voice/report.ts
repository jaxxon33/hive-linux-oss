// What Talk says about the threads that need the owner. The wording, order and
// limits are the iPhone app's (hive-apple VoiceReport.swift), so both phones
// read the same list the same way.
import { parse } from '../dates'
import { isAsk } from '../triage'
import type { TriageThread } from '../types'

/** One needs-you thread as it is spoken. */
export interface VoiceItem {
  rootId: string
  channelId: string
  /** The version the owner heard. Settle and Snooze are refused if the server moved on. */
  lastId: string
  lastAt: string
  who: string
  /** Fit to be spoken: "ui design", or "a direct message". */
  place: string
  kind: 'question' | 'review' | 'done' | 'update'
  /** The decision or question, short and plain. */
  ask: string
  /** Spoken waiting time ("2 hours"). */
  waited: string
  urgency: 'overdue' | 'ask' | 'update' | 'done'
}

const DM = 'a direct message'
export const NOTHING = 'Nothing needs you right now.'

/** Needs-you threads in Next order: asks, other needs, then done reports. */
export function voiceItems(threads: readonly TriageThread[], now = Date.now()): VoiceItem[] {
  const rank = (t: TriageThread) => (isAsk(t) ? 0 : t.reportKind === 'done' ? 2 : 1)
  // sort() is stable, so triage order holds within each group.
  return threads.filter((t) => t.status === 'needs_you').sort((a, b) => rank(a) - rank(b)).map((t) => voiceItem(t, now))
}

export function voiceItem(t: TriageThread, now = Date.now()): VoiceItem {
  const kind = t.reportKind === 'question' || t.reportKind === 'review' || t.reportKind === 'done' ? t.reportKind : 'update'
  return {
    rootId: t.rootId,
    channelId: t.channelId,
    lastId: t.lastId,
    lastAt: t.lastAt,
    who: clean(t.lastLabel) || 'Someone',
    place: t.channelType === 'dm' ? DM : spokenName(t.channelName),
    kind,
    ask: decision(t.lastSnippet, clean(t.title ?? t.rootSnippet)),
    waited: duration(t.waiting?.since ?? t.lastAt, now),
    urgency: t.waiting?.overdue ? 'overdue' : isAsk(t) ? 'ask' : kind === 'done' ? 'done' : 'update',
  }
}

const KINDS = [
  ['question', 'question', 'questions'],
  ['review', 'review', 'reviews'],
  ['update', 'update', 'updates'],
  ['done', 'done report', 'done reports'],
] as const

/** "3 things need you: 2 questions and 1 done report." */
export function overview(items: readonly VoiceItem[]): string {
  if (!items.length) return NOTHING
  const counts = KINDS.flatMap(([kind, one, many]) => {
    const n = items.filter((i) => i.kind === kind).length
    return n ? [`${n} ${n === 1 ? one : many}`] : []
  })
  return `${items.length === 1 ? '1 thing needs you' : `${items.length} things need you`}: ${joinNames(counts)}.`
}

/** "Number 2 of 3. Codex in ui asks you a question. Should I ship it? Waiting 2 hours." */
export function summary(item: VoiceItem, position: number, total: number): string {
  const parts = total > 1 ? [`Number ${position} of ${total}.`] : []
  parts.push(headline(item) + '.')
  if (item.ask) parts.push(sentence(item.ask))
  parts.push(waiting(item))
  return parts.join(' ')
}

export function headline(item: VoiceItem): string {
  const verb = {
    question: 'asks you a question',
    review: 'wants your review',
    done: 'reports it is done',
    update: 'posted an update',
  }[item.kind]
  return `${item.who} in ${item.place} ${verb}`
}

export function waiting({ urgency, waited }: VoiceItem): string {
  if (urgency === 'overdue') return `Overdue. Waiting ${waited}.`
  return urgency === 'ask' ? `Waiting ${waited}.` : `Posted ${waited} ago.`
}

/** "less than a minute", "5 minutes", "2 hours", "3 days". */
export function duration(since: string, now = Date.now()): string {
  const at = parse(since)
  if (at === null) return 'a while'
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return 'less than a minute'
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${minutes} minutes`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return hours === 1 ? '1 hour' : `${hours} hours`
  return `${Math.floor(hours / 24)} days`
}

/** "Sol", "Sol and Codex", "Sol, Codex and Neon". */
export function joinNames(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Text that ends like a sentence. */
export function sentence(text: string): string {
  const trimmed = text.trim()
  return !trimmed || /[.?!…]$/.test(trimmed) ? trimmed : trimmed + '.'
}

// ---- post text, made fit to be read aloud ----

const MAX_ASK = 160
const OPENING_SENTENCES = 3
const OPENING_LIMIT = 400

/** Markdown, links, code and ids removed; one line. */
export function clean(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/nostr:\S+/g, ' ')
    .replace(/\b[0-9a-fA-F]{12,}\b/g, ' ')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "ui-design" reads better as "ui design". */
export const spokenName = (raw: string) => clean(raw.replace(/[-_]/g, ' ')) || 'a project'

/** What a post asks: its last question, else its first sentence. A very short
 *  question keeps the sentence before it for context. */
export function decision(snippet: string, fallback = ''): string {
  const sentences = split(clean(snippet))
  if (!sentences.length) return shorten(fallback)
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (!sentences[i].endsWith('?')) continue
    return shorten(sentences[i].length < 15 && i > 0 ? `${sentences[i - 1]} ${sentences[i]}` : sentences[i])
  }
  return shorten(sentences[0])
}

/** Cut at a word, so a long post stays a short spoken line. */
export function shorten(text: string): string {
  const chars = [...text]
  if (chars.length <= MAX_ASK) return text
  const head = chars.slice(0, MAX_ASK).join('')
  const cut = head.lastIndexOf(' ')
  return (cut < 0 ? head : head.slice(0, cut)).replace(/^[ ,;:-]+|[ ,;:-]+$/g, '') + '…'
}

/** Sentences, each keeping its closing mark. A mark inside a word ("v1.2") does not split. */
export const split = (text: string): string[] =>
  text.split(/(?<=[.?!])(?= |$)/).map((s) => s.trim()).filter(Boolean)

const STATUS_LINE = /^\s*\**status:?\**\s*:?\s*(done|question|review)\b.*$/im

/** The `Status: done|question|review` line agents end a report with. */
export const hasStatusLine = (content: string) => STATUS_LINE.test(content)

/** A post as speech: its opening sentences, then the rest for "More". */
export function spoken(content: string): { opening: string; rest: string } {
  const sentences = split(clean(content.replace(new RegExp(STATUS_LINE, 'gim'), '')))
  let count = 0
  let used = 0
  while (count < sentences.length && count < OPENING_SENTENCES) {
    if (count > 0 && used + sentences[count].length > OPENING_LIMIT) break
    used += sentences[count].length + 1
    count++
  }
  return { opening: sentences.slice(0, count).join(' '), rest: sentences.slice(count).join(' ') }
}
