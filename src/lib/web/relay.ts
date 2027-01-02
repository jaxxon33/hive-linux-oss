// Signed writes to the relay, with the same recovery rules as
// src-tauri/src/publisher.rs and attachments.rs.
import type { Attachment, ChatConfig } from '../types'
import { failure, get, invalid, send, setSession, unexpected } from './http'
import { encode, hex64, nip98, now, sha256Hex, sign, type SignedEvent } from './signer'
import { actions } from './storage'

/** After this many seconds the relay may refuse the old timestamp, so an
 *  unconfirmed event is looked up, and signed again only if it never arrived. */
const REUSE_WINDOW = 600
export const MAX_ATTACHMENTS = 8
const MAX_UPLOAD = 50 * 1024 * 1024

const badAddress = () => failure('bad_address', 'The relay address is invalid.')

export async function chatConfig(): Promise<ChatConfig> {
  const config = await get<ChatConfig>('/api/chat/config')
  if (!hex64(config.ownerPubkey?.toLowerCase())) throw failure('bad_response', 'The server reported an invalid owner key.')
  return { ...config, ownerPubkey: config.ownerPubkey.toLowerCase() }
}

function parse(address: string): URL {
  try {
    const url = new URL(address)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url
  } catch {
    /* reported below */
  }
  throw badAddress()
}

/** Straight to the relay when it shares this page's address; otherwise through
 *  hive-api, which passes the signed request on unchanged. */
async function toRelay(action: 'events' | 'query' | 'upload', url: string, authorization: string,
  body: BodyInit, headers: Record<string, string>): Promise<Response> {
  const method = action === 'upload' ? 'PUT' : 'POST'
  const timeout = action === 'upload' ? 120_000 : 30_000
  if (new URL(url).origin === location.origin) {
    return send(url, { method, body, credentials: 'omit', headers: { ...headers, Authorization: authorization } }, timeout)
  }
  const reply = await send(`/api/relay/${action}`,
    { method, body, headers: { ...headers, 'x-buzz-triage': '1', 'x-relay-authorization': authorization } }, timeout)
  if (!reply.headers.has('x-hive-relay') && (reply.status === 401 || reply.status === 403)) {
    setSession(null)
    throw failure('auth_rejected', 'Sign in again in Settings. Your draft is saved.')
  }
  return reply
}

const eventsUrl = (config: ChatConfig) => parse(config.nip98EventsUrl).href

function queryUrl(config: ChatConfig): string {
  const url = parse(config.nip98EventsUrl)
  if (!url.pathname.endsWith('/events')) throw badAddress()
  url.pathname = url.pathname.replace(/events$/, 'query')
  return url.href
}

async function signedPost(config: ChatConfig, action: 'events' | 'query', url: string, body: string) {
  return toRelay(action, url, await nip98(config.ownerPubkey, url, 'POST', body), body, { 'Content-Type': 'application/json' })
}

/** Send one event. Only a receipt naming this event counts as delivered. */
export async function submit(config: ChatConfig, event: SignedEvent): Promise<void> {
  if (event.pubkey !== config.ownerPubkey) throw failure('wrong_identity', 'This key belongs to a different identity.')
  const reply = await signedPost(config, 'events', eventsUrl(config), JSON.stringify(event))
  const said = (await reply.json().catch(() => null)) as
    { accepted?: unknown; event_id?: unknown; message?: unknown; error?: unknown } | null
  if (!reply.ok) {
    throw failure('refused', typeof said?.error === 'string' ? said.error
      : `Relay request failed (HTTP ${reply.status}). Your draft is saved.`)
  }
  if (said?.event_id !== event.id || typeof said.accepted !== 'boolean') throw unexpected()
  if (said.accepted) return
  const message = typeof said.message === 'string' ? said.message : ''
  if (event.kind === 9007 && message === 'duplicate: channel already exists') {
    throw failure('duplicate_project', 'This project already exists.')
  }
  // The relay already has this very event: it is delivered.
  if (event.kind !== 9007 && message.startsWith('duplicate:')) return
  throw failure('refused', message || 'The relay refused this event. Your draft is saved.')
}

async function contains(config: ChatConfig, event: SignedEvent): Promise<boolean> {
  const body = JSON.stringify([{ authors: [event.pubkey], ids: [event.id], kinds: [event.kind], limit: 1 }])
  const reply = await signedPost(config, 'query', queryUrl(config), body)
  if (!reply.ok) throw failure('refused', `Couldn't confirm the previous send (HTTP ${reply.status}). Your draft is saved.`)
  const found = (await reply.json().catch(() => null)) as SignedEvent[] | null
  if (!Array.isArray(found) || found.length > 1 || found.some(e => e?.id !== event.id || e.sig !== event.sig)) throw unexpected()
  return found.length === 1
}

/** What to send for an event whose receipt was lost: the same one, a freshly
 *  signed copy, or null when the relay has it. */
export async function resolvePending(config: ChatConfig, previous: SignedEvent): Promise<SignedEvent | null> {
  if (previous.pubkey !== config.ownerPubkey) throw failure('wrong_identity', 'This key belongs to a different identity.')
  if (Math.abs(now() - previous.created_at) < REUSE_WINDOW) return previous
  if (await contains(config, previous)) return null
  return sign(config.ownerPubkey, previous.kind, previous.tags, previous.content)
}

const busy = new Set<string>()
/** One send at a time per draft or action. */
export async function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (busy.has(key)) throw failure('busy', 'This is already being sent.')
  busy.add(key)
  try {
    return await work()
  } finally {
    busy.delete(key)
  }
}

/** Sign and send one action. The signed event is kept until its receipt
 *  arrives, so a retry sends the same event rather than a second one. */
export async function publish(action: string, kind: number, tags: string[][], content: string): Promise<void> {
  const key = `${action}|${JSON.stringify([kind, tags, content])}`
  await once(key, async () => {
    const config = await chatConfig()
    const previous = actions.get(key)
    const event = previous ? await resolvePending(config, previous) : await sign(config.ownerPubkey, kind, tags, content)
    if (event) {
      actions.set(key, event)
      await submit(config, event)
    }
    actions.clear(key)
  })
}

const SAFE_MIME = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i

export async function upload(config: ChatConfig, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Attachment> {
  if (!bytes.length || bytes.length > MAX_UPLOAD) throw invalid('Choose a nonempty file up to 50 MB.')
  const url = parse(config.relayUrl.replace(/^ws(s?):/i, 'http$1:'))
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/upload`
  url.search = url.hash = ''
  const hash = sha256Hex(bytes)
  const auth = await sign(config.ownerPubkey, 24242,
    [['t', 'upload'], ['x', hash], ['expiration', String(now() + 600)], ['server', url.host]], 'Upload file')
  const reply = await toRelay('upload', url.href, `Nostr ${encode(auth, true)}`, bytes,
    { 'X-SHA-256': hash, 'Content-Type': 'application/octet-stream' })
  if (!reply.ok) throw failure('upload', `Upload refused (HTTP ${reply.status}). Your draft is saved.`)
  const got = (await reply.json().catch(() => null)) as Partial<Attachment> | null
  if (!got || typeof got !== 'object') throw failure('upload', "The relay didn't confirm this file.")
  let media: URL
  try {
    if (typeof got.url !== 'string') throw badAddress()
    media = parse(got.url)
  } catch {
    throw failure('upload', 'The relay returned an unexpected file descriptor.')
  }
  const mime = typeof got.type === 'string' ? got.type.trim() : ''
  const validPath = new RegExp(`^/media/${hash}\\.[a-z0-9]{1,16}$`, 'i').test(media.pathname)
  if (
    got.sha256 !== hash ||
    got.size !== bytes.length ||
    !SAFE_MIME.test(mime) ||
    media.protocol !== 'https:' ||
    !config.mediaHost ||
    media.hostname.toLowerCase() !== config.mediaHost.toLowerCase() ||
    !validPath ||
    media.search ||
    media.hash
  ) {
    throw failure('upload', 'The relay returned an unexpected file descriptor.')
  }
  return { name: [...name].slice(0, 200).join(''), url: got.url, sha256: hash, size: bytes.length, type: mime }
}

/** The filename is presentation only; never let it inject Markdown. */
const markdown = (a: Attachment) =>
  // eslint-disable-next-line no-control-regex
  `${a.type.startsWith('image/') ? '!' : ''}[${a.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/[[\]()\\!*_`]/g, ' ')}](${a.url})`

export const compose = (text: string, attachments: Attachment[]) =>
  [text, ...attachments.map(markdown)].filter(part => part.trim()).join('\n\n')

export const imeta = (a: Attachment) => ['imeta', `url ${a.url}`, `m ${a.type}`, `x ${a.sha256}`, `size ${a.size}`]
