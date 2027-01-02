// Messages, projects, members, DMs, reactions and routines from the browser:
// what src-tauri/src/core.rs does, signed by the owner's extension.
import type { RoutineDraft } from '../routines'
import type { Draft, Member, ProjectDraft } from '../types'
import { failure, get, invalid, type Failure } from './http'
import { chatConfig, compose, imeta, MAX_ATTACHMENTS, once, publish, resolvePending, submit, upload } from './relay'
import { definition, deletion, KIND_WORKFLOW, uuid } from './routines'
import { extension, hex64, now, sign } from './signer'
import { actions, drafts, projects, type StoredProject } from './storage'

export type Outcome = { status: 'sent' | 'already_delivered'; eventId: string }
type Args = Record<string, any>

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)
const isFailure = (error: unknown, kind: string) => (error as Failure | null)?.kind === kind

export async function members(channelId: string): Promise<Member[]> {
  if (!validId(channelId)) throw invalid('Invalid project id.')
  const reply = await get<{ members?: Partial<Member>[] }>(`/api/channels/${channelId}/members`)
  return (reply.members ?? []).filter(m => hex64(m.pubkey)).map(m => ({
    pubkey: m.pubkey!,
    role: m.role ?? '',
    label: m.label ?? null,
    title: m.label ?? m.pubkey!.slice(0, 12),
  }))
}

interface Directory { members: { pubkey: string; isAgent?: boolean }[] }
export const people = () => get<Directory>('/api/people')

// ---- drafts ----

const draftKey = (channelId: string, rootId: string | null) => `${channelId}|${rootId ?? 'new'}`

export const draftGet = (a: Args): Draft => drafts.get(draftKey(a.channelId, a.rootId))

export function draftSave(a: Args) {
  const key = draftKey(a.channelId, a.rootId)
  const draft = drafts.get(key)
  // Text is frozen to what was signed until the send is resolved.
  if (!draft.pending) drafts.set(key, { ...draft, text: a.text, recipients: a.recipients })
}

export function draftClearPending(a: Args): Draft {
  const key = draftKey(a.channelId, a.rootId)
  const draft = { ...drafts.get(key), pending: null }
  drafts.set(key, draft)
  return draft
}

/** Answers signed for a question but not confirmed, by question id. */
export const pendingAnswers = (a: Args): Record<string, string> => drafts.pendingFor(`${draftKey(a.channelId, a.rootId)}|req|`)

export const attachmentUpload = (a: Args): Promise<Draft> => {
  const key = draftKey(a.channelId, a.rootId)
  return once(`send|${key}`, async () => {
    const before = drafts.get(key)
    if (before.pending || before.attachments.length >= MAX_ATTACHMENTS) {
      throw invalid('Finish the pending send or remove an attachment first.')
    }
    const attachment = await upload(await chatConfig(), a.name, Uint8Array.from(a.bytes as number[]))
    // Text may have been saved during the upload.
    const draft = drafts.get(key)
    draft.attachments.push(attachment)
    drafts.set(key, draft)
    return draft
  })
}

export const attachmentRemove = (a: Args): Promise<Draft> => {
  const key = draftKey(a.channelId, a.rootId)
  return once(`send|${key}`, async () => {
    const draft = drafts.get(key)
    if (draft.pending) throw invalid('Clear the pending send before editing.')
    if (!draft.attachments[a.index]) throw invalid('This attachment is no longer in the draft.')
    draft.attachments.splice(a.index, 1)
    drafts.set(key, draft)
    return draft
  })
}

export async function attachmentCheckIdentity() {
  extension()
}

// ---- messages ----

function threadTags(rootId: string | null, requestId: string | null): string[][] {
  if (!rootId) return []
  // An approval names the thread as root and the request as its parent.
  return requestId && requestId !== rootId
    ? [['e', rootId, '', 'root'], ['e', requestId, '', 'reply']]
    : [['e', rootId, '', 'reply']]
}

export async function sendMessage(a: Args): Promise<Outcome> {
  const { channelId, rootId = null, content, recipients, requestId = null } = a as
    { channelId: string; rootId: string | null; content: string; recipients: string[]; requestId: string | null }
  if (!validId(channelId) || (rootId && !hex64(rootId))) throw invalid('Invalid project or thread.')
  if (requestId && (!rootId || !hex64(requestId))) throw invalid('Invalid approval request.')
  if (typeof content !== 'string' || !Array.isArray(recipients)) throw invalid('Invalid message.')
  // An approval reply has a draft of its own, so it never freezes the composer.
  const key = draftKey(channelId, rootId) + (requestId ? `|req|${requestId}` : '')
  return once(`send|${key}`, async () => {
    const config = await chatConfig()
    const { attachments, pending } = drafts.get(key)
    const composed = compose(content, attachments)
    if (requestId && pending && pending.content !== composed) {
      throw invalid('A different reply is pending for this request. Retry that reply first.')
    }
    let event = pending
    if (pending) {
      event = await resolvePending(config, pending)
      if (!event) {
        drafts.clear(key)
        return { status: 'already_delivered', eventId: pending.id }
      }
    } else {
      if (!composed.trim()) throw invalid('Write a message first.')
      if (composed.length > 32_000) throw invalid('The message is longer than 32,000 characters.')
      if (!recipients.length) throw invalid('Choose who receives this message.')
      const roster = new Set((await members(channelId)).map(m => m.pubkey))
      if (recipients.some(r => !roster.has(r))) throw invalid('A selected recipient is not a member of this project.')
      event = await sign(config.ownerPubkey, 9, [
        ['h', channelId],
        ...[...new Set(recipients)].sort().map(p => ['p', p]),
        ...threadTags(rootId, requestId),
        ...attachments.map(imeta),
      ], composed)
    }
    // Keep the signed event before anything is sent.
    drafts.set(key, { text: content, recipients, attachments, pending: event! })
    await submit(config, event!)
    drafts.clear(key)
    return { status: 'sent', eventId: event!.id }
  })
}

// ---- reactions, DMs, members ----

export const reactions = (root: string) => {
  if (!hex64(root)) throw invalid('Invalid thread.')
  return get(`/api/reactions?root=${root}`)
}

export async function react({ root, eventId, author, emoji }: Args) {
  if (![root, eventId, author].every(hex64) || !['👍', '❤️', '🎉', '👀', '✅'].includes(emoji)) throw invalid('Invalid reaction.')
  const page = await get<{ events?: { id: string; pubkey?: string }[] }>(`/api/triage/thread?root=${root}&focus=${eventId}`)
  if (!page.events?.some(e => e.id === eventId && e.pubkey === author)) throw invalid('That message is no longer available.')
  await publish(`reaction:${eventId}:${emoji}`, 7, [['e', eventId], ['p', author]], emoji)
  return reactions(root)
}

export async function dmOpen({ participants }: Args): Promise<string> {
  if (!Array.isArray(participants)) throw invalid('Choose one to eight other people.')
  const { ownerPubkey } = await chatConfig()
  const peers = [...new Set(participants as string[])].sort()
  if (!peers.length || peers.length > 8 || peers.length !== participants.length ||
    peers.some(p => !hex64(p) || p === ownerPubkey)) throw invalid('Choose one to eight other people.')
  const known = new Set((await people()).members.map(m => m.pubkey))
  if (peers.some(p => !known.has(p))) throw invalid('A selected person is no longer available. Refresh the list.')
  const action = `dm:${peers.join(',')}`
  const find = async () => {
    const dm = await get<{ channelId?: string | null; hidden?: boolean }>(`/api/dms?participants=${peers.join(',')}`)
    if (!dm.channelId || dm.hidden === true) return null
    actions.clearAll(`${action}|`)
    return dm.channelId
  }
  const existing = await find()
  if (existing) return existing
  // A receipt does not name the channel, so look it up even after a failure.
  const failed = await publish(action, 41010, peers.map(p => ['p', p]), '').then(() => null, error => ({ error }))
  for (let n = 0; n < 5; n++) {
    const opened = await find()
    if (opened) return opened
    await pause(250)
  }
  if (failed) throw failed.error
  throw failure('pending', 'The DM was sent but is not visible yet. Try Open again.')
}

const manages = (roster: Member[], owner: string) =>
  roster.some(m => m.pubkey === owner && (m.role === 'owner' || m.role === 'admin'))

export async function memberChange({ channelId, pubkey, add }: Args): Promise<Member[]> {
  if (!uuid(channelId)) throw invalid('Invalid project id.')
  if (!hex64(pubkey)) throw invalid('Invalid member identity.')
  const { ownerPubkey } = await chatConfig()
  const roster = await members(channelId)
  if (pubkey === ownerPubkey || !manages(roster, ownerPubkey)) {
    throw invalid('Only the project owner or an admin can manage its members.')
  }
  const existing = roster.find(m => m.pubkey === pubkey)
  if (existing?.role === 'owner' || existing?.role === 'admin') throw invalid('Owners and admins cannot be removed here.')
  const action = `member:${channelId}:${pubkey}:${add}`
  if (add === !!existing) {
    actions.clearAll(`${action}|`)
    return roster
  }
  const tags = [['h', channelId], ['p', pubkey]]
  if (add) {
    const person = (await people()).members.find(p => p.pubkey === pubkey)
    if (!person) throw invalid('That person is no longer available.')
    tags.push(['role', person.isAgent === true ? 'bot' : 'member'])
  }
  const failed = await publish(action, add ? 9000 : 9001, tags, '').then(() => null, error => ({ error }))
  for (let n = 0; n < 5; n++) {
    const next = await members(channelId)
    if (next.some(m => m.pubkey === pubkey) === add) {
      actions.clearAll(`${action}|`)
      return next
    }
    await pause(250)
  }
  if (failed) throw failed.error
  throw failure('pending', 'The relay accepted the change. Refresh members to confirm it.')
}

/** Add an agent to a project with the bot role, unless it is already there. */
export async function addBot(channelId: string, pubkey: string) {
  if (!uuid(channelId)) throw invalid('Invalid project.')
  if (!hex64(pubkey)) throw invalid('Invalid member identity.')
  const { ownerPubkey } = await chatConfig()
  const roster = await members(channelId)
  if (!manages(roster, ownerPubkey)) throw invalid('Only the project owner or an admin can add agents.')
  const existing = roster.find(m => m.pubkey === pubkey)
  if (pubkey === ownerPubkey || existing?.role === 'owner' || existing?.role === 'admin') {
    throw invalid('Owners and admins cannot be added as bots.')
  }
  const isBot = (list: Member[]) => list.some(m => m.pubkey === pubkey && m.role === 'bot')
  if (!isBot(roster)) {
    await publish(`hosted-member:${channelId}:${pubkey}`, 9000, [['h', channelId], ['p', pubkey], ['role', 'bot']], '')
    if (!isBot(await members(channelId))) {
      throw failure('pending_membership', 'Membership sent. Refresh the project before messaging to confirm access.')
    }
  }
  return { added: true }
}

// ---- new project ----

const PROJECT = 'draft'
export function projectDraftGet(): StoredProject {
  const saved = projects.get(PROJECT)
  if (saved) return saved
  const draft: StoredProject = {
    channelId: crypto.randomUUID(), name: '', about: '', visibility: 'private', selected: [], created: false, added: [], event: null,
  }
  // Kept from the start, so a retry reuses the same id.
  projects.set(PROJECT, draft)
  return draft
}

export function projectDraftUpdate({ name, about, visibility, selected }: Args): ProjectDraft {
  const draft = projectDraftGet()
  if (draft.event || draft.created) return draft
  if (visibility !== 'private' && visibility !== 'open') throw invalid('Visibility must be private or open.')
  const next: StoredProject = { ...draft, name, about, visibility, selected: [...new Set((selected as string[]).filter(hex64))].sort() }
  projects.set(PROJECT, next)
  return next
}

export const projectDraftDiscard = () => projects.clear(PROJECT)

/** Create the project, then add each agent. Every confirmed step is saved, so
 *  a retry continues where it stopped. */
export const projectCreate = () => once('project', async () => {
  const draft = projectDraftGet()
  const name = draft.name.trim()
  if (!name || [...name].length > 100) throw invalid('Enter a project name of up to 100 characters.')
  const config = await chatConfig()
  if (!draft.created) {
    const roster = await members(draft.channelId).catch(() => [])
    if (!roster.some(m => m.pubkey === config.ownerPubkey && m.role === 'owner')) {
      const event = draft.event
        ? await resolvePending(config, draft.event)
        : await sign(config.ownerPubkey, 9007, [
          ['h', draft.channelId], ['name', name], ['channel_type', 'stream'], ['visibility', draft.visibility],
          ...(draft.about ? [['about', draft.about]] : []),
        ], '')
      if (event) {
        draft.event = event
        projects.set(PROJECT, draft)
        // This exact id came from our own draft, so a duplicate means it exists.
        await submit(config, event).catch(error => {
          if (!isFailure(error, 'duplicate_project')) throw error
        })
      }
    }
    draft.created = true
    projects.set(PROJECT, draft)
  }
  for (const pubkey of draft.selected.filter(p => !draft.added.includes(p))) {
    await submit(config, await sign(config.ownerPubkey, 9000, [['h', draft.channelId], ['p', pubkey], ['role', 'bot']], ''))
    draft.added.push(pubkey)
    projects.set(PROJECT, draft)
  }
  projects.clear(PROJECT)
  return { channelId: draft.channelId, completed: true }
})

// ---- routines ----

export async function routineSave(draft: RoutineDraft) {
  const { tags, yaml } = definition(draft)
  await publish(`routine:${draft.id}`, KIND_WORKFLOW, tags, yaml)
}

export async function routineDelete(id: string) {
  await publish(`routine-delete:${id}`, 5, deletion((await chatConfig()).ownerPubkey, id), '')
}

/** True when the routine still has to be made; false when it is live. */
async function routineMissing(id: string): Promise<boolean> {
  const found = await get<{ state?: string }>(`/api/routines/${id}`).catch(error => {
    if (isFailure(error, 'http') && (error as Failure).message === 'HTTP 404') return { state: undefined }
    throw error
  })
  switch (found.state) {
    case 'live': return false
    case 'none': return true
    case 'deleted': throw invalid('This routine was deleted. Ask the agent again or make it in Jobs.')
    case 'taken': throw invalid("Another key already uses this routine's id.")
    default: throw invalid('Update the Hive server to create routines from chat.')
  }
}

/** Create a routine an agent proposed, then send the reply that carries its id. */
export async function routineFromCard({ expectedServer, draft, channelId, rootId, content, recipients, requestId }: Args) {
  if (expectedServer !== location.origin) throw invalid('The server changed. Open the thread again.')
  if (draft.revision != null || !draft.enabled || draft.channelId !== channelId) throw invalid('Not a new routine for this project.')
  if (!content.endsWith(` — routine ${draft.id}`)) throw invalid('The reply must carry the routine receipt.')
  const { tags, yaml } = definition(draft)
  if (await routineMissing(draft.id)) {
    const config = await chatConfig()
    // Dated a minute back and looked up again after signing: anything another
    // device wrote meanwhile is newer, so the relay keeps that one.
    const event = await sign(config.ownerPubkey, KIND_WORKFLOW, tags, yaml, now() - 60)
    if (await routineMissing(draft.id)) await submit(config, event)
  }
  return sendMessage({ channelId, rootId, content, recipients, requestId })
}
