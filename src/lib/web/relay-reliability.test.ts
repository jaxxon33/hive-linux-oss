import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deviceToken, request, session, setSession } from './http'
import { addBot, dmOpen, reactions, sendMessage } from './publishing'
import { upload } from './relay'
import { sha256Hex } from './signer'
import { actions } from './storage'

const PAGE = 'https://hive.example'
const MEDIA_HOST = 'media.example'
const CHANNEL = '11111111-1111-4111-8111-111111111111'
const ROOT = 'a'.repeat(64)
const REQ = 'b'.repeat(64)
const PEER_A = '1'.repeat(64)
const PEER_B = '2'.repeat(64)
const ADMIN = '3'.repeat(64)

const ownerSecret = generateSecretKey()
const OWNER = getPublicKey(ownerSecret)

const store = new Map<string, string>()
const fakeStorage = {
  get length() { return store.size },
  key: (i: number) => [...store.keys()][i] ?? null,
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => { store.clear() },
}

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

beforeEach(() => {
  store.clear()
  setSession(null)
  vi.stubGlobal('localStorage', new Proxy(fakeStorage, {
    ownKeys: () => [...store.keys()],
    getOwnPropertyDescriptor: (_, k) =>
      typeof k === 'string' && store.has(k)
        ? { enumerable: true, configurable: true, value: store.get(k) }
        : undefined,
  }))
  vi.stubGlobal('location', new URL(`${PAGE}/hive/`))
  vi.stubGlobal('nostr', {
    signEvent: async (ev: { kind: number; created_at: number; tags: string[][]; content: string }) =>
      finalizeEvent(ev, ownerSecret),
  })
})

afterEach(() => {
  setSession(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('web http session race and coalescing', () => {
  it('coalesces concurrent session probes into one /api/auth/session request', async () => {
    let sessionCalls = 0
    let release!: (res: Response) => void
    const pending = new Promise<Response>(resolve => { release = resolve })
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/auth/session') {
        sessionCalls += 1
        return pending
      }
      return Promise.resolve(jsonResponse({ ok: true }))
    }))

    const p1 = session()
    const p2 = session()
    const p3 = session()
    release(jsonResponse({ signedIn: true }))

    expect(await Promise.all([p1, p2, p3])).toEqual([true, true, true])
    expect(sessionCalls).toBe(1)
  })

  it('prevents a stale in-flight session probe from resurrecting signed-in state after sign-out', async () => {
    let releaseProbe!: (res: Response) => void
    const probeResponse = new Promise<Response>(resolve => { releaseProbe = resolve })
    const seenAuth: Array<string | null> = []

    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/auth/session') return probeResponse
      const headers = new Headers(init?.headers)
      seenAuth.push(headers.get('Authorization'))
      return Promise.resolve(jsonResponse({ ok: true }))
    }))

    deviceToken.set('d'.repeat(64))
    const stale = session()
    // User signs out while the earlier /api/auth/session probe is still in flight.
    setSession(false)
    // Stale probe finishes late reporting signedIn: true.
    releaseProbe(jsonResponse({ signedIn: true }))
    await stale

    // Subsequent requests must still treat the browser as signed out and attach Device auth.
    await request('GET', '/api/triage')
    expect(seenAuth).toEqual([`Device ${'d'.repeat(64)}`])
  })

  it('prevents a stale session probe from clobbering a 401 session invalidation', async () => {
    let probeCount = 0
    let releaseFirst!: (res: Response) => void
    const firstProbe = new Promise<Response>(resolve => { releaseFirst = resolve })

    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/auth/session') {
        probeCount += 1
        if (probeCount === 1) return firstProbe
        return Promise.resolve(jsonResponse({ signedIn: false }))
      }
      return Promise.resolve(jsonResponse({ error: 'expired' }, 401))
    }))

    const stale = session(true)
    // Another call invalidates the session via setSession(null) (as 401 handling does).
    setSession(null)
    releaseFirst(jsonResponse({ signedIn: true }))
    await stale

    // Next session() must re-query the server instead of trusting the stale true result.
    expect(await session()).toBe(false)
    expect(probeCount).toBe(2)
  })
})

describe('web relay upload descriptor validation', () => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const hash = sha256Hex(bytes)
  const config = {
    ownerPubkey: OWNER,
    nip98EventsUrl: `${PAGE}/events`,
    relayUrl: 'wss://relay.example',
    mediaHost: MEDIA_HOST,
    coreAgents: [],
    usageConfigured: false,
  }

  function mockUploadDescriptor(descriptor: unknown) {
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/relay/upload') {
        return Promise.resolve(jsonResponse(descriptor, 200, { 'x-hive-relay': '1' }))
      }
      return Promise.resolve(jsonResponse({ signedIn: true }))
    }))
  }

  it('rejects upload descriptors with Markdown-injecting URL paths or malformed MIME types', async () => {
    mockUploadDescriptor({
      url: `https://${MEDIA_HOST}/media/${hash}.png)[click](https://evil.example`,
      sha256: hash,
      size: bytes.length,
      type: 'image/png',
    })
    await expect(upload(config, 'shot.png', bytes)).rejects.toMatchObject({ kind: 'upload' })

    mockUploadDescriptor({
      url: `https://${MEDIA_HOST}/media/${hash}.png`,
      sha256: hash,
      size: bytes.length,
      type: 12345,
    })
    await expect(upload(config, 'shot.png', bytes)).rejects.toMatchObject({ kind: 'upload' })

    mockUploadDescriptor({
      url: `https://${MEDIA_HOST}/media/${hash}.png`,
      sha256: hash,
      size: bytes.length,
      type: 'image/png\nurl https://evil.example',
    })
    await expect(upload(config, 'shot.png', bytes)).rejects.toMatchObject({ kind: 'upload' })

    mockUploadDescriptor({
      sha256: hash,
      size: bytes.length,
      type: 'image/png',
    })
    await expect(upload(config, 'shot.png', bytes)).rejects.toMatchObject({ kind: 'upload' })
  })

  it('accepts a valid descriptor with case-insensitive mediaHost', async () => {
    mockUploadDescriptor({
      url: `https://${MEDIA_HOST.toUpperCase()}/media/${hash}.png`,
      sha256: hash,
      size: bytes.length,
      type: ' image/png ',
    })
    const uploaded = await upload(config, 'shot.png', bytes)
    expect(uploaded).toMatchObject({
      sha256: hash,
      size: bytes.length,
      type: 'image/png',
    })
  })
})

describe('web publishing action isolation and validation', () => {
  it('dmOpen clears only its exact action prefix and does not wipe group DM pending actions', async () => {
    setSession(true)
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/chat/config') {
        return Promise.resolve(jsonResponse({
          ownerPubkey: OWNER,
          nip98EventsUrl: `${PAGE}/events`,
          relayUrl: 'wss://relay.example',
          mediaHost: MEDIA_HOST,
        }))
      }
      if (url === '/api/people') {
        return Promise.resolve(jsonResponse({ members: [{ pubkey: PEER_A }, { pubkey: PEER_B }] }))
      }
      if (url === `/api/dms?participants=${PEER_A}`) {
        return Promise.resolve(jsonResponse({ channelId: CHANNEL, hidden: false }))
      }
      return Promise.resolve(jsonResponse({}))
    }))

    const singleKey = `dm:${PEER_A}|[41010,[["p","${PEER_A}"]],""]`
    const groupKey = `dm:${PEER_A},${PEER_B}|[41010,[["p","${PEER_A}"],["p","${PEER_B}"]],""]`
    const dummy = finalizeEvent({ kind: 41010, created_at: 1, tags: [['p', PEER_A]], content: '' }, ownerSecret)
    actions.set(singleKey, dummy)
    actions.set(groupKey, dummy)

    expect(await dmOpen({ participants: [PEER_A] })).toBe(CHANNEL)
    expect(actions.get(singleKey)).toBeNull()
    expect(actions.get(groupKey)).toEqual(JSON.parse(JSON.stringify(dummy)))
  })

  it('addBot rejects invalid pubkeys and blocks changing owners or admins to bots', async () => {
    setSession(true)
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/chat/config') {
        return Promise.resolve(jsonResponse({
          ownerPubkey: OWNER,
          nip98EventsUrl: `${PAGE}/events`,
        }))
      }
      if (url === `/api/channels/${CHANNEL}/members`) {
        return Promise.resolve(jsonResponse({
          members: [
            { pubkey: OWNER, role: 'owner' },
            { pubkey: ADMIN, role: 'admin' },
          ],
        }))
      }
      return Promise.resolve(jsonResponse({}))
    }))

    await expect(addBot(CHANNEL, 'not-hex')).rejects.toMatchObject({ kind: 'invalid' })
    await expect(addBot(CHANNEL, OWNER)).rejects.toMatchObject({ kind: 'invalid' })
    await expect(addBot(CHANNEL, ADMIN)).rejects.toMatchObject({ kind: 'invalid' })
  })

  it('validates reactions root, dmOpen participants array, and sendMessage requestId/recipients', async () => {
    expect(() => reactions('../bad&x=1')).toThrow()
    await expect(dmOpen({ participants: 'not-an-array' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(sendMessage({
      channelId: CHANNEL,
      rootId: null,
      requestId: REQ,
      content: 'ok',
      recipients: [PEER_A],
    })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(sendMessage({
      channelId: CHANNEL,
      rootId: ROOT,
      content: 'ok',
      recipients: null,
    })).rejects.toMatchObject({ kind: 'invalid' })
  })
})
