// A small fixture server standing in for hive-api *and* the relay, for the
// end-to-end smoke test (like Tests/serve-fixture.py in the Apple app).
// It verifies NIP-98 for real (id, signature, u, method, payload, window,
// single use) with nostr-tools, so it also checks our signing interoperates.
//
//   node tests/mock-hive-api/server.mjs [--port 3100]
//
// For the browser build: HIVE_MOCK_WEB_DIR serves it at /hive/, and
// HIVE_MOCK_REQUIRE_AUTH=1 refuses reads without a session or a paired device.
//
// Test controls (no auth): GET /__test/state, POST /__test/lose-next-receipt,
// POST /__test/reset, POST /__test/offline {on} (drops every connection until
// turned off), POST /__test/agent-says {content, rootId?, mentionsOwner?,
// reportKind?} and POST /__test/expire-sessions.
import http from 'node:http'
import https from 'node:https'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { getPublicKey, verifyEvent, nip19 } from 'nostr-tools'

const SK = new Uint8Array(32); SK[31] = 3 // public scalar-3 test key
export const OWNER = getPublicKey(SK)
export const OWNER_NSEC = nip19.nsecEncode(SK)
const AGENT_A = 'a1'.repeat(32)
const AGENT_B = 'b2'.repeat(32)
const MEDIA_HOST = 'media.mock.test'
const SHA = 'c3'.repeat(32)

const portArg = process.argv.indexOf('--port')
const WEB_DIR = process.env.HIVE_MOCK_WEB_DIR
const REQUIRE_AUTH = process.env.HIVE_MOCK_REQUIRE_AUTH === '1'
const WEB_TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', png: 'image/png', webmanifest: 'application/manifest+json' }
// The policy hive-api sends with the page (src/routes/web_routes.rs there).
const PAGE_POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const PORT = portArg > 0 ? Number(process.argv[portArg + 1]) : 0
const now = () => Date.now()
const hoursAgo = (h) => new Date(now() - h * 3600_000).toISOString()
const sha256hex = (buf) => createHash('sha256').update(buf).digest('hex')

// Google Drive: one video in a folder shared with "Hive", one that is not.
const DRIVE_ID = '1MockPromoVideoSharedWithHive0'
const DRIVE_UNSHARED = '1MockVideoNotSharedWithHive00'
const TICKET = 'd7'.repeat(32)
// 2-second H.264 clip (the same fixture as the Apple app's Tests/video-fixture.mp4).
const MP4 = readFileSync(new URL('./video-fixture.mp4', import.meta.url))

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

function fixtures() {
  const chan = (id, name, status, ne = 0, inf = 0, type = 'stream') => ({
    channelId: id, channelName: name, channelType: type, status, lastAt: hoursAgo(1),
    counts: { needs_you: ne, in_flight: inf, snoozed: 0, settled: status === 'settled' ? 1 : 0 },
  })
  const thr = (rootId, channelId, channelName, o = {}) => ({
    rootId, channelId, channelName, channelType: 'stream', rootAt: hoursAgo(5), rootSnippet: 'Thread ' + rootId.slice(0, 4),
    lastId: rootId, lastAt: hoursAgo(1), lastLabel: 'Bee', lastSnippet: 'last', status: 'needs_you', count: 2, ...o,
  })
  const R = (c) => c.repeat(64)
  const state = {
    owner: OWNER,
    channels: [
      chan('11111111-1111-4111-8111-111111111111', 'buzz-ui', 'needs_you', 2),
      chan('22222222-2222-4222-8222-222222222222', 'hive-desktop', 'in_flight', 0, 1),
      chan('c0ffee00-0000-4000-8000-000000000033', 'old-stuff', 'needs_you', 1),
      chan('44444444-4444-4444-8444-444444444444', 'docs', 'settled'),
      chan('55555555-5555-4555-8555-555555555555', 'bee', 'settled', 0, 0, 'dm'),
    ],
    threads: [
      thr(R('1'), '11111111-1111-4111-8111-111111111111', 'buzz-ui', { rootSnippet: 'Long thread to read', lastId: 'e12', count: 12, proposal: { id: 'prop-1', verdict: 'settle', reason: 'all done', stale: false } }),
      thr(R('2'), '11111111-1111-4111-8111-111111111111', 'buzz-ui', { rootSnippet: 'Should we ship?', reportKind: 'question', lastId: R('2'), lastAt: hoursAgo(300) }),
      thr(R('3'), '22222222-2222-4222-8222-222222222222', 'hive-desktop', { status: 'in_flight', rootSnippet: 'Agent working', waiting: { since: hoursAgo(20), due: hoursAgo(2), overdue: true, source: 'agent' } }),
      thr(R('5'), '22222222-2222-4222-8222-222222222222', 'hive-desktop', { status: 'in_flight', rootSnippet: 'Suggested close', proposal: { id: 'prop-5', verdict: 'settle', reason: 'finished', stale: false } }),
      thr(R('4'), 'c0ffee00-0000-4000-8000-000000000033', 'old-stuff', { rootSnippet: 'Old backlog', lastAt: hoursAgo(400), rootAt: hoursAgo(401) }),
    ],
    members: {
      '11111111-1111-4111-8111-111111111111': [
        { pubkey: OWNER, role: 'owner', label: 'Owner', joinedAt: '2026-09-04 00:00:00+00' },
        { pubkey: AGENT_A, role: 'bot', label: 'Alpha Bee', joinedAt: '2026-09-04 00:00:00+00' },
        { pubkey: AGENT_B, role: 'bot', label: 'Beta Bee', joinedAt: '2026-09-04 00:00:00+00' },
        { pubkey: 'nope', role: 'bot', label: 'Broken', joinedAt: '' },
      ],
      '22222222-2222-4222-8222-222222222222': [
        { pubkey: OWNER, role: 'owner', label: 'Owner', joinedAt: '' },
        { pubkey: AGENT_A, role: 'bot', label: 'Alpha Bee', joinedAt: '' },
      ],
    },
    events: {}, // rootId -> [events]
    relayEvents: [],
    usedNip98: new Map(),
    sessions: new Set(),
    log: [],
    devices: [{ id: 'dev-1', label: 'Living room TV', scope: 'view', createdAt: hoursAgo(100) }],
    pendingPair: { ABCD1234: { label: 'Kitchen TV', expiresAt: hoursAgo(-1) } },
    deviceTokens: new Map(),
    pairings: new Map(),
    loseNextReceipt: false,
    offline: false,
    watching: 0,
    held: new Set(),
    revision: 1,
  }
  // The long thread: tall messages so reading needs scrolling; one has a screenshot.
  state.events[R('1')] = Array.from({ length: 12 }, (_, i) => ({
    id: i === 11 ? 'e12' : 'e' + (i + 1),
    label: i === 0 ? 'Owner' : 'Alpha Bee',
    ...(i === 0 ? { pubkey: OWNER } : {}),
    createdAt: hoursAgo(12 - i),
    content: `Message ${i + 1} @Owner\n` + 'Lorem ipsum dolor sit amet, **consectetur** adipiscing elit. '.repeat(14) + (i === 2 ? `\n![shot](https://${MEDIA_HOST}/media/${SHA}.png)` : '')
      + (i === 5 ? `\n- Promo — [Drive](https://drive.google.com/file/d/${DRIVE_ID}/view)\n- Private — https://drive.google.com/file/d/${DRIVE_UNSHARED}/view?usp=sharing` : ''),
    mentionsOwner: i % 3 === 0,
    ...(i === 4 ? { images: [`https://${MEDIA_HOST}/media/${SHA}.png`] } : {}),
  }))
  state.events[R('2')] = [{ id: R('2'), label: 'Alpha Bee', createdAt: hoursAgo(300), content: 'Should we ship this week?', mentionsOwner: true }]
  state.events[R('3')] = [{ id: R('3'), label: 'Alpha Bee', createdAt: hoursAgo(20), content: 'Working on it', mentionsOwner: false }]
  state.events[R('5')] = [{ id: R('5'), label: 'Alpha Bee', createdAt: hoursAgo(2), content: 'All finished here.', mentionsOwner: false }]
  state.events[R('4')] = [{ id: R('4'), label: 'Beta Bee', createdAt: hoursAgo(401), content: 'Old news', mentionsOwner: false }]
  return state
}

let S = fixtures()
const json = (res, status, body, headers = {}) => {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  res.writeHead(status, { 'content-type': typeof body === 'string' || Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', ...headers })
  res.end(data)
}
/** What `/api/changes` watches: threads, projects and settle/snooze. */
const dataCursor = () => sha256hex(JSON.stringify([S.revision, S.channels, S.threads]))

/** Hold the request until something changes, like hive-api (which waits 25 s). */
async function changes(req, res, cursor) {
  const held = Date.now() + 25_000
  const state = S
  state.watching++
  state.held.add(req.socket)
  while (dataCursor() === cursor && Date.now() < held && !req.socket.destroyed) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  state.watching--
  state.held.delete(req.socket)
  if (req.socket.destroyed) return
  const now = dataCursor()
  return json(res, 200, { cursor: now, dataCursor: now, working: { generatedAt: new Date().toISOString(), entries: [] } })
}

/** An agent posts: a reply in `rootId`, or a new thread in the first project. */
function agentSays({ content, rootId, mentionsOwner = false, reportKind = null }) {
  const at = new Date().toISOString()
  const event = { id: sha256hex(Buffer.from(at + content + Math.random())), pubkey: AGENT_A, label: 'Alpha Bee', createdAt: at, content, mentionsOwner }
  let thread = S.threads.find((t) => t.rootId === rootId)
  if (!thread) {
    const { channelId, channelName } = S.channels[0]
    thread = { rootId: event.id, channelId, channelName, channelType: 'stream', rootAt: at, rootSnippet: content, status: 'in_flight', count: 0 }
    S.threads.push(thread)
  }
  (S.events[thread.rootId] ??= []).push(event)
  Object.assign(thread, { lastId: event.id, lastAt: at, lastLabel: event.label, lastSnippet: content, count: thread.count + 1 })
  if (mentionsOwner) Object.assign(thread, { status: 'needs_you', reportKind })
  return { eventId: event.id, rootId: thread.rootId }
}
const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c))) })

function payload() {
  const needs = S.threads.filter((t) => t.status === 'needs_you')
  return {
    revision: S.revision, generatedAt: new Date().toISOString(), needsYou: needs.length,
    counts: { decisions: needs.filter((t) => t.reportKind === 'question').length, done: needs.filter((t) => t.reportKind === 'done').length, unclassified: 0, waiting: S.threads.filter((t) => t.waiting?.overdue).length, seedsDue: 0, suggestedSettles: S.threads.filter((t) => t.proposal && !t.proposal.stale && t.status !== 'settled').length },
    threads: S.threads, channels: S.channels,
  }
}

// ---- NIP-98 ----
/** The browser page is opened on `localhost`, so its relay is another origin, as on a real server. */
function relayOrigin(req) { return WEB_DIR ? `http://127.0.0.1:${server.address().port}` : origin(req) }
function origin(req) { return (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host }
const signedIn = (req) => S.sessions.has(/(?:^|; )buzz_triage=([0-9a-f]+)/.exec(req.headers.cookie ?? '')?.[1])

function checkNip98(req, body, { windowSecs }) {
  // The owner's browser session; writes need the header other sites can't send.
  if (!req.headers.authorization && signedIn(req) && (req.method === 'GET' || req.headers['x-buzz-triage'] === '1')) return { ok: true }
  const header = req.headers.authorization ?? ''
  if (!header.startsWith('Nostr ')) return { ok: false, why: 'missing Nostr authorization' }
  let ev
  try { ev = JSON.parse(Buffer.from(header.slice(6), 'base64').toString('utf8')) } catch { return { ok: false, why: 'bad header' } }
  if (!verifyEvent(ev)) return { ok: false, why: 'bad signature or id' }
  if (ev.kind !== 27235) return { ok: false, why: 'kind' }
  if (ev.pubkey !== OWNER) return { ok: false, why: 'not owner' }
  if (Math.abs(Math.floor(now() / 1000) - ev.created_at) > windowSecs) return { ok: false, why: 'stale' }
  const tag = (n) => ev.tags.filter((t) => t[0] === n)
  const u = tag('u'); const m = tag('method'); const p = tag('payload')
  if (u.length !== 1 || u[0][1] !== origin(req) + req.url) return { ok: false, why: `u mismatch: ${u[0]?.[1]} vs ${origin(req) + req.url}` }
  if (m.length !== 1 || m[0][1] !== req.method) return { ok: false, why: 'method mismatch' }
  if (body.length > 0) { if (p.length !== 1 || p[0][1] !== sha256hex(body)) return { ok: false, why: 'payload mismatch' } }
  if (S.usedNip98.has(ev.id)) return { ok: false, why: 'replayed nip98 id' }
  S.usedNip98.set(ev.id, now())
  return { ok: true, event: ev }
}

const ownerOrDevice = (req, body, scopeNeeded) => {
  const auth = req.headers.authorization ?? ''
  if (auth.startsWith('Nostr ')) { const r = checkNip98(req, body, { windowSecs: 60 }); return r.ok ? { who: 'owner' } : { error: r.why } }
  if (auth.startsWith('Device ')) {
    const dev = S.deviceTokens.get(auth.slice(7))
    if (!dev) return { error: 'unknown device' }
    if (req.headers['x-buzz-triage'] !== '1') return { error: 'missing x-buzz-triage' }
    if (scopeNeeded === 'triage' && dev.scope !== 'triage') return { error: 'view-only device' }
    return { who: 'device' }
  }
  if (checkNip98(req, body, { windowSecs: 60 }).ok) return { who: 'owner' }
  return { error: 'unauthorized' }
}

async function handle(req, res) {
  const url = new URL(req.url, origin(req))
  const body = await readBody(req)
  const path = url.pathname
  const rec = (extra = {}) => S.log.push({ method: req.method, path: req.url, auth: (req.headers.authorization ?? '').split(' ')[0] || null, ...extra })

  // ---- test controls ----
  if (path === '/__test/state') return json(res, 200, { relayEvents: S.relayEvents, log: S.log, channels: S.channels.map((c) => c.channelId), members: S.members, threads: S.threads.map((t) => ({ rootId: t.rootId, status: t.status })) , devices: S.devices, tokens: [...S.deviceTokens.keys()].length, watching: S.watching, ownerNsec: OWNER_NSEC })
  if (path === '/__test/lose-next-receipt' && req.method === 'POST') { S.loseNextReceipt = true; return json(res, 200, { ok: true }) }
  if (path === '/__test/reset' && req.method === 'POST') { S = fixtures(); return json(res, 200, { ok: true }) }

  if (path === '/__test/offline' && req.method === 'POST') {
    S.offline = JSON.parse(body.toString()).on === true
    if (S.offline) for (const socket of S.held) socket.destroy()
    return json(res, 200, { ok: true })
  }
  if (path === '/__test/agent-says' && req.method === 'POST') return json(res, 200, agentSays(JSON.parse(body.toString())))
  if (path === '/__test/expire-sessions' && req.method === 'POST') { S.sessions.clear(); return json(res, 200, { ok: true }) }
  if (S.offline) return req.socket.destroy()

  // ---- the browser build ----
  if (WEB_DIR && path === '/hive') { res.writeHead(307, { location: '/hive/' + url.search }); return res.end() }
  if (WEB_DIR && path.startsWith('/hive/')) {
    const name = path.slice(6) || 'index.html'
    const type = WEB_TYPES[name.split('.').pop()]
    if (!type || !/^[\w-]+(\.[\w-]+)*(\/[\w-]+(\.[\w-]+)*)*$/.test(name)) return json(res, 404, { error: 'not found' })
    try {
      const file = readFileSync(join(WEB_DIR, name))
      return json(res, 200, file, { 'content-type': type, 'content-security-policy': PAGE_POLICY, 'x-content-type-options': 'nosniff' })
    } catch { return json(res, 404, { error: 'not found' }) }
  }
  if (path === '/api/auth/session') {
    if (req.method === 'POST') {
      const { event } = JSON.parse(body.toString())
      const tag = (n) => event.tags.find((t) => t[0] === n)?.[1]
      const ok = verifyEvent(event) && event.pubkey === OWNER && event.kind === 27235 && tag('u') === origin(req) + path && tag('method') === 'POST'
      if (!ok || req.headers['x-buzz-triage'] !== '1') return json(res, 401, { error: 'sign-in refused' })
      const token = sha256hex(Buffer.from(event.id))
      S.sessions.add(token)
      return json(res, 200, { signedIn: true }, { 'set-cookie': `buzz_triage=${token}; Path=/; HttpOnly; SameSite=Strict` })
    }
    if (req.method === 'DELETE') S.sessions.clear()
    return json(res, 200, { signedIn: signedIn(req), requireSession: false })
  }
  if (path === '/api/setup/status') {
    return json(res, 200, { claimed: true, ownerSource: 'config', installPubkey: null, owner: OWNER, release: null, version: { version: '0.9.0', commit: 'abcdef0' }, capabilities: { bootstrap: ['setup-status-v1'], hosted: { available: false } } })
  }
  if (path.startsWith('/api/relay/')) {
    // hive-api's pass-through: the owner's session, then the relay's own answer.
    if (!checkNip98(req, body, { windowSecs: 60 }).ok) return json(res, 401, { error: 'sign in' })
    const reply = await fetch(relayOrigin(req) + path.slice('/api/relay'.length), {
      method: req.method, body, headers: { authorization: req.headers['x-relay-authorization'], 'content-type': req.headers['content-type'] },
    }).catch(() => null)
    if (!reply) return json(res, 502, { error: 'The relay is not responding. Your draft is saved.' })
    return json(res, reply.status, await reply.json(), { 'x-hive-relay': '1' })
  }
  if (REQUIRE_AUTH && path.startsWith('/api/') && !path.startsWith('/api/auth/device') && !path.startsWith('/api/triage/drive/stream/')) {
    const device = S.deviceTokens.has((req.headers.authorization ?? '').replace(/^Device /, ''))
    if (!device && !signedIn(req)) return json(res, 401, { error: 'sign in or pair this device' })
  }

  // ---- reads (open, like a tailnet-only hive-api without "require sign-in") ----
  if (req.method === 'GET') {
    rec()
    if (path === '/api/triage') return json(res, 200, payload())
    if (path === '/api/changes') return changes(req, res, url.searchParams.get('cursor'))
    if (path === '/api/triage/thread') {
      const events = S.events[url.searchParams.get('root')] ?? []
      return json(res, 200, { ownerPubkey: OWNER, events, total: events.length, truncated: false })
    }
    if (path === '/api/usage') return json(res, 200, { refreshedAt: new Date().toISOString(), cacheSeconds: 300, providers: [
      { id: 'claude-code', label: 'Claude Code', status: 'ok', scope: 'Max plan', note: 'Resets on a rolling window.', metrics: [
        { label: '5h window', value: 42, unit: 'percent', windowSeconds: 18000, resetsAt: new Date(now() + 2 * 3600_000).toISOString() },
        { label: '1wk window', value: 100, unit: 'percent', windowSeconds: 604800, resetsAt: new Date(now() + 3 * 86400_000).toISOString() } ] },
      { id: 'codex', label: 'Codex', status: 'ok', scope: 'Plus', note: '', metrics: [{ label: '5h window', value: 12, unit: 'percent', windowSeconds: 18000, resetsAt: new Date(now() + 3600_000).toISOString() }] },
      { id: 'cursor', label: 'Cursor', status: 'ok', scope: 'Pro', note: '', metrics: [{ label: 'Cursor Models', value: 31.5, unit: 'usd' }] },
    ] })
    if (path === '/api/agent-tiles') return json(res, 200, {
      agents: [
        { pubkey: AGENT_A, pool: 'claude', poolTitle: 'Claude', free: false, left: 0, blocked: true, resetsAt: new Date(now() + 3 * 86400_000 + 600_000).toISOString(), small: false }, // ten minutes over, so a clock tick cannot turn 3d into 2d
        { pubkey: AGENT_B, pool: 'codex', poolTitle: 'Codex', free: false, left: 88, blocked: false, resetsAt: new Date(now() + 3600_000).toISOString(), windowSeconds: 18000, small: false },
      ],
      uses: { [AGENT_A]: 5, [AGENT_B]: 2 },
    })
    if (path === '/api/gx10/system') return json(res, 200, { ok: true, cpuPercent: 23.4, gpuPercent: 71.2, collectedAt: new Date().toISOString(), stale: false, error: null })
    if (path === '/api/version') return json(res, 200, { version: '0.9.0', commit: 'abcdef0123456789' })
    if (path === '/api/chat/config') return json(res, 200, { ownerPubkey: OWNER, nip98EventsUrl: relayOrigin(req) + '/events', relayUrl: relayOrigin(req).replace('http', 'ws'), mediaHost: MEDIA_HOST, usageConfigured: true })
    if (path === '/api/agents') return json(res, 200, { agents: [
      { pubkey: AGENT_A, displayName: 'Alpha Bee', name: 'alpha', archived: false },
      { pubkey: AGENT_B, name: 'beta' },
      { pubkey: AGENT_A, displayName: 'Alpha duplicate' },
      { pubkey: 'c4'.repeat(32), displayName: 'Archived Bee', archived: true },
    ] })
    const m = /^\/api\/channels\/([^/]+)\/members$/.exec(path)
    if (m) { const list = S.members[m[1]]; return list ? json(res, 200, { members: list }) : json(res, 404, { error: 'channel not found' }) }
    if (path === '/api/auth/device') {
      const auth = req.headers.authorization ?? ''
      const dev = auth.startsWith('Device ') ? S.deviceTokens.get(auth.slice(7)) : null
      return json(res, 200, dev ? { paired: true, scope: dev.scope, label: dev.label } : { paired: false })
    }
    if (path === '/api/auth/devices') {
      const r = checkNip98(req, body, { windowSecs: 60 })
      rec({ nip98: r.ok ? 'ok' : r.why })
      if (!r.ok) return json(res, 401, { error: r.why })
      const pair = url.searchParams.get('pair')
      if (pair) { const p = S.pendingPair[pair]; return p ? json(res, 200, { pending: p }) : json(res, 404, { error: 'No such pairing code.' }) }
      return json(res, 200, { devices: S.devices })
    }
    if (path === '/api/triage/media') {
      const r = checkNip98(req, body, { windowSecs: 60 })
      rec({ nip98: r.ok ? 'ok' : r.why, query: Object.fromEntries(url.searchParams) })
      if (!r.ok) return json(res, 401, { error: r.why })
      const target = url.searchParams.get('url') ?? ''
      if (!target.startsWith(`https://${MEDIA_HOST}/media/`)) return json(res, 400, { error: 'bad media url' })
      if (url.searchParams.get('thumb') === '1' && target.includes('thumbless')) return json(res, 404, { error: 'no thumbnail' })
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=86400' }); return res.end(PNG)
    }
    if (path === '/api/triage/drive' || path === '/api/triage/drive/poster') {
      const r = checkNip98(req, body, { windowSecs: 60 })
      rec({ nip98: r.ok ? 'ok' : r.why, query: Object.fromEntries(url.searchParams) })
      if (!r.ok) return json(res, 401, { error: r.why })
      const root = url.searchParams.get('root') ?? ''
      const linked = (S.events[root] ?? []).some((e) => e.content.includes(DRIVE_ID))
      if (!linked || !(url.searchParams.get('url') ?? '').includes(DRIVE_ID)) return json(res, 404, { error: 'not a video, or its folder is not shared with Hive' })
      if (path.endsWith('/poster')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
      return json(res, 200, { name: 'Mock promo.mp4', mimeType: 'video/mp4', size: MP4.length, stream: `/api/triage/drive/stream/${TICKET}` })
    }
    if (path.startsWith('/api/triage/drive/stream/')) {
      // Like hive-api: the ticket is the credential, and single ranges are honoured.
      S.log[S.log.length - 1].range = req.headers.range ?? null
      if (path !== `/api/triage/drive/stream/${TICKET}`) return json(res, 404, { error: 'this video link has expired' })
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
      let [from, to] = [0, MP4.length - 1]
      if (m && m[1] === '') from = Math.max(0, MP4.length - Number(m[2]))
      else if (m) { from = Number(m[1]); if (m[2] !== '') to = Math.min(to, Number(m[2])) }
      if (from > to) { res.writeHead(416, { 'content-range': `bytes */${MP4.length}` }); return res.end() }
      res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', ...(m ? { 'content-range': `bytes ${from}-${to}/${MP4.length}` } : {}) })
      return res.end(MP4.subarray(from, to + 1))
    }
    return json(res, 404, { error: 'not found' })
  }

  // ---- writes ----
  if (req.method === 'POST') {
    if (path === '/api/triage') {
      const auth = ownerOrDevice(req, body, 'triage')
      rec({ auth_result: auth.who ?? auth.error, body: body.toString() })
      if (auth.error) return json(res, 401, { error: auth.error })
      const b = JSON.parse(body.toString())
      if (b.action === 'accept' && auth.who !== 'owner') return json(res, 403, { error: 'owner required' })
      const refused = []
      if (b.action === 'settle') for (const i of b.items) { const t = S.threads.find((t) => t.rootId === i.rootId); if (t) { t.status = 'settled'; S.settleLog = [...(S.settleLog ?? []), i] } }
      if (b.action === 'snooze') for (const id of b.rootIds) { const t = S.threads.find((t) => t.rootId === id); if (t) t.status = 'snoozed' }
      if (b.action === 'wake') for (const id of b.rootIds) { const t = S.threads.find((t) => t.rootId === id); if (t) t.status = 'needs_you' }
      if (b.action === 'undo') for (const id of b.rootIds) { const t = S.threads.find((t) => t.rootId === id); if (t && t.status !== 'needs_you') t.status = 'needs_you'; else refused.push(id) }
      if (b.action === 'accept') for (const i of b.items) { const t = S.threads.find((t) => t.rootId === i.rootId); if (t?.proposal?.id === i.proposalId && !t.proposal.stale) t.status = 'settled'; else refused.push(i.rootId) }
      S.revision++
      return json(res, 200, { revision: S.revision, refused })
    }
    if (path === '/api/auth/device') {
      rec()
      const b = JSON.parse(body.toString() || '{}')
      if (b.action === 'start') { const deviceCode = 'dc-' + S.pairings.size; const userCode = 'WXYZ' + String(1000 + S.pairings.size); S.pairings.set(deviceCode, { userCode, label: b.label, approved: false }); S.pendingPair[userCode] = { label: b.label, expiresAt: hoursAgo(-1) }; return json(res, 200, { userCode, deviceCode, expiresAt: hoursAgo(-1) }) }
      if (b.action === 'poll') {
        const p = S.pairings.get(b.deviceCode)
        if (!p) return json(res, 200, { status: 'expired' })
        if (!p.approved) return json(res, 200, { status: 'pending' })
        const token = 'tok-' + sha256hex(Buffer.from(b.deviceCode)).slice(0, 16)
        S.deviceTokens.set(token, { id: p.id, scope: p.scope, label: p.label })
        return json(res, 200, { status: 'approved', token, scope: p.scope, label: p.label })
      }
    }
    if (path === '/api/auth/devices') {
      const r = checkNip98(req, body, { windowSecs: 60 })
      rec({ nip98: r.ok ? 'ok' : r.why, body: body.toString() })
      if (!r.ok) return json(res, 401, { error: r.why })
      const b = JSON.parse(body.toString())
      if (b.action === 'approve') {
        const p = S.pendingPair[b.userCode]; if (!p) return json(res, 404, { error: 'No such pairing code.' })
        const id = 'dev-' + (S.devices.length + 1)
        for (const pr of S.pairings.values()) if (pr.userCode === b.userCode) { pr.approved = true; pr.scope = b.scope; pr.id = id }
        S.devices.push({ id, label: p.label, scope: b.scope, createdAt: new Date().toISOString() })
        delete S.pendingPair[b.userCode]
        return json(res, 200, { approved: true, label: p.label })
      }
      if (b.action === 'revoke') { const before = S.devices.length; S.devices = S.devices.filter((d) => d.id !== b.id); for (const [token, d] of S.deviceTokens) if (d.id === b.id) S.deviceTokens.delete(token); return json(res, 200, { revoked: S.devices.length < before }) }
    }

    // ---- relay ----
    if (path === '/events') {
      const r = checkNip98(req, body, { windowSecs: 900 })
      rec({ nip98: r.ok ? 'ok' : r.why })
      if (!r.ok) return json(res, 401, { error: r.why })
      let ev
      try { ev = JSON.parse(body.toString()) } catch { return json(res, 400, { error: 'bad json' }) }
      if (!verifyEvent(ev)) return json(res, 200, { accepted: false, event_id: ev.id, message: 'invalid: bad signature' })
      if (ev.pubkey !== OWNER) return json(res, 200, { accepted: false, event_id: ev.id, message: 'blocked: not a member' })
      if (Math.abs(Math.floor(now() / 1000) - ev.created_at) > 900) return json(res, 200, { accepted: false, event_id: ev.id, message: 'invalid: created_at too far from now' })
      const tag = (n) => ev.tags.find((t) => t[0] === n)
      if (S.relayEvents.some((e) => e.id === ev.id)) return json(res, 200, { accepted: false, event_id: ev.id, message: 'duplicate: already have this event' })
      if (ev.kind === 9007) {
        const h = tag('h')[1]
        if (S.channels.some((c) => c.channelId === h)) return json(res, 200, { accepted: false, event_id: ev.id, message: 'duplicate: channel already exists' })
        S.channels.push({ channelId: h, channelName: tag('name')[1], channelType: 'stream', status: 'settled', lastAt: new Date().toISOString(), counts: { needs_you: 0, in_flight: 0, snoozed: 0, settled: 0 } })
        S.members[h] = [{ pubkey: OWNER, role: 'owner', label: 'Owner', joinedAt: '' }]
      } else if (ev.kind === 9000) {
        const h = tag('h')[1]; const p = tag('p')[1]
        S.members[h]?.push({ pubkey: p, role: 'bot', label: p === AGENT_A ? 'Alpha Bee' : 'Beta Bee', joinedAt: '' })
      } else if (ev.kind === 9) {
        const h = tag('h')[1]; const e = ev.tags.find((t) => t[0] === 'e' && t[3] === 'reply')
        const out = { id: ev.id, pubkey: ev.pubkey, label: 'Owner', createdAt: new Date(ev.created_at * 1000).toISOString(), content: ev.content, mentionsOwner: false }
        if (e) {
          (S.events[e[1]] ??= []).push(out)
          const t = S.threads.find((t) => t.rootId === e[1]); if (t) { t.lastId = ev.id; t.lastAt = out.createdAt; t.count++ }
        } else {
          S.events[ev.id] = [out]
          const ch = S.channels.find((c) => c.channelId === h)
          S.threads.push({ rootId: ev.id, channelId: h, channelName: ch?.channelName ?? '?', channelType: 'stream', rootAt: out.createdAt, rootSnippet: ev.content.slice(0, 60), lastId: ev.id, lastAt: out.createdAt, lastLabel: 'Owner', lastSnippet: ev.content.slice(0, 60), status: 'in_flight', count: 1 })
        }
      }
      S.relayEvents.push(ev)
      if (S.loseNextReceipt) { S.loseNextReceipt = false; return req.socket.destroy() } // stored, but the receipt is lost
      return json(res, 200, { accepted: true, event_id: ev.id, message: '' })
    }
    if (path === '/query') {
      const r = checkNip98(req, body, { windowSecs: 900 })
      rec({ nip98: r.ok ? 'ok' : r.why, query: body.toString() })
      if (!r.ok) return json(res, 401, { error: r.why })
      const [filter] = JSON.parse(body.toString())
      return json(res, 200, S.relayEvents.filter((e) => (!filter.ids || filter.ids.includes(e.id)) && (!filter.authors || filter.authors.includes(e.pubkey)) && (!filter.kinds || filter.kinds.includes(e.kind))).slice(0, filter.limit ?? 100))
    }
  }
  return json(res, req.method === 'GET' ? 404 : 405, { error: 'not found' })
}

const request = (req, res) => handle(req, res).catch((error) => {
  console.error(error)
  json(res, 500, { error: String(error) })
})
const server = process.env.HIVE_MOCK_TLS_CERT
  ? https.createServer({
      cert: readFileSync(process.env.HIVE_MOCK_TLS_CERT),
      key: readFileSync(process.env.HIVE_MOCK_TLS_KEY),
    }, request)
  : http.createServer(request)
server.listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port, ownerPubkey: OWNER, ownerNsec: OWNER_NSEC })))
