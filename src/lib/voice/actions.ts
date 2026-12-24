// The server side of Talk. Settle and Snooze act only on the version the owner
// heard, then read the list again to see what really happened (hive-apple
// WatchTriageExecutor.swift). A reply is posted once.
import { ApiError, type api as serverApi } from '../api'
import { trackSend } from '../phone'
import type { TriagePayload } from '../types'
import type { ActionOutcome, Recipient, SendOutcome, VoiceAction, VoiceSend } from './conversation'
import { clean, type VoiceItem } from './report'

type Server = Pick<typeof serverApi, 'triage' | 'triageAction' | 'chatConfig' | 'members' | 'thread' | 'sendMessage' | 'pendingAnswers'>
type Acted = { outcome: ActionOutcome; message: string }

/** Refusals that mean nothing was written. Anything else may have landed. */
const REFUSED = new Set(['auth_rejected', 'missing_key', 'no_secret_service', 'wrong_identity', 'no_server', 'invalid', 'refused'])
const kindOf = (e: unknown) => (e instanceof ApiError ? e.kind : null)

/** Threads with a settle or snooze still on its way, even if Talk was closed and reopened. */
const inFlight = new Set<string>()

export async function settleOrSnooze(server: Server, request: VoiceAction): Promise<Acted> {
  const { rootId } = request.item
  if (inFlight.has(rootId)) return { outcome: 'failed', message: 'Still working on this one' }
  inFlight.add(rootId)
  try {
    return await act(server, request)
  } finally {
    inFlight.delete(rootId)
  }
}

async function act(server: Server, { item, preset }: VoiceAction): Promise<Acted> {
  const { rootId, lastId, lastAt } = item
  const stale: Acted = { outcome: 'stale', message: 'That thread changed. Nothing was done.' }
  const uncertain = (message: string): Acted => ({ outcome: 'uncertain', message })
  const find = (payload: TriagePayload) => payload.threads.find((t) => t.rootId === rootId)

  const before = await server.triage().catch(() => null)
  if (!before) return { outcome: 'failed', message: "Can't reach Hive. Nothing changed." }
  const seen = find(before)
  if (seen?.status !== 'needs_you' || seen.lastId !== lastId || seen.lastAt !== lastAt) return stale
  try {
    const reply = await server.triageAction(preset
      ? { action: 'snooze', rootIds: [rootId], preset }
      : { action: 'settle', items: [{ rootId, upTo: lastId, upToAt: lastAt }] })
    if (Array.isArray(reply?.refused) && reply.refused.includes(rootId)) return stale
  } catch (e) {
    if (REFUSED.has(kindOf(e) ?? '')) return { outcome: 'failed', message: (e as Error).message }
    return uncertain('Not confirmed. Check the list, then choose again.')
  }

  const after = await server.triage().catch(() => null)
  if (!after) return uncertain('Sent, but not confirmed. Check the list, then choose again.')
  // Settled threads are left out of the list.
  const now = find(after)
  if (now?.status === 'needs_you') return uncertain('The server still lists it. Check, then choose again.')
  if (!preset) {
    return now?.status === 'snoozed' ? uncertain('Now snoozed, not settled. Check the list.') : { outcome: 'confirmed', message: 'Settled' }
  }
  if (!now || now.status === 'settled') return uncertain('Now settled, not snoozed. Check the list.')
  if (now.status !== 'snoozed') return uncertain('It moved, but not as asked. Check the list.')
  if (!now.snoozeUntil) return uncertain('Snoozed with no wake time. Check the list.')
  return { outcome: 'confirmed', message: `Snoozed. Until ${wakeTime(now.snoozeUntil)}` }
}

const wakeTime = (at: string) =>
  new Date(at).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })

/** Whoever wrote the latest message, if they are still in the project and are not the owner. */
export async function replyRecipient(server: Server, item: VoiceItem): Promise<Recipient | null> {
  try {
    const [config, members, read] = await Promise.all([
      server.chatConfig(), server.members(item.channelId), server.thread(item.rootId, item.lastId),
    ])
    const author = read.events.find((e) => e.id === item.lastId)?.pubkey?.toLowerCase()
    const member = members.find((m) => m.pubkey.toLowerCase() === author)
    if (!member || author === config.ownerPubkey.toLowerCase()) return null
    return { pubkey: member.pubkey, name: clean(member.title) || item.who, title: member.title }
  } catch {
    return null
  }
}

/** Posted as an answer to the message that was read out, so a draft in the composer is left alone. */
export async function sendReply(server: Server, { item, recipient, text }: VoiceSend): Promise<SendOutcome & { eventId?: string }> {
  const nudge = trackSend('reply', item.rootId)
  nudge.sending()
  try {
    const { eventId } = await server.sendMessage(item.channelId, item.rootId, `@${recipient.title} ${text}`, [recipient.pubkey], item.lastId)
    nudge.ended()
    return { result: 'sent', eventId }
  } catch (e) {
    nudge.failed()
    return failedSend(e, async () => {
      // A signed reply is kept before it is posted. None kept: it never went out.
      const kept = await server.pendingAnswers(item.channelId, item.rootId).catch(() => null)
      return !kept || item.lastId in kept
    })
  }
}

async function failedSend(e: unknown, mayBeOut: () => Promise<boolean>): Promise<SendOutcome> {
  const kind = kindOf(e)
  // A relay that answered with a server error may still have stored it.
  if (kind && REFUSED.has(kind) && !/HTTP 5\d\d|previous send/.test((e as Error).message)) {
    return { result: 'failed', reason: kind === 'refused' ? 'The relay refused it' : (e as Error).message }
  }
  if (await mayBeOut()) return { result: 'uncertain' }
  return { result: 'failed', reason: kind === 'network' ? "Couldn't reach Hive" : e instanceof Error ? e.message : "Couldn't send it" }
}
