import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followHistory } from './history'
import { setSession } from './http'
import { invoke } from './invoke'
import { sha256Hex as sha } from './signer'

const KEY = new Uint8Array(32).fill(5)
const OWNER = getPublicKey(KEY)
const AGENT = 'a1'.repeat(32)
const PERSON = 'b2'.repeat(32)
const ADMIN = 'c3'.repeat(32)
const ROOT = '1'.repeat(64)
const EVENT = '2'.repeat(64)
const CHANNEL = '11111111-1111-4111-8111-111111111111'
const ROUTINE_ID = '22222222-2222-4222-8222-222222222222'
const DM_CHANNEL = '33333333-3333-4333-8333-333333333333'
const PAGE = 'https://hive.example'
const RELAY = 'https://relay.example'

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value))
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
}

const jsonReply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

let relayEvents: { id: string; kind: number; tags: string[][]; content: string; created_at: number }[]
let roster: { pubkey: string; role: string; label: string | null }[]
let directory: { pubkey: string; isAgent?: boolean }[]
let dmLookup: { channelId: string | null; hidden?: boolean }
let routineState: string | 404
let threadEvents: { id: string; pubkey?: string }[]
let seenPaths: string[]
let customRoute: ((method: string, path: string, body: unknown) => Response | null) | null

async function mockServer(input: string, init: RequestInit = {}): Promise<Response> {
  const path = String(input)
  const method = init.method ?? 'GET'
  seenPaths.push(`${method} ${path}`)
  if (customRoute) {
    const custom = customRoute(method, path, init.body)
    if (custom) return custom
  }
  if (path === '/api/chat/config') {
    return jsonReply(200, {
      ownerPubkey: OWNER,
      nip98EventsUrl: `${RELAY}/events`,
      relayUrl: 'wss://relay.example',
      mediaHost: 'media.example',
    })
  }
  if (path === '/api/people') return jsonReply(200, { members: directory })
  if (path.endsWith('/members')) return jsonReply(200, { members: roster })
  if (path.startsWith('/api/dms?')) return jsonReply(200, dmLookup)
  if (path.startsWith('/api/reactions?')) return jsonReply(200, { counts: { [EVENT]: { '👍': 1 } } })
  if (path.startsWith('/api/triage/thread?')) return jsonReply(200, { events: threadEvents })
  if (path.startsWith('/api/routines/')) {
    if (routineState === 404) return new Response('', { status: 404 })
    return jsonReply(200, { state: routineState })
  }
  if (path.startsWith('/api/relay/')) {
    const action = path.slice('/api/relay/'.length)
    const through = { 'x-hive-relay': '1' }
    if (action === 'upload') {
      const body = init.body as Uint8Array
      const hash = sha(body)
      return jsonReply(
        200,
        { url: `https://media.example/media/${hash}.png`, sha256: hash, size: body.length, type: 'image/png' },
        through,
      )
    }
    if (action === 'query') return jsonReply(200, [], through)
    const event = JSON.parse(init.body as string)
    expect(verifyEvent(event)).toBe(true)
    relayEvents.push(event)
    // Apply membership mutations so polling confirms them.
    if (event.kind === 9000) {
      const p = event.tags.find((t: string[]) => t[0] === 'p')?.[1]
      const role = event.tags.find((t: string[]) => t[0] === 'role')?.[1] ?? 'member'
      if (p && !roster.some((m) => m.pubkey === p)) roster.push({ pubkey: p, role, label: 'Added' })
    }
    if (event.kind === 9001) {
      const p = event.tags.find((t: string[]) => t[0] === 'p')?.[1]
      roster = roster.filter((m) => m.pubkey !== p)
    }
    if (event.kind === 41010) {
      dmLookup = { channelId: DM_CHANNEL, hidden: false }
    }
    return jsonReply(200, { accepted: true, event_id: event.id, message: '' }, through)
  }
  return jsonReply(404, { error: 'not found' })
}

beforeEach(() => {
  relayEvents = []
  seenPaths = []
  customRoute = null
  roster = [
    { pubkey: OWNER, role: 'owner', label: 'Owner' },
    { pubkey: AGENT, role: 'bot', label: 'Bot' },
    { pubkey: ADMIN, role: 'admin', label: 'Admin' },
  ]
  directory = [
    { pubkey: AGENT, isAgent: true },
    { pubkey: PERSON, isAgent: false },
  ]
  dmLookup = { channelId: null }
  routineState = 'none'
  threadEvents = [{ id: EVENT, pubkey: AGENT }]
  setSession(true)
  vi.stubGlobal('fetch', mockServer)
  vi.stubGlobal('localStorage', new MemoryStorage())
  vi.stubGlobal('location', new URL(`${PAGE}/hive/`))
  vi.stubGlobal('nostr', {
    signEvent: async (draft: any) => ({ ...finalizeEvent(draft, KEY) }),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('web publishing: reactions, DMs, members, bots, attachments, projects, and routines', () => {
  it('validates and publishes kind-7 reactions with e and p tags', async () => {
    await expect(
      invoke('reaction_add', { root: 'bad', eventId: EVENT, author: AGENT, emoji: '👍' }),
    ).rejects.toMatchObject({ kind: 'invalid' })
    await expect(
      invoke('reaction_add', { root: ROOT, eventId: EVENT, author: AGENT, emoji: '🔥' }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    threadEvents = []
    await expect(
      invoke('reaction_add', { root: ROOT, eventId: EVENT, author: AGENT, emoji: '👍' }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    threadEvents = [{ id: EVENT, pubkey: AGENT }]
    const snap = await invoke<{ counts: Record<string, Record<string, number>> }>('reaction_add', {
      root: ROOT,
      eventId: EVENT,
      author: AGENT,
      emoji: '👍',
    })
    expect(snap.counts[EVENT]['👍']).toBe(1)
    expect(relayEvents[0]).toMatchObject({
      kind: 7,
      content: '👍',
      tags: [['e', EVENT], ['p', AGENT]],
    })
  })

  it('opens existing DMs, validates participants, and publishes kind-41010 for new/hidden DMs', async () => {
    await expect(invoke('dm_open', { participants: [] })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(invoke('dm_open', { participants: [OWNER] })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(invoke('dm_open', { participants: [AGENT, AGENT] })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(invoke('dm_open', { participants: ['f'.repeat(64)] })).rejects.toMatchObject({ kind: 'invalid' })

    // Existing visible DM returns immediately without publishing.
    dmLookup = { channelId: DM_CHANNEL, hidden: false }
    expect(await invoke('dm_open', { participants: [AGENT] })).toBe(DM_CHANNEL)
    expect(relayEvents).toHaveLength(0)

    // Hidden DM triggers kind-41010 publish with sorted p tags and returns opened id.
    dmLookup = { channelId: DM_CHANNEL, hidden: true }
    expect(await invoke('dm_open', { participants: [PERSON, AGENT] })).toBe(DM_CHANNEL)
    expect(relayEvents[0]).toMatchObject({
      kind: 41010,
      tags: [['p', AGENT], ['p', PERSON]],
    })
  })

  it('manages channel members (add/remove/no-op/guards) and addBot role checks', async () => {
    await expect(
      invoke('member_change', { channelId: 'not-uuid', pubkey: PERSON, add: true }),
    ).rejects.toMatchObject({ kind: 'invalid' })
    await expect(
      invoke('member_change', { channelId: CHANNEL, pubkey: 'bad', add: true }),
    ).rejects.toMatchObject({ kind: 'invalid' })
    await expect(
      invoke('member_change', { channelId: CHANNEL, pubkey: OWNER, add: false }),
    ).rejects.toMatchObject({ kind: 'invalid' })
    await expect(
      invoke('member_change', { channelId: CHANNEL, pubkey: ADMIN, add: false }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    // Adding an already-present member is a no-op.
    const same = await invoke<unknown[]>('member_change', { channelId: CHANNEL, pubkey: AGENT, add: true })
    expect(same).toHaveLength(3)
    expect(relayEvents).toHaveLength(0)

    // Adding a human member publishes kind 9000 with role=member.
    const added = await invoke<{ pubkey: string }[]>('member_change', {
      channelId: CHANNEL,
      pubkey: PERSON,
      add: true,
    })
    expect(added.some((m) => m.pubkey === PERSON)).toBe(true)
    expect(relayEvents.at(-1)).toMatchObject({
      kind: 9000,
      tags: [['h', CHANNEL], ['p', PERSON], ['role', 'member']],
    })

    // Removing the member publishes kind 9001.
    const removed = await invoke<{ pubkey: string }[]>('member_change', {
      channelId: CHANNEL,
      pubkey: PERSON,
      add: false,
    })
    expect(removed.some((m) => m.pubkey === PERSON)).toBe(false)
    expect(relayEvents.at(-1)).toMatchObject({
      kind: 9001,
      tags: [['h', CHANNEL], ['p', PERSON]],
    })

    // hosted_add_to_project validates agent lookup and adds as bot.
    const hostedPk = 'd4'.repeat(32)
    customRoute = (_method, path) => {
      if (path === '/api/hosted/agents/a1') {
        return jsonReply(200, { id: 'a1', pubkey: hostedPk })
      }
      return null
    }
    expect(await invoke('hosted_add_to_project', { id: 'a1', channel: CHANNEL })).toEqual({ added: true })
    expect(relayEvents.at(-1)).toMatchObject({
      kind: 9000,
      tags: [['h', CHANNEL], ['p', hostedPk], ['role', 'bot']],
    })
  })

  it('handles attachment removal, draft clear pending, and project draft validation', async () => {
    await invoke('attachment_check_identity')
    await invoke('attachment_upload', { channelId: CHANNEL, rootId: ROOT, name: 'a.png', bytes: [1, 2] })
    const afterRemove = await invoke<{ attachments: unknown[] }>('attachment_remove', {
      channelId: CHANNEL,
      rootId: ROOT,
      index: 0,
    })
    expect(afterRemove.attachments).toEqual([])
    await expect(
      invoke('attachment_remove', { channelId: CHANNEL, rootId: ROOT, index: 0 }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    const cleared = await invoke<{ pending: unknown }>('draft_clear_pending', {
      channelId: CHANNEL,
      rootId: ROOT,
    })
    expect(cleared.pending).toBeNull()

    await expect(
      invoke('project_draft_update', { name: 'Bad', about: '', visibility: 'secret', selected: [] }),
    ).rejects.toMatchObject({ kind: 'invalid' })
    await invoke('project_draft_update', { name: '   ', about: '', visibility: 'open', selected: [] })
    await expect(invoke('project_create')).rejects.toMatchObject({ kind: 'invalid' })
    await invoke('project_draft_discard')
  })

  it('saves, deletes, and creates routines from chat cards with state guards', async () => {
    const draft = {
      id: ROUTINE_ID,
      channelId: CHANNEL,
      revision: null,
      name: 'Morning check',
      text: '@Bot check status',
      description: `hive-routine v1 repeat=daily tz=UTC at=07:00 agent=${AGENT}`,
      cron: '0 7 * * *',
      interval: null,
      enabled: true,
    }

    await invoke('routine_save', { draft })
    expect(relayEvents.at(-1)?.kind).toBe(30620)

    await invoke('routine_delete', { id: ROUTINE_ID })
    expect(relayEvents.at(-1)?.kind).toBe(5)

    // routine_from_card validates server origin, draft eligibility, and receipt suffix.
    await expect(
      invoke('routine_from_card', {
        expectedServer: 'https://other.example',
        draft,
        channelId: CHANNEL,
        rootId: ROOT,
        content: `Approved — routine ${ROUTINE_ID}`,
        recipients: [AGENT],
        requestId: EVENT,
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    await expect(
      invoke('routine_from_card', {
        expectedServer: PAGE,
        draft,
        channelId: CHANNEL,
        rootId: ROOT,
        content: 'Missing receipt suffix',
        recipients: [AGENT],
        requestId: EVENT,
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    // Deleted / taken / 404 server states fail cleanly.
    routineState = 'deleted'
    await expect(
      invoke('routine_from_card', {
        expectedServer: PAGE,
        draft,
        channelId: CHANNEL,
        rootId: ROOT,
        content: `Approved — routine ${ROUTINE_ID}`,
        recipients: [AGENT],
        requestId: EVENT,
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    routineState = 'taken'
    await expect(
      invoke('routine_from_card', {
        expectedServer: PAGE,
        draft,
        channelId: CHANNEL,
        rootId: ROOT,
        content: `Approved — routine ${ROUTINE_ID}`,
        recipients: [AGENT],
        requestId: EVENT,
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    routineState = 404
    await expect(
      invoke('routine_from_card', {
        expectedServer: PAGE,
        draft,
        channelId: CHANNEL,
        rootId: ROOT,
        content: `Approved — routine ${ROUTINE_ID}`,
        recipients: [AGENT],
        requestId: EVENT,
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    // Happy path (state='none') creates backdated kind 30620 and sends receipt reply.
    relayEvents = []
    routineState = 'none'
    const outcome = await invoke<{ status: string }>('routine_from_card', {
      expectedServer: PAGE,
      draft,
      channelId: CHANNEL,
      rootId: ROOT,
      content: `Approved — routine ${ROUTINE_ID}`,
      recipients: [AGENT],
      requestId: EVENT,
    })
    expect(outcome.status).toBe('sent')
    expect(relayEvents.map((e) => e.kind)).toEqual([30620, 9])

    // Already-live routine skips creating kind 30620 and only sends the reply.
    relayEvents = []
    routineState = 'live'
    await invoke('routine_from_card', {
      expectedServer: PAGE,
      draft,
      channelId: CHANNEL,
      rootId: ROOT,
      content: `Approved — routine ${ROUTINE_ID}`,
      recipients: [AGENT],
      requestId: ROOT,
    })
    expect(relayEvents.map((e) => e.kind)).toEqual([9])
  })
})

describe('web invoke command validation and routing', () => {
  it('filters agents, validates thread/canvas/restart/job ids, and handles 404 routines', async () => {
    customRoute = (method, path) => {
      if (path === '/api/agents') {
        return jsonReply(200, {
          agents: [
            { pubkey: AGENT.toUpperCase(), displayName: 'Bot One', name: 'bot', restartable: true, unit: 'u1' },
            { pubkey: AGENT, displayName: 'Duplicate' },
            { pubkey: PERSON, archived: true, displayName: 'Archived' },
            { pubkey: 'short', displayName: 'Invalid' },
          ],
        })
      }
      if (path === '/api/routines') return new Response('', { status: 404 })
      if (path === `/api/channels/${CHANNEL}/canvas`) return jsonReply(200, { content: 'Notes' })
      if (path === '/api/agents/alpha-1/restart' && method === 'POST') return jsonReply(200, { ok: true })
      if (path === '/api/jobs/daily.check/enabled' && method === 'POST') return jsonReply(200, { ok: true })
      if (path.startsWith('/api/triage/drive?')) {
        return jsonReply(200, { name: 'clip.mp4', mimeType: 'video/mp4', size: 100, stream: '/api/triage/drive/stream/abc' })
      }
      if (path === '/api/desktop/frame') {
        return new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0), {
          status: 200,
          headers: {
            'x-desktop-epoch': 'ep1',
            'x-desktop-gen': '7',
            'x-desktop-state': 'running',
            'x-desktop-frame-age-ms': '42',
            'x-desktop-display': 'd1',
          },
        })
      }
      if (path === '/api/auth/devices' && method === 'POST') return jsonReply(200, { updated: true })
      return null
    }

    const agents = await invoke<{ pubkey: string; title: string; restartable: boolean }[]>('api_agents')
    expect(agents).toEqual([
      { pubkey: AGENT, title: 'Bot One', name: 'bot', restartable: true, unit: 'u1' },
    ])

    // Short search query skips network call completely.
    seenPaths = []
    expect(await invoke('api_search', { query: ' a ' })).toEqual({ items: [] })
    expect(seenPaths).toEqual([])

    expect(await invoke('api_routines')).toBeNull()
    expect(await invoke('api_canvas', { channelId: CHANNEL })).toEqual({ content: 'Notes' })
    await expect(invoke('api_canvas', { channelId: 'bad' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(invoke('api_thread', { root: 'bad' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(invoke('api_reactions', { root: 'bad' })).rejects.toMatchObject({ kind: 'invalid' })

    await invoke('agent_restart', { name: 'alpha-1' })
    await expect(invoke('agent_restart', { name: 'Bad Name!' })).rejects.toMatchObject({ kind: 'invalid' })

    await invoke('job_enabled', { id: 'daily.check', enabled: true })
    await expect(invoke('job_enabled', { id: '../bad', enabled: true })).rejects.toMatchObject({ kind: 'invalid' })

    const video = await invoke<{ src: string }>('drive_video', { root: ROOT, url: 'https://drive.example/f' })
    expect(video.src).toBe('/api/triage/drive/stream/abc')

    const frame = await invoke<{ gen: number; ageMs: number; jpegBase64: string | null }>('desktop_frame')
    expect(frame.gen).toBe(7)
    expect(frame.ageMs).toBe(42)
    expect(frame.jpegBase64).toBe(btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0)))

    expect(
      await invoke('devices_set_desktop', { id: 'dev-1', desktopView: true, desktopStop: false }),
    ).toEqual({ updated: true })
    await expect(
      invoke('devices_set_desktop', { id: '../bad', desktopView: true, desktopStop: false }),
    ).rejects.toMatchObject({ kind: 'invalid' })
  })

  it('rejects bad drive stream URLs and non-JPEG desktop frames', async () => {
    customRoute = (_method, path) => {
      if (path.startsWith('/api/triage/drive?')) {
        return jsonReply(200, { name: 'clip.mp4', stream: 'https://evil.example/video.mp4' })
      }
      if (path === '/api/desktop/frame') {
        return new Response(Uint8Array.of(0x00, 0x01, 0x02), { status: 200 })
      }
      return null
    }

    await expect(
      invoke('drive_video', { root: ROOT, url: 'https://drive.example/f' }),
    ).rejects.toMatchObject({ kind: 'bad_response' })

    const frame = await invoke<{ jpegBase64: string | null }>('desktop_frame')
    expect(frame.jpegBase64).toBeNull()
  })
})

describe('web history router (followHistory)', () => {
  it('arms one history entry when deeper, updates thread hashes, and handles popstate back & links', () => {
    let state: unknown = null
    let currentUrl = new URL(`${PAGE}/hive/`)
    const pushed: { state: unknown; url: string }[] = []
    const replaced: { state: unknown; url: string }[] = []
    const backCalls: number[] = []
    const popListeners: (() => void)[] = []

    vi.stubGlobal('location', {
      get pathname() {
        return currentUrl.pathname
      },
      get hash() {
        return currentUrl.hash
      },
    })
    vi.stubGlobal('history', {
      get state() {
        return state
      },
      replaceState(nextState: unknown, _title: string, url?: string) {
        state = nextState
        if (url) currentUrl = new URL(url, PAGE)
        replaced.push({ state: nextState, url: currentUrl.pathname + currentUrl.hash })
      },
      pushState(nextState: unknown, _title: string, url?: string) {
        state = nextState
        if (url) currentUrl = new URL(url, PAGE)
        pushed.push({ state: nextState, url: currentUrl.pathname + currentUrl.hash })
      },
      back() {
        backCalls.push(1)
      },
    })
    vi.stubGlobal('addEventListener', (type: string, fn: () => void) => {
      if (type === 'popstate') popListeners.push(fn)
    })

    let deeper = false
    let rootId: string | null = null
    const opened: string[] = []
    const backFn = vi.fn(() => {
      if (!deeper) return false
      deeper = false
      rootId = null
      return true
    })

    const sync = followHistory({
      back: backFn,
      openThread: (id) => opened.push(id),
      now: () => ({ deeper, rootId }),
    })

    expect(replaced).toEqual([{ state: { hive: false }, url: '/hive/' }])

    // Going into a thread arms one history entry with hash.
    deeper = true
    rootId = ROOT
    sync()
    expect(pushed).toEqual([{ state: { hive: true }, url: `/hive/#thread=${ROOT}` }])

    // Switching to another thread replaces hash without pushing a second entry.
    rootId = EVENT
    sync()
    expect(pushed).toHaveLength(1)
    expect(currentUrl.hash).toBe(`#thread=${EVENT}`)

    // Browser Back pops back to hive:false and invokes app back() + syncs URL to Home.
    state = { hive: false }
    popListeners.forEach((fn) => fn())
    expect(backFn).toHaveBeenCalledTimes(1)
    expect(currentUrl.hash).toBe('')

    // Pasting a thread link (null state) opens the linked thread.
    state = null
    currentUrl = new URL(`${PAGE}/hive/#thread=${ROOT}`)
    popListeners.forEach((fn) => fn())
    expect(opened).toEqual([ROOT])

    // Pressing Back from Home (when app back() returns false) delegates to history.back().
    state = { hive: false }
    currentUrl = new URL(`${PAGE}/hive/`)
    popListeners.forEach((fn) => fn())
    expect(backCalls).toHaveLength(1)
  })
})

describe('web hosted provider validation and agent authorization', () => {
  it('validates hosted_request paths, provider URLs, and hosted_authorize signSchnorr', async () => {
    const hostedPk = 'e5'.repeat(32)
    customRoute = (method, path) => {
      if (path === '/api/hosted/providers/p1' && method === 'PUT') return jsonReply(200, { ok: true })
      if (path === '/api/hosted/agents/a1' && method === 'GET') return jsonReply(200, { id: 'a1', pubkey: hostedPk })
      if (path === '/api/hosted/agents/a1/authorize' && method === 'POST') return jsonReply(200, { id: 'a1', pubkey: hostedPk, state: 'ready' })
      return null
    }

    await expect(
      invoke('hosted_request', { method: 'GET', path: '../escape' }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    await expect(
      invoke('hosted_request', {
        method: 'PUT',
        path: 'providers/p1',
        body: { kind: 'openai-subscription', baseUrl: 'https://api.example' },
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    await expect(
      invoke('hosted_request', {
        method: 'PUT',
        path: 'providers/p1',
        body: { kind: 'openai', baseUrl: 'https://user:pass@api.example/v1' },
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    await expect(
      invoke('hosted_request', {
        method: 'PUT',
        path: 'providers/p1',
        body: { kind: 'openai', baseUrl: 'http://api.example/v1', apiKey: 'secret' },
      }),
    ).rejects.toMatchObject({ kind: 'invalid' })

    expect(
      await invoke('hosted_request', {
        method: 'PUT',
        path: 'providers/p1',
        body: { kind: 'openai', baseUrl: 'https://api.example/v1', apiKey: 'secret' },
      }),
    ).toEqual({ ok: true })

    // Missing signSchnorr rejects as unsupported.
    await expect(invoke('hosted_authorize', { id: 'a1' })).rejects.toMatchObject({ kind: 'unsupported' })

    // With signSchnorr, signs the agent-auth digest and posts the auth tag.
    vi.stubGlobal('nostr', {
      signEvent: async (draft: any) => ({ ...finalizeEvent(draft, KEY) }),
      signSchnorr: async (digest: string) => `sig:${digest.slice(0, 8)}`,
    })
    const authorized = await invoke<{ state: string }>('hosted_authorize', { id: 'a1' })
    expect(authorized.state).toBe('ready')
  })
})
