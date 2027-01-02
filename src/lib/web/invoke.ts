// Stands in for `invoke` from @tauri-apps/api/core in the browser build
// (`npm run build:web`), so the same screens run in the apps and on the web.
// Each command does what its Rust namesake in src-tauri/src/commands.rs does.
import { deviceToken, failure, get, invalid, json, post, refusal, request, send, session, setSession } from './http'
import * as publishing from './publishing'
import { chatConfig } from './relay'
import { uuid } from './routines'
import { extension, hex64, now, sha256Hex, sign } from './signer'
import { forgetEverything } from './storage'

type Args = Record<string, any>

const query = (values: Record<string, string>) => new URLSearchParams(values).toString()
const inApp = (what: string) => failure('unsupported', `${what} in a Hive app, not in the browser.`)
const deviceId = (id: unknown) => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw invalid('Invalid device id.')
  return id
}

// ---- sign-in and pairing ----

async function signingStatus() {
  const saved = await session(true)
  return { saved, pubkey: saved ? (await chatConfig()).ownerPubkey : null }
}

/** Sign in: the extension signs one event for this server, which answers with
 *  a session cookie this page cannot read. */
async function signIn() {
  extension()
  const status = await get<{ owner?: string }>('/api/setup/status').catch(() => null)
  const owner = hex64(status?.owner) ? status.owner : (await chatConfig()).ownerPubkey
  const event = await sign(owner, 27235, [['u', `${location.origin}/api/auth/session`], ['method', 'POST']], '')
  await json(await send('/api/auth/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-buzz-triage': '1' }, body: JSON.stringify({ event }),
  }))
  setSession(true)
  deviceToken.clear()
  return signingStatus()
}

async function signOut() {
  await json(await send('/api/auth/session', { method: 'DELETE', headers: { 'x-buzz-triage': '1' } }))
  setSession(false)
  forgetEverything()
  return { saved: false, pubkey: null }
}

async function deviceStatus() {
  const status = await get<{ paired?: boolean }>('/api/auth/device')
  if (status.paired === false && !(await session())) deviceToken.clear()
  return status
}

async function pairingPoll(a: Args) {
  const { token, ...poll } = await post<{ status?: string; token?: string }>('/api/auth/device', { action: 'poll', deviceCode: a.deviceCode })
  if (poll.status === 'approved' && token) deviceToken.set(token)
  return poll
}

const pairCode = (code: string) => {
  const normal = code.trim().toUpperCase().replaceAll('-', '')
  if (!/^[A-Z0-9]{8}$/.test(normal)) throw invalid('Enter the eight-character pairing code.')
  return normal
}

async function devicesApprove(a: Args) {
  if (a.desktopStop && a.scope !== 'triage') throw invalid('Stop needs settle access, not view only.')
  const receipt = await post<{ approved?: boolean }>('/api/auth/devices',
    { action: 'approve', userCode: pairCode(a.code), scope: a.scope, desktopView: a.desktopView, desktopStop: a.desktopStop })
  if (receipt.approved !== true) throw failure('refused', 'The device was not approved.')
  return receipt
}

async function devicesSetDesktop(a: Args) {
  const receipt = await post<{ updated?: boolean }>('/api/auth/devices',
    { action: 'set-desktop', id: deviceId(a.id), desktopView: a.desktopView, desktopStop: a.desktopStop })
  if (receipt.updated !== true) throw failure('refused', 'Desktop access was not saved.')
  return receipt
}

// ---- reads ----

async function agents() {
  const reply = await get<{ agents?: Args[] }>('/api/agents')
  const seen = new Set<string>()
  return (reply.agents ?? []).flatMap(a => {
    const pubkey = String(a.pubkey ?? '').toLowerCase()
    if (a.archived === true || !hex64(pubkey) || seen.has(pubkey)) return []
    seen.add(pubkey)
    return [{
      pubkey, title: a.displayName ?? a.name ?? pubkey.slice(0, 12), name: a.name ?? null,
      restartable: a.restartable === true, unit: a.unit ?? null,
    }]
  })
}

function thread(a: Args) {
  if (!hex64(a.root) || (a.focus && !hex64(a.focus))) throw invalid('Invalid thread id.')
  return get(`/api/triage/thread?${query(a.focus ? { root: a.root, focus: a.focus } : { root: a.root })}`)
}

function search(a: Args) {
  const q = a.query.trim()
  if ([...q].length < 2) return { items: [] }
  if (a.root && !hex64(a.root)) throw invalid('Invalid thread id.')
  return get(`/api/search?${query(a.root ? { q, root: a.root } : { q })}`)
}

async function routines() {
  try {
    return (await get<{ routines?: unknown[] }>('/api/routines')).routines ?? null
  } catch (error) {
    if ((error as { message?: string }).message === 'HTTP 404') return null
    throw error
  }
}

async function bytes(path: string): Promise<ArrayBuffer> {
  const reply = await request('GET', path)
  if (!reply.ok) throw await refusal(reply)
  return reply.arrayBuffer()
}

const media = (a: Args) => bytes(`/api/triage/media?${query({ root: a.root, url: a.url, ...(a.thumb ? { thumb: '1' } : {}) })}`)

/** Hands the original image to the browser's downloads. */
async function mediaSave(a: Args) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([await media({ ...a, thumb: false })]))
  link.download = (new URL(a.url).pathname.split('/').pop() ?? '').replace(/[^A-Za-z0-9._-]/g, '').replace(/^\.+/, '') || 'photo.jpg'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  return 'your downloads'
}

async function driveVideo(a: Args) {
  const found = await get<Args>(`/api/triage/drive?${query({ root: a.root, url: a.url })}`)
  if (typeof found.stream !== 'string' || !found.stream.startsWith('/api/triage/drive/stream/')) {
    throw failure('bad_response', 'The server sent an unreadable response.')
  }
  return { name: String(found.name ?? ''), mimeType: String(found.mimeType ?? ''), size: found.size ?? null, src: found.stream }
}

// ---- desktop ----

async function desktop(method: 'GET' | 'POST', path: string, body?: unknown) {
  const reply = await request(method, path, body)
  return { status: reply.status, body: await reply.json().catch(() => null) }
}

async function desktopFrame() {
  const reply = await request('GET', '/api/desktop/frame')
  const header = (name: string) => reply.headers.get(`x-desktop-${name}`)
  const number = (name: string) => {
    const value = header(name)
    return value && /^\d+$/.test(value) ? Number(value) : null
  }
  const picture = new Uint8Array(await reply.arrayBuffer())
  // A 200 is a picture only when the bytes are a JPEG.
  const jpeg = reply.status === 200 && picture.length <= 4 * 1024 * 1024 && picture[0] === 0xff && picture[1] === 0xd8
  return {
    status: reply.status, reason: header('reason'), epoch: header('epoch'), gen: number('gen'), state: header('state'),
    ageMs: number('frame-age-ms'), displayId: header('display'), capturedAt: header('captured-at'), jpegBase64: jpeg ? base64(picture) : null,
  }
}

function base64(data: Uint8Array): string {
  let binary = ''
  for (let at = 0; at < data.length; at += 0x8000) binary += String.fromCharCode(...data.subarray(at, at + 0x8000))
  return btoa(binary)
}

// ---- TVs ----

const displayPath = (id: unknown, action: string) => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) throw invalid('Unknown display.')
  return `/api/displays/${id}/${action}`
}

async function displaysAct({ id, action, body }: Args) {
  if (!['show', 'stop', 'off'].includes(action)) throw invalid('Unsupported display action.')
  await post(displayPath(id, action), body)
}

async function displaysManage({ id, action, body }: Args) {
  if (!['add', 'rename', 'remove'].includes(action)) throw invalid('Unsupported display action.')
  await post(action === 'add' ? '/api/displays' : displayPath(id, action), body)
}

// ---- triage ----

async function triageAction({ body }: Args) {
  const reply = await post<{ refused?: string[] }>('/api/triage', body)
  if (body.action === 'accept' && body.items?.some((i: Args) => reply.refused?.includes(i.rootId))) {
    throw failure('refused', 'The thread or suggestion changed. Review the current suggestion.')
  }
  return reply
}

// ---- agents hosted on the server ----

const parsed = (address: unknown): URL | null => {
  try {
    return new URL(String(address))
  } catch {
    return null
  }
}

async function hosted({ method, path, body }: Args) {
  if (!/^(agents|providers)(\/[A-Za-z0-9-]{1,64}(\/(start|stop|check))?)?$/.test(path)) throw invalid('Unsupported agent operation.')
  if (method === 'PUT') {
    const address = parsed(body?.baseUrl)
    if (body?.kind?.endsWith('-subscription')) {
      if (body.baseUrl || body.apiKey) throw invalid('A subscription connection takes no address or key. Sign in on your server instead.')
    } else if (!address || !/^https?:$/.test(address.protocol) || address.username || address.password || address.search || address.hash) {
      throw invalid('Use a provider API URL without credentials, a query or a fragment. Enter its key separately.')
    } else if (body.apiKey && address.protocol !== 'https:') {
      throw invalid('A provider connection with a key requires HTTPS.')
    }
  }
  return request(method, `/api/hosted/${path}`, body ?? undefined, 120_000).then(json)
}

const hostedAgent = async (id: string) => {
  const agent = await hosted({ method: 'GET', path: `agents/${id}` }) as { pubkey?: string }
  if (!hex64(agent.pubkey)) throw failure('bad_response', 'The server sent an unreadable response.')
  return agent.pubkey
}

/** The agent's authorization is a bare signature, which NIP-07 does not cover. */
async function hostedAuthorize({ id }: Args) {
  const signer = extension()
  if (!signer.signSchnorr) throw inApp('This signing extension cannot authorize agents. Choose Authorize and start')
  const pubkey = await hostedAgent(id)
  const { ownerPubkey } = await chatConfig()
  const signature = await signer.signSchnorr(sha256Hex(`nostr:agent-auth:${pubkey}:`))
  return post(`/api/hosted/agents/${id}/authorize`, { authTag: JSON.stringify(['auth', ownerPubkey, '', signature]) }, 120_000)
}

const commands: Record<string, (args: Args) => unknown> = {
  app_info: () => ({ version: __HIVE_VERSION__, commit: __HIVE_COMMIT__ }),
  config_get: () => location.origin,
  inbox_cache_key: () => null,

  signing_status: signingStatus,
  signing_save: signIn,
  signing_remove: signOut,
  device_status: deviceStatus,
  pairing_start: a => post('/api/auth/device', { action: 'start', label: a.label }),
  pairing_poll: pairingPoll,
  unpair_local: () => {
    if (!deviceToken.clear()) throw failure('storage', 'This browser could not remove the pairing. Revoke access from a signed-in Hive app.')
  },
  devices_preview: a => get(`/api/auth/devices?pair=${pairCode(a.code)}`),
  devices_list: () => get('/api/auth/devices'),
  devices_approve: devicesApprove,
  devices_set_desktop: devicesSetDesktop,
  devices_set_displays: async a => void await post('/api/auth/devices', { action: 'set-displays', id: deviceId(a.id), displays: a.allowed }),
  devices_revoke: a => post('/api/auth/devices', { action: 'revoke', id: deviceId(a.id) }),

  api_triage: () => get('/api/triage?view=compact'),
  api_thread: thread,
  api_search: search,
  api_changes: a => get(`/api/changes?${query({ cursor: a.cursor })}`),
  api_working: () => get('/api/working-agents', 3000),
  api_usage: () => get('/api/usage'),
  api_agent_tiles: () => get('/api/agent-tiles'),
  api_gx10: () => get('/api/gx10/system'),
  api_version: () => get('/api/version'),
  api_chat_config: chatConfig,
  api_members: a => publishing.members(a.channelId),
  api_agents: agents,
  api_people: publishing.people,
  api_canvas: a => {
    if (!uuid(a.channelId)) throw invalid('Invalid project id.')
    return get(`/api/channels/${a.channelId}/canvas`)
  },
  api_reactions: a => {
    if (!hex64(a.root)) throw invalid('Invalid thread id.')
    return publishing.reactions(a.root)
  },
  api_jobs: () => get('/api/jobs'),
  api_routines: routines,
  api_media: media,
  media_save: mediaSave,
  drive_video: driveVideo,
  drive_poster: a => bytes(`/api/triage/drive/poster?${query({ root: a.root, url: a.url })}`),

  triage_action: triageAction,
  agent_restart: a => {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(a.name)) throw invalid('Invalid agent name.')
    return post(`/api/agents/${a.name}/restart`, {}, 130_000)
  },
  job_enabled: a => {
    if (!/^[A-Za-z0-9._@-]{1,128}$/.test(a.id)) throw invalid('Invalid job identity.')
    return post(`/api/jobs/${a.id}/enabled`, { enabled: a.enabled })
  },

  desktop_status: () => desktop('GET', '/api/desktop'),
  desktop_frame: desktopFrame,
  desktop_stop: () => desktop('POST', '/api/desktop/stop', {}),
  desktop_resume: a => desktop('POST', '/api/desktop/resume', { epoch: a.epoch, gen: a.gen }),

  displays_list: () => desktop('GET', '/api/displays'),
  displays_act: displaysAct,
  displays_manage: displaysManage,

  draft_get: publishing.draftGet,
  draft_save: publishing.draftSave,
  draft_clear_pending: publishing.draftClearPending,
  pending_answers: publishing.pendingAnswers,
  attachment_check_identity: publishing.attachmentCheckIdentity,
  attachment_upload: publishing.attachmentUpload,
  attachment_remove: publishing.attachmentRemove,
  send_message: publishing.sendMessage,
  reaction_add: publishing.react,
  dm_open: publishing.dmOpen,
  member_change: publishing.memberChange,
  project_draft_get: publishing.projectDraftGet,
  project_draft_update: publishing.projectDraftUpdate,
  project_draft_discard: publishing.projectDraftDiscard,
  project_create: publishing.projectCreate,
  routine_save: a => publishing.routineSave(a.draft),
  routine_delete: a => publishing.routineDelete(a.id),
  routine_from_card: publishing.routineFromCard,

  setup_status: () => get('/api/setup/status'),
  hosted_request: hosted,
  hosted_authorize: hostedAuthorize,
  hosted_add_to_project: async a => publishing.addBot(a.channel, await hostedAgent(a.id)),
}

/** The commands this build answers; the rest belong to the installed apps. */
export const supported = Object.keys(commands)

export async function invoke<T>(command: string, args: Args = {}): Promise<T> {
  const run = commands[command]
  if (!run) throw inApp('Do this')
  return (await run(args)) as T
}
