import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import apiSource from '../api.ts?raw'
import { invoke, supported } from './invoke'
import { openUrl } from './opener'
import { deviceToken, setSession } from './http'
import { linkedThread } from './history'
import { compose } from './relay'
import { definition } from './routines'
import { sha256Hex as sha } from './signer'

const KEY = new Uint8Array(32).fill(7)
const OWNER = getPublicKey(KEY)
const AGENT = 'a1'.repeat(32)
const ROOT = '1'.repeat(64)
const CHANNEL = '11111111-1111-4111-8111-111111111111'
const PAGE = 'https://hive.example'
const RELAY = 'https://relay.example'

interface Seen { method: string; path: string; headers: Headers; body: any }
let seen: Seen[]
let relay: { events: any[]; lose: boolean; refuse: string | null; expired: boolean }
let config: Record<string, unknown>
let roster: Record<string, unknown>[]
let sessionOn: boolean

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

/** hive-api and the relay behind it. */
async function server(input: string, init: RequestInit = {}): Promise<Response> {
  const path = String(input)
  const headers = new Headers(init.headers)
  const method = init.method ?? 'GET'
  seen.push({ method, path, headers, body: init.body })
  if (method !== 'GET' && path.startsWith('/')) expect(headers.get('x-buzz-triage')).toBe('1')
  if (path === '/api/auth/session') {
    if (method === 'POST') {
      const { event } = JSON.parse(init.body as string)
      const ok = verifyEvent(event) && event.pubkey === OWNER && event.tags.some((t: string[]) => t[0] === 'u' && t[1] === `${PAGE}/api/auth/session`)
      sessionOn = ok
      return ok ? reply(200, { signedIn: true }) : reply(401, { error: 'bad sign-in' })
    }
    if (method === 'DELETE') sessionOn = false
    return reply(200, { signedIn: sessionOn })
  }
  if (path.startsWith('/api/displays')) return method === 'GET' ? reply(200, { displays: [], addUrl: `${PAGE}/tv` }) : reply(200, { ok: true })
  if (path.startsWith('/api/search')) return reply(200, { items: [] })
  if (path === '/api/setup/status') return reply(200, { owner: OWNER })
  if (path === '/api/chat/config') return reply(200, config)
  if (path.endsWith('/members')) return reply(200, { members: roster })
  if (path.startsWith('/api/relay/')) {
    if (relay.expired) return reply(401, { error: 'sign in' })
    const action = path.slice('/api/relay/'.length)
    return relayReply(action, `${RELAY}/${action}`, method, headers.get('x-relay-authorization')!, init.body as any)
  }
  if (path.startsWith(RELAY)) return relayReply(path.slice(RELAY.length + 1), path, method, headers.get('authorization')!, init.body as any)
  return reply(404, { error: 'not found' })
}

function relayReply(action: string, url: string, method: string, authorization: string, body: any): Response {
  const through = { 'x-hive-relay': '1' }
  const auth = JSON.parse(atob(authorization.replace('Nostr ', '').replaceAll('-', '+').replaceAll('_', '/')))
  expect(verifyEvent(auth)).toBe(true)
  const tag = (name: string) => auth.tags.find((t: string[]) => t[0] === name)?.[1]
  if (action === 'upload') {
    expect([auth.kind, tag('t'), tag('x'), tag('server')]).toEqual([24242, 'upload', sha(body), 'relay.example'])
    return reply(200, { url: `https://media.example/media/${sha(body)}.png`, sha256: sha(body), size: body.length, type: 'image/png' }, through)
  }
  expect([auth.kind, tag('u'), tag('method'), tag('payload')]).toEqual([27235, url, method, sha(body)])
  if (action === 'query') {
    const [filter] = JSON.parse(body)
    return reply(200, relay.events.filter(e => filter.ids.includes(e.id)), through)
  }
  const event = JSON.parse(body)
  expect(verifyEvent(event)).toBe(true)
  if (relay.refuse) return reply(200, { accepted: false, event_id: event.id, message: relay.refuse }, through)
  if (relay.events.some(e => e.id === event.id)) return reply(200, { accepted: false, event_id: event.id, message: event.kind === 9007 ? 'duplicate: channel already exists' : 'duplicate: have it' }, through)
  relay.events.push(event)
  if (relay.lose) {
    relay.lose = false
    throw new TypeError('connection lost')
  }
  return reply(200, { accepted: true, event_id: event.id, message: '' }, through)
}

class Memory {
  [key: string]: unknown
  getItem(key: string) { return (this[key] as string | undefined) ?? null }
  setItem(key: string, value: string) { this[key] = String(value) }
  removeItem(key: string) { delete this[key] }
}

const signer = (key: Uint8Array, change: (event: any) => any = e => e) =>
  ({ signEvent: async (draft: any) => ({ ...finalizeEvent(change(draft), key) }) })

beforeEach(() => {
  seen = []
  relay = { events: [], lose: false, refuse: null, expired: false }
  sessionOn = true
  setSession(null)
  config = { ownerPubkey: OWNER, nip98EventsUrl: `${RELAY}/events`, relayUrl: 'wss://relay.example', mediaHost: 'media.example' }
  roster = [{ pubkey: OWNER, role: 'owner', label: 'Owner' }, { pubkey: AGENT, role: 'bot', label: 'Bee' }, { pubkey: 'nope' }]
  vi.stubGlobal('fetch', server)
  vi.stubGlobal('localStorage', new Memory())
  vi.stubGlobal('location', new URL(`${PAGE}/hive/`))
  vi.stubGlobal('nostr', signer(KEY))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const reply1 = { channelId: CHANNEL, rootId: ROOT, content: 'Ship it', recipients: [AGENT], requestId: null }
const send = (over = {}) => invoke<{ status: string; eventId: string }>('send_message', { ...reply1, ...over })
const draft = (over = {}) => invoke<any>('draft_get', { channelId: CHANNEL, rootId: ROOT, ...over })
const kept = () => Object.keys(localStorage).filter(k => k.startsWith('hive.web.'))

describe('every app command has a web answer', () => {
  it('except setup and native-only ones', () => {
    const used = [...apiSource.matchAll(/call(?:<.*>)?\(\s*'([a-z0-9_]+)'/g)].map(m => m[1])
    expect(used.length).toBeGreaterThan(60)
    expect(used.filter(c => !supported.includes(c)).sort()).toEqual([
      'config_set_server', 'desktop_secure_control', 'server_review', 'server_trust_replacement',
      'setup_claim', 'setup_generate', 'setup_import', 'setup_pair_owner', 'setup_recovery',
    ])
    expect(supported.filter(c => !used.includes(c))).toEqual([])
  })
  it('and those say to use an app', async () => {
    await expect(invoke('setup_generate')).rejects.toMatchObject({ kind: 'unsupported' })
  })
})

describe('pairing with blocked browser storage', () => {
  it('reports a failed token save instead of claiming approval succeeded', async () => {
    setSession(false)
    vi.stubGlobal('fetch', async () => reply(200, { status: 'approved', token: 'test-device-token' }))
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => { throw new DOMException('Full', 'QuotaExceededError') },
    })
    await expect(invoke('pairing_poll', { deviceCode: 'example' })).rejects.toMatchObject({ kind: 'storage' })
  })

  it('reports an explicit disconnect that could not clear the token', async () => {
    vi.stubGlobal('localStorage', {
      removeItem: () => { throw new DOMException('Denied', 'SecurityError') },
    })
    await expect(invoke('unpair_local')).rejects.toMatchObject({ kind: 'storage' })
  })
})

describe('browser credentials and triage writes', () => {
  const settle = { action: 'settle', items: [{ rootId: ROOT, upTo: '2'.repeat(64) }] }
  const write = (body: unknown = settle) => invoke('triage_action', { body })

  it('blocks desktop stop on a view-only pairing before sending an approval', async () => {
    await expect(invoke('devices_approve', { code: 'ABCD-EFGH', scope: 'view', desktopStop: true }))
      .rejects.toMatchObject({ kind: 'invalid' })
    expect(seen).toEqual([])
  })

  it('requires a positive receipt for the requested pairing grants', async () => {
    setSession(true)
    const fetch = vi.fn(server).mockResolvedValueOnce(reply(200, { approved: false }))
    vi.stubGlobal('fetch', fetch)
    const grants = { scope: 'triage', desktopView: true, desktopStop: false }
    await expect(invoke('devices_approve', { code: ' abcd-efgh ', ...grants }))
      .rejects.toMatchObject({ kind: 'refused' })
    const [path, init] = fetch.mock.calls[0]
    expect(path).toBe('/api/auth/devices')
    expect(JSON.parse(init?.body as string)).toEqual({ action: 'approve', userCode: 'ABCDEFGH', ...grants })
  })

  it('keeps an approved token out of the UI and uses it on the next write', async () => {
    setSession(false)
    const fetch = vi.fn(server)
      .mockResolvedValueOnce(reply(200, { status: 'approved', token: 'paired' }))
      .mockResolvedValueOnce(reply(200, { revision: 1 }))
    vi.stubGlobal('fetch', fetch)

    expect(await invoke('pairing_poll', { deviceCode: 'example' })).toEqual({ status: 'approved' })
    expect(await write()).toEqual({ revision: 1 })
    const [path, init] = fetch.mock.calls[1]
    expect(path).toBe('/api/triage')
    expect(init).toMatchObject({
      method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { Authorization: 'Device paired', 'x-buzz-triage': '1' },
    })
    expect(JSON.parse(init?.body as string)).toEqual(settle)
  })

  it('does not replace an existing pairing with a pending poll response', async () => {
    setSession(false)
    deviceToken.set('original')
    vi.stubGlobal('fetch', async () => reply(200, { status: 'pending', token: 'unexpected' }))
    expect(await invoke('pairing_poll', { deviceCode: 'example' })).toEqual({ status: 'pending' })
    expect(deviceToken.get()).toBe('original')
  })

  it('drops a revoked pairing before the next request', async () => {
    setSession(false)
    deviceToken.set('revoked')
    const fetch = vi.fn(server).mockResolvedValueOnce(reply(200, { paired: false }))
    vi.stubGlobal('fetch', fetch)
    await invoke('device_status')
    await invoke('api_search', { query: 'thread' })
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('Authorization')).toBe('Device revoked')
    expect(seen.at(-1)?.headers.has('Authorization')).toBe(false)
  })

  it('does not retry an expired owner write as a device and checks the session on the next request', async () => {
    setSession(true)
    deviceToken.set('paired')
    const fetch = vi.fn(server).mockResolvedValueOnce(reply(401, { error: 'expired' }))
    vi.stubGlobal('fetch', fetch)
    await expect(write()).rejects.toMatchObject({ kind: 'auth_rejected', message: 'expired' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(new Headers(fetch.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)

    sessionOn = false
    await invoke('api_search', { query: 'thread' })
    expect(seen.map(r => r.path.split('?')[0])).toEqual(['/api/auth/session', '/api/search'])
    expect(seen[1].headers.get('Authorization')).toBe('Device paired')
  })

  it('reports a stale suggestion even when the server accepted the rest of the batch', async () => {
    setSession(true)
    const other = '3'.repeat(64)
    vi.stubGlobal('fetch', async () => reply(200, { refused: [other] }))
    await expect(write({ action: 'accept', items: [{ rootId: ROOT }, { rootId: other }] }))
      .rejects.toMatchObject({ kind: 'refused' })
  })

  it('only drops the saved pairing after owner sign-in succeeds', async () => {
    sessionOn = false
    deviceToken.set('paired')
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path === '/api/auth/session' && init?.method === 'POST'
        ? Promise.resolve(reply(401, { error: 'expired' })) : server(path, init))
    await expect(invoke('signing_save', { nsec: '' })).rejects.toMatchObject({ kind: 'auth_rejected' })
    expect(deviceToken.get()).toBe('paired')

    vi.stubGlobal('fetch', server)
    expect(await invoke('signing_save', { nsec: '' })).toEqual({ saved: true, pubkey: OWNER })
    expect(deviceToken.get()).toBeNull()
  })
})

describe('messages', () => {
  it('signs a reply for the relay and clears the draft', async () => {
    await invoke('draft_save', { channelId: CHANNEL, rootId: ROOT, text: 'Ship', recipients: [AGENT] })
    const sent = await send()
    expect(sent).toEqual({ status: 'sent', eventId: relay.events[0].id })
    expect(relay.events[0]).toMatchObject({ kind: 9, content: 'Ship it', tags: [['h', CHANNEL], ['p', AGENT], ['e', ROOT, '', 'reply']] })
    expect(kept()).toEqual([])
    expect(seen.at(-1)!.headers.has('authorization')).toBe(false)
  })

  it('posts straight to a relay on the same address', async () => {
    vi.stubGlobal('location', new URL(`${RELAY}/hive/`))
    await send()
    expect(seen.at(-1)!.path).toBe(`${RELAY}/events`)
    expect(relay.events).toHaveLength(1)
  })

  it('marks an approval as a reply to its request', async () => {
    const request = '2'.repeat(64)
    await send({ requestId: request })
    expect(relay.events[0].tags.slice(2)).toEqual([['e', ROOT, '', 'root'], ['e', request, '', 'reply']])
    await send({ requestId: ROOT, content: 'Yes' })
    expect(relay.events[1].tags.slice(2)).toEqual([['e', ROOT, '', 'reply']])
  })

  it('resends the same event after a lost receipt', async () => {
    relay.lose = true
    await expect(send()).rejects.toMatchObject({ kind: 'network' })
    expect((await draft()).pending.id).toBe(relay.events[0].id)
    await invoke('draft_save', { channelId: CHANNEL, rootId: ROOT, text: 'changed', recipients: [] })
    expect((await draft()).text).toBe('Ship it')
    expect(await send()).toEqual({ status: 'sent', eventId: relay.events[0].id })
    expect(relay.events).toHaveLength(1)
  })

  it('looks an old event up instead of sending it twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    relay.lose = true
    await expect(send()).rejects.toMatchObject({ kind: 'network' })
    vi.setSystemTime(Date.now() + 601_000)
    expect(await send()).toEqual({ status: 'already_delivered', eventId: relay.events[0].id })
    expect(relay.events).toHaveLength(1)
  })

  it('signs an old event again when the relay never got it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    relay.refuse = 'try later'
    await expect(send()).rejects.toMatchObject({ message: 'try later' })
    const first = (await draft()).pending.id
    relay.refuse = null
    vi.setSystemTime(Date.now() + 601_000)
    const sent = await send()
    expect(sent.status).toBe('sent')
    expect(sent.eventId).not.toBe(first)
  })

  it('sends nothing when the browser cannot keep the signed event', async () => {
    vi.stubGlobal('localStorage', Object.assign(new Memory(), { setItem() { throw new Error('full') } }))
    await expect(send()).rejects.toMatchObject({ kind: 'storage' })
    expect(relay.events).toEqual([])
  })

  it('refuses recipients outside the project, empty and overlong messages', async () => {
    await expect(send({ recipients: ['b2'.repeat(32)] })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(send({ content: '  ' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(send({ content: 'x'.repeat(32_001) })).rejects.toMatchObject({ kind: 'invalid' })
    expect(relay.events).toEqual([])
  })

  it('keeps the draft and asks to sign in when the session ended', async () => {
    relay.expired = true
    await expect(send()).rejects.toMatchObject({ kind: 'auth_rejected' })
    expect((await draft()).pending).toBeTruthy()
  })

  it('lists an answer whose receipt was lost until it is sent', async () => {
    const requestId = '7'.repeat(64)
    const answers = () => invoke('pending_answers', { channelId: CHANNEL, rootId: ROOT })
    expect(await answers()).toEqual({})
    relay.lose = true
    await expect(send({ content: 'Yes', requestId })).rejects.toMatchObject({ kind: 'network' })
    expect(await answers()).toEqual({ [requestId]: 'Yes' })
    await send({ content: 'Yes', requestId })
    expect(await answers()).toEqual({})
    expect(relay.events).toHaveLength(1)
  })
})

describe('signing extension', () => {
  it('must be the owner, and must sign what was asked', async () => {
    vi.stubGlobal('nostr', signer(new Uint8Array(32).fill(9)))
    await expect(send()).rejects.toMatchObject({ kind: 'wrong_identity' })
    vi.stubGlobal('nostr', signer(KEY, e => ({ ...e, content: 'something else' })))
    await expect(send()).rejects.toMatchObject({ kind: 'invalid_event' })
    vi.stubGlobal('nostr', undefined)
    await expect(send()).rejects.toMatchObject({ kind: 'missing_key' })
    expect(relay.events).toEqual([])
  })

  it('signs in and out, leaving nothing behind', async () => {
    sessionOn = false
    expect(await invoke('signing_status')).toEqual({ saved: false, pubkey: null })
    expect(await invoke('signing_save', { nsec: '' })).toEqual({ saved: true, pubkey: OWNER })
    await invoke('draft_save', { channelId: CHANNEL, rootId: null, text: 'half-written', recipients: [] })
    expect(kept()).toHaveLength(1)
    expect(await invoke('signing_remove')).toEqual({ saved: false, pubkey: null })
    expect(kept()).toEqual([])
  })
})

describe('attachments', () => {
  it('uploads with a signature for the file, then names it in the message', async () => {
    const got = await invoke<any>('attachment_upload', { channelId: CHANNEL, rootId: ROOT, name: 'a](x).png', bytes: [1, 2, 3] })
    const hash = sha(Uint8Array.of(1, 2, 3))
    expect(got.attachments).toEqual([{ name: 'a](x).png', url: `https://media.example/media/${hash}.png`, sha256: hash, size: 3, type: 'image/png' }])
    await send()
    expect(relay.events[0].content).toBe(`Ship it\n\n![a  x .png](https://media.example/media/${hash}.png)`)
    expect(relay.events[0].tags.at(-1)).toEqual(['imeta', `url https://media.example/media/${hash}.png`, 'm image/png', `x ${hash}`, 'size 3'])
  })
  it('refuses a file on another host', async () => {
    config.mediaHost = 'other.example'
    await expect(invoke('attachment_upload', { channelId: CHANNEL, rootId: ROOT, name: 'a', bytes: [1] })).rejects.toMatchObject({ kind: 'upload' })
    expect((await draft()).attachments).toEqual([])
  })
  it('leaves empty text out', () => expect(compose(' ', [])).toBe(''))
})

describe('projects', () => {
  it('creates the channel, adds agents as bots and resumes after a failure', async () => {
    roster = []
    const { channelId } = await invoke<any>('project_draft_get')
    await invoke('project_draft_update', { name: ' Plan ', about: '', visibility: 'private', selected: [AGENT, 'bad'] })
    relay.lose = true
    await expect(invoke('project_create')).rejects.toMatchObject({ kind: 'network' })
    expect(await invoke('project_create')).toMatchObject({ channelId, completed: true })
    expect(relay.events.map(e => [e.kind, e.tags])).toEqual([
      [9007, [['h', channelId], ['name', 'Plan'], ['channel_type', 'stream'], ['visibility', 'private']]],
      [9000, [['h', channelId], ['p', AGENT], ['role', 'bot']]],
    ])
    expect(kept()).toEqual([])
  })
})

describe('routines', () => {
  const routine = {
    id: '22222222-2222-4222-8222-222222222222', channelId: CHANNEL, revision: null, name: 'Morning "brief"', text: '@Bee do it',
    description: `hive-routine v1 repeat=daily tz=UTC at=07:00 agent=${AGENT}`, cron: '0 7 * * *', interval: null, enabled: true,
  }
  it('writes the recipe the apps write', () => {
    expect(definition(routine)).toEqual({
      tags: [['d', routine.id], ['h', CHANNEL]],
      yaml: `name: "Morning \\"brief\\""\ndescription: "${routine.description}"\nenabled: true\ntrigger:\n  on: schedule\n  cron: "0 7 * * *"\n`
        + `steps:\n  - id: ask_${AGENT.slice(0, 60)}\n    action: send_message\n    text: "@Bee do it"\n`,
    })
  })
  it('matches the text checked in src-tauri/src/routines.rs', () => {
    expect(definition({ ...routine, name: 'Prices: daily', text: '@Sol Check "prices"\nthen report', cron: '0 20 * * SUN', enabled: false,
      description: 'hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON' }).yaml).toBe(
      'name: "Prices: daily"\ndescription: "hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON"\n'
      + 'enabled: false\ntrigger:\n  on: schedule\n  cron: "0 20 * * SUN"\nsteps:\n  - id: ask\n    action: send_message\n'
      + '    text: "@Sol Check \\"prices\\"\\nthen report"\n')
  })
  it.each([
    [{ cron: '60 7 * * *' }], [{ cron: '0 7 * * MON,MON' }], [{ cron: '0 7 1 * *' }], [{ cron: '07 7 * * *' }], [{ cron: null }],
    [{ cron: null, interval: '25h' }], [{ interval: '1h' }], [{ text: 'no agent' }], [{ name: 'a\nb' }], [{ id: 'x' }],
    [{ description: 'other' }], [{ revision: 'x' }],
  ])('refuses %j', change => expect(() => definition({ ...routine, ...change })).toThrow())
})

it('reads a thread link', () => {
  expect(linkedThread(`#thread=${ROOT}`)).toBe(ROOT)
  expect(linkedThread('#thread=../x')).toBeNull()
})

describe('TVs', () => {
  it('sends one item to one display and nothing else', async () => {
    expect(await invoke('displays_list')).toEqual({ status: 200, body: { displays: [], addUrl: `${PAGE}/tv` } })
    await invoke('displays_act', { id: 'bridge-lounge', action: 'show', body: { url: 'https://plan.example/', root: ROOT } })
    expect([seen.at(-1)!.path, JSON.parse(seen.at(-1)!.body)]).toEqual(['/api/displays/bridge-lounge/show', { url: 'https://plan.example/', root: ROOT }])
    await invoke('displays_manage', { id: null, action: 'add', body: { code: 'ABCDEFGH', name: 'Hall' } })
    expect(seen.at(-1)!.path).toBe('/api/displays')
    await expect(invoke('displays_act', { id: '../auth', action: 'show', body: {} })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(invoke('displays_act', { id: 'x', action: 'remove', body: {} })).rejects.toMatchObject({ kind: 'invalid' })
  })
})

describe('openUrl', () => {
  it('opens http and https links only and ignores unsafe schemes', async () => {
    const clicked: string[] = []
    vi.stubGlobal('document', {
      createElement() {
        const el = { href: '', target: '', rel: '', click() { clicked.push(this.href) } }
        return el
      },
    })
    await openUrl('https://example.test/path?a=1')
    await openUrl('http://example.test/')
    await openUrl('javascript:alert(1)')
    await openUrl('data:text/html,<script>alert(1)</script>')
    await openUrl('file:///etc/passwd')
    await openUrl('not a url')
    expect(clicked).toEqual(['https://example.test/path?a=1', 'http://example.test/'])
  })
})

it('validates thread root in web search', async () => {
  await expect(invoke('api_search', { query: 'hello', root: '../bad' })).rejects.toMatchObject({ kind: 'invalid' })
  await invoke('api_search', { query: 'hello', root: ROOT })
  expect(seen.at(-1)!.path).toBe(`/api/search?q=hello&root=${ROOT}`)
})
