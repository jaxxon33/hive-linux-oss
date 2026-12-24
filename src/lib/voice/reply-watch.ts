// After a dictated message, which post is the answer to read aloud
// (hive-apple AgentReplyWatch.swift).
// - Only the agents the message went to count, and only posts after it.
// - A post with a `Status:` line is an answer. One without is an answer once
//   its agent has stopped working and been quiet for a while; until then it is
//   progress.
// - It plays by itself when a voice message started the thread, or when it
//   replies to the message or mentions the owner. Otherwise the owner presses Play.
import { parse } from '../dates'
import type { ThreadEvent } from '../types'
import { hasStatusLine } from './report'

export interface WatchedAgent { pubkey: string; name: string }
export interface AgentReply { id: string; pubkey: string; name: string; content: string }
export interface ReplyWatch {
  channelId: string
  rootId: string
  sentEventId: string
  sentAt: number
  agents: WatchedAgent[]
  /** A voice message started this thread, so every reply in it answers the owner. */
  voiceThread: boolean
}
export type WatchDecision =
  | { is: 'waiting' }
  /** The agent has posted but is still working: show it, don't speak it. */
  | { is: 'progress'; reply: AgentReply }
  | { is: 'answer'; reply: AgentReply; autoPlay: boolean }
  /** Everyone has answered, or it has been too long. */
  | { is: 'finished' }

/** Quiet time before a post without a Status line counts as the answer. */
const SETTLE = 20_000
const LIFETIME = 30 * 60_000
/** Phone and relay clocks differ a little. */
const CLOCK_SKEW = 5000

/** `events` is the thread, oldest first; `handled` holds replies already played or shown. */
export function watchDecision(watch: ReplyWatch, events: readonly ThreadEvent[], working: (pubkey: string) => boolean,
  handled: ReadonlySet<string>, now: number): WatchDecision {
  if (now - watch.sentAt > LIFETIME) return { is: 'finished' }
  const sent = events.findIndex((e) => e.id === watch.sentEventId)
  const after = sent >= 0 ? events.slice(sent + 1) : events.filter((e) => (parse(e.createdAt) ?? -Infinity) >= watch.sentAt - CLOCK_SKEW)
  let left = 0
  let progress: AgentReply | null = null
  for (const agent of watch.agents) {
    const posts = after.filter((e) => e.pubkey?.toLowerCase() === agent.pubkey.toLowerCase())
    if (posts.some((e) => handled.has(e.id))) continue
    left++
    const latest = posts.at(-1)
    if (!latest) continue
    const quiet = now - (parse(latest.createdAt) ?? Infinity) >= SETTLE && !working(agent.pubkey)
    const answer = posts.find((e) => hasStatusLine(e.content)) ?? (quiet ? latest : null)
    if (answer) {
      const autoPlay = watch.voiceThread || watch.rootId === watch.sentEventId || answer.replyTo === watch.sentEventId || answer.mentionsOwner
      return { is: 'answer', reply: asReply(answer, agent), autoPlay }
    }
    progress ??= asReply(latest, agent)
  }
  if (!left) return { is: 'finished' }
  return progress ? { is: 'progress', reply: progress } : { is: 'waiting' }
}

const asReply = (e: ThreadEvent, agent: WatchedAgent): AgentReply => ({ id: e.id, pubkey: agent.pubkey, name: agent.name, content: e.content })

/** A short list of ids kept on this phone, newest last. */
export class RememberedIds {
  constructor(private key: string, private storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStorage) {}

  private read(): string[] {
    try {
      const ids = JSON.parse(this.storage().getItem(this.key) ?? '[]')
      return Array.isArray(ids) ? ids : []
    } catch {
      return []
    }
  }

  has(id: string) {
    return this.read().includes(id)
  }

  set(id: string, on = true) {
    const ids = this.read().filter((other) => other !== id)
    if (on) ids.push(id)
    try {
      this.storage().setItem(this.key, JSON.stringify(ids.slice(-50)))
    } catch { /* Storage can be full; voice still works for this message. */ }
  }
}

/** Threads a voice message started. */
export const voiceThreads = new RememberedIds('hive2.voiceThreads')
/** Drafts with dictated words, so the reply is still read aloud after the draft is reopened. */
export const voiceDrafts = new RememberedIds('hive2.voiceDrafts')
