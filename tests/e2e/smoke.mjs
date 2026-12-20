// End-to-end smoke test: the real Tauri binary (WebKitGTK) driven over WebDriver
// via tauri-driver, talking to tests/mock-hive-api/server.mjs, with the key
// stored in a real Secret Service (gnome-keyring in a private D-Bus session).
//
// Run with tests/e2e/run.sh. Writes screenshots to $E2E_SHOTS (default docs/screenshots).
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { generateSecretKey, nip19 } from 'nostr-tools'

const BIN = process.env.HIVE_BIN ?? 'src-tauri/target/release/hive-linux'
const SHOTS = process.env.E2E_SHOTS ?? 'docs/screenshots'
mkdirSync(SHOTS, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const results = []

function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  -> ${detail}`}`)
  if (!ok) failures++
}

// ---- processes ----
const children = []
function start(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts })
  children.push(p)
  p.stdout.on('data', (d) => process.env.E2E_VERBOSE && process.stdout.write(`[${cmd}] ${d}`))
  p.stderr.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(`[${cmd}] ${d}`))
  return p
}
const cleanup = () => children.forEach((c) => { try { c.kill('SIGTERM') } catch {} })
process.on('exit', cleanup)

async function startMock() {
  const p = start('node', ['tests/mock-hive-api/server.mjs'])
  const info = await new Promise((resolve, reject) => {
    p.stdout.once('data', (d) => resolve(JSON.parse(String(d).split('\n')[0])))
    p.once('exit', () => reject(new Error('mock exited')))
  })
  return info
}

// ---- tiny W3C WebDriver client ----
const DRIVER = 'http://127.0.0.1:4444'
let sid = ''
async function wd(method, path, body) {
  const res = await fetch(`${DRIVER}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json()
  if (json.value?.error) throw new Error(`${json.value.error}: ${json.value.message}`)
  return json.value
}
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'
const find = async (css) => (await wd('POST', `/session/${sid}/element`, { using: 'css selector', value: css }))[ELEMENT]
const findAll = async (css) => (await wd('POST', `/session/${sid}/elements`, { using: 'css selector', value: css })).map((e) => e[ELEMENT])
const exec = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args })
const elText = (id) => wd('GET', `/session/${sid}/element/${id}/text`)

async function waitFor(fn, what, ms = 15000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timeout waiting for ${what}${last ? ` (${last.message})` : ''}`)
}
const exists = (css) => exec('return !!document.querySelector(arguments[0])', [css])
const waitSel = (css, ms) => waitFor(() => exists(css), css, ms)
const bodyText = () => exec('return document.body.innerText')
const waitText = (needle, ms) => waitFor(async () => (await bodyText()).includes(needle), `text "${needle}"`, ms)
async function click(css) { await waitSel(css); await exec('document.querySelector(arguments[0]).scrollIntoView({block:"center"})', [css]); const id = await find(css); await wd('POST', `/session/${sid}/element/${id}/click`, {}) }
async function clickText(tag, text) {
  const ok = await waitFor(() => exec(`const el=[...document.querySelectorAll(arguments[0])].find(e=>e.innerText.trim().startsWith(arguments[1])); if(!el || el.disabled) return false; el.scrollIntoView({block:"center"}); el.click(); return true`, [tag, text]), `${tag} "${text}"`)
  return ok
}
async function type(css, text) { await waitSel(css); const id = await find(css); await wd('POST', `/session/${sid}/element/${id}/clear`, {}); await wd('POST', `/session/${sid}/element/${id}/value`, { text }) }
async function key(k) {
  await wd('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'kbd', actions: [{ type: 'keyDown', value: k }, { type: 'keyUp', value: k }] }] })
}
async function shot(name) {
  const b64 = await wd('GET', `/session/${sid}/screenshot`)
  writeFileSync(join(SHOTS, name + '.png'), Buffer.from(b64, 'base64'))
}
const devCalls = (st) => st.log.filter((l) => l.path.startsWith('/api/auth/devices') && 'nip98' in l)
const mockOrigin = (port) => (process.env.HIVE_MOCK_TLS_CERT ? 'https://' : 'http://') + '127.0.0.1:' + port
const mockState = async (port) => (await fetch(mockOrigin(port) + '/__test/state')).json()

async function main() {
  const mock = await startMock()
  const base = mockOrigin(mock.port)
  const cfg = mkdtempSync(join(tmpdir(), 'hive-cfg-'))
  const data = mkdtempSync(join(tmpdir(), 'hive-data-'))
  process.env.HIVE_CONFIG_DIR = cfg
  process.env.HIVE_DATA_DIR = data

  const driver = start('tauri-driver', ['--native-driver', '/usr/bin/WebKitWebDriver'], { env: process.env })
  await waitFor(async () => (await fetch(`${DRIVER}/status`)).ok, 'tauri-driver')
  const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: resolve(BIN) }, browserName: 'wry' } } })
  sid = session.sessionId ?? session.capabilities?.sessionId
  if (!sid) throw new Error('no session: ' + JSON.stringify(session))

  // ---- first run: empty server -> Settings ----
  await waitText('Settings')
  check('first run opens Settings (no default server)', (await bodyText()).includes('Hive backend address'))
  await shot('01-first-run-settings')
  await type('[data-testid=server-url]', 'not a url')
  await click('[data-testid=save-server]')
  await waitText('Enter an HTTPS server address')
  check('invalid server address is rejected', true)
  await type('[data-testid=server-url]', base + '/')
  await click('[data-testid=save-server]')
  await waitText('Saved.')
  check('server address saved (trailing slash normalised)', JSON.parse(readFileSync(join(cfg, 'config.json'), 'utf8')).serverUrl === base)

  // ---- home ----
  await clickText('button', '← Back')
  await waitSel('.project .head')
  const columns = await exec('return [...document.querySelectorAll(".project")].map(p=>p.getAttribute("aria-label"))')
  check('projects with something open are columns on home', ['#buzz-ui', '#hive-desktop', '#old-stuff'].every((n) => columns.includes(n)) && columns.length === 3, JSON.stringify(columns))
  const inkOf = (text) => exec('const c=[...document.querySelectorAll(".thread-card")].find(c=>c.closest(".project").getAttribute("aria-label")===arguments[0]);return getComputedStyle(c.querySelector(".status")).color', [text])
  check('fresh needs-you thread is red', (await inkOf('#buzz-ui')) === 'rgb(243, 139, 168)', await inkOf('#buzz-ui'))
  check('waiting thread is blue', (await inkOf('#hive-desktop')) === 'rgb(137, 180, 250)', await inkOf('#hive-desktop'))
  check('old untagged thread needs attention: red', (await inkOf('#old-stuff')) === 'rgb(243, 139, 168)', await inkOf('#old-stuff'))
  await click('[data-testid=all-projects]')
  await waitSel('.project-row')
  const rows = await exec('return [...document.querySelectorAll(".project-row")].map(r=>r.getAttribute("aria-label")).filter(Boolean)')
  check('All projects lists every project, quiet ones too', rows.length === 5 && rows.some((r) => r.startsWith('#docs, Quiet')) && rows.some((r) => r.startsWith('@bee, Quiet')), JSON.stringify(rows))
  await shot('03-all-projects')
  await key('\uE00C')
  await waitSel('.project')
  const counts = await exec('return Object.fromEntries([...document.querySelectorAll("[data-testid^=count-]")].map(e=>[e.dataset.testid.slice(6), e.querySelector("b").innerText]))')
  check('counts row shows nonzero counts', counts.needsYou === '3' && counts.decisions === '1' && counts.waiting === '1' && counts.suggestions === '2' && counts.done === undefined, JSON.stringify(counts))
  await waitSel('[data-testid=gx10][aria-valuenow="71.2"][aria-valuetext="71%"]')
  check('GPU meter reports the expected value', true)
  check('quota chips are not on Home', !(await exists('[data-testid^=quota-]')))
  await shot('03-home')

  // ---- settings: signing identity ----
  await click('button[aria-label=Settings]')
  await waitText('API 0.9.0')
  check('Settings shows the app and backend versions', /Build \S+ \(v[^)]+\) · API 0\.9\.0/.test(await bodyText()))
  await waitFor(async () => (await exists('[data-testid=quota-claude-code]')), 'quota chip')
  check('Settings lists quota chips for Claude / Codex / Cursor', (await bodyText()).includes('Claude') && (await bodyText()).includes('Codex') && (await bodyText()).includes('Cursor'))
  await click('[data-testid=quota-claude-code]')
  await waitText('Quota exhausted')
  check('quota modal shows an exhausted weekly window', (await bodyText()).includes('1wk window'))
  await shot('02-settings-quota')
  await key('') // Escape
  await waitFor(async () => !(await exists('.backdrop')), 'modal closed')
  check('Esc closes the modal', true)
  await waitSel('[data-testid=nsec]')
  const wrong = nip19.nsecEncode(generateSecretKey())
  await type('[data-testid=nsec]', wrong)
  await click('[data-testid=save-key]')
  await waitFor(async () => (await exec('return document.querySelector("[data-testid=signing-msg]")?.innerText ?? ""')).length > 0, 'signing message')
  const wrongMsg = await exec('return document.querySelector("[data-testid=signing-msg]").innerText')
  check('a key for a different identity is refused', /different identity/.test(wrongMsg), wrongMsg)
  check('the key field is cleared after submit', (await exec('return document.querySelector("[data-testid=nsec]").value')) === '')
  await type('[data-testid=nsec]', mock.ownerNsec)
  await click('[data-testid=save-key]')
  await waitText('Signing identity saved')
  check('owner key is validated and saved to the Secret Service', (await exec('return document.querySelector("[data-testid=signing-status]").innerText')).startsWith('Saved for f9308a019258'))
  const leak = await exec('return [document.documentElement.outerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.cookie].join("|")')
  check('the nsec is not left anywhere in the webview (DOM, storage, cookies)', !leak.includes(mock.ownerNsec) && !leak.includes('nsec1qqqq'))
  const files = [...readdirSync(cfg), ...readdirSync(data)].map((f) => f)
  const disk = [...readdirSync(cfg).map((f) => readFileSync(join(cfg, f), 'utf8')), ...readdirSync(data).map((f) => readFileSync(join(data, f), 'utf8'))].join('\n')
  check('the nsec is not in the config or data files', !disk.includes(mock.ownerNsec) && !disk.includes('0'.repeat(30) + '3') && files.length >= 1)
  await shot('04-settings')

  // ---- owner device management ----
  await type('input[placeholder^="Pairing code"]', 'abcd-1234')
  await clickText('button', 'Check pairing code')
  await waitText('Approve Kitchen TV?')
  await clickText('button', 'Approve device')
  await waitText('Approved Kitchen TV.')
  await clickText('button', 'Show paired devices')
  await waitText('Living room TV · view')
  await clickText('button', 'Revoke')
  await clickText('button', 'Revoke access')
  await waitText('Device access revoked.')
  let st = await mockState(mock.port)
  check('pairing approve + list + revoke use verified owner NIP-98', devCalls(st).length >= 4 && devCalls(st).every((l) => l.nip98 === 'ok'))
  check('no cookies or device token accompanied owner calls', devCalls(st).every((l) => l.auth === 'Nostr'))
  await key('')
  await waitSel('.project .head')

  // ---- thread reading + Settle rule ----
  // Read up to the first message, so the thread opens below it with newer ones left.
  await exec(`localStorage.setItem('hive.lastRead.${'1'.repeat(64)}', 'e1')`)
  await clickText('.project[aria-label="#buzz-ui"] .head', '')
  await waitText('Long thread to read')
  await clickText('.thread-card .name', 'Long thread')
  await waitSel('[data-testid=messages] [data-event]')
  await waitSel('[data-testid=settle]')
  await waitFor(async () => (await exec('return document.querySelector("[data-testid=settle]").innerText')).includes('newer below'), 'newer-below hint')
  const hint = await exec('return document.querySelector("[data-testid=settle]").innerText')
  check('Settle is disabled with "N newer below" before the end is read', /\d+ newer below/.test(hint) && (await exec('return document.querySelector("[data-testid=settle]").disabled')), hint)
  await shot('05-thread-unread')
  await key('e')
  await sleep(500)
  st = await mockState(mock.port)
  check('pressing e while disabled does not settle', st.threads.find((t) => t.rootId === '1'.repeat(64)).status === 'needs_you')
  // images load via hive-api media with owner NIP-98
  await waitFor(() => exists('.shots img'), 'screenshot image', 20000)
  check('screenshots render (fetched by Rust through /api/triage/media)', true)
  st = await mockState(mock.port)
  const mediaCalls = st.log.filter((l) => l.path.startsWith('/api/triage/media') && 'nip98' in l)
  check('media requests carry a verified owner NIP-98 and the root', mediaCalls.length > 0 && mediaCalls.every((l) => l.nip98 === 'ok' && l.query.root === '1'.repeat(64)))
  // A Drive video plays in place; a Drive link Hive can't see stays a plain link.
  await waitSel('[data-testid=drive-video-play]', 20000)
  check('one Drive video card: the unshared link renders no card', (await exec('return document.querySelectorAll(".drive-video").length')) === 1)
  await click('[data-testid=drive-video-play]')
  const videoState = 'const f=document.querySelector(".drive-video"); const v=f && f.querySelector("video"); return f && (f.dataset.error || (v && (v.readyState >= 2 && v.currentTime > 0 ? "playing" : false)))'
  await waitFor(() => exec('return !!document.querySelector("[data-testid=drive-video-player], .drive-video[data-error]")'), 'Drive video player', 20000)
  await exec('const v=document.querySelector("[data-testid=drive-video-player]"); if (v) { v.muted=true; v.play().catch(()=>{}) }')
  const playback = await waitFor(() => exec(videoState), 'Drive video playback', 20000).catch((e) => e.message)
  if (process.env.HIVE_VIDEO_DEBUG) console.log('video debug:', await exec('const v=document.querySelector(".drive-video video"); return JSON.stringify({ network: v && v.networkState, ready: v && v.readyState, canMp4: document.createElement("video").canPlayType("video/mp4; codecs=\\"avc1.42E01E, mp4a.40.2\\""), canWebm: document.createElement("video").canPlayType("video/webm") })'))
  st = await mockState(mock.port)
  check('the Drive video plays through the hivevideo scheme', playback === 'playing', `${playback}; src=${await exec('const v=document.querySelector(".drive-video video"); return v ? v.src : "none"')}; stream=${JSON.stringify(st.log.filter((l) => l.path.includes('/drive')).map((l) => [l.path.slice(0, 40), l.range, l.nip98]))}`)
  await shot('06-drive-video')
  await exec('const v=document.querySelector("[data-testid=drive-video-player]"); if (v) v.pause()')
  st = await mockState(mock.port)
  const driveCalls = st.log.filter((l) => /^\/api\/triage\/drive(\/poster)?\?/.test(l.path) && "nip98" in l)
  check('Drive lookups carry a verified owner NIP-98 and the root', driveCalls.length >= 2 && driveCalls.every((l) => l.nip98 === 'ok' && l.query.root === '1'.repeat(64)))
  const streamCalls = st.log.filter((l) => l.path.startsWith('/api/triage/drive/stream/'))
  check('the stream is fetched by Rust in bounded ranges, without credentials', streamCalls.length > 0 && streamCalls.every((l) => /^bytes=\d*-\d+$/.test(l.range ?? '') && l.auth === null), JSON.stringify(streamCalls.map((l) => l.range)))
  await exec('const m=document.querySelector("[data-testid=messages]"); m.scrollTop=m.scrollHeight')
  await waitFor(async () => !(await exec('return document.querySelector("[data-testid=settle]").disabled')), 'settle enabled')
  check('Settle enables once the newest message is scrolled into view', true)
  await shot('06-thread-read')
  await key('e')
  await waitFor(async () => (await mockState(mock.port)).threads.find((t) => t.rootId === '1'.repeat(64)).status === 'settled', 'settled on server')
  st = await mockState(mock.port)
  const settleCall = st.log.find((l) => l.path === '/api/triage' && l.body?.includes('"settle"'))
  const body = JSON.parse(settleCall.body)
  check('Settle posts upTo the last loaded event, signed by the owner (NIP-98)', body.items[0].upTo === 'e12' && settleCall.auth === 'Nostr' && settleCall.auth_result === 'owner', settleCall.body)
  await waitText('Should we ship')
  check('after Settle the next needs-you thread opens (asks first)', true)

  // ---- reply with agent tile ----
  const alpha = `[data-testid=recipient-${'a1'.repeat(32)}]`, beta = `[data-testid=recipient-${'b2'.repeat(32)}]`
  await waitSel(`${alpha}[data-quota=blocked]`)
  check('a blocked pool shows a red ring with when it is back', /Claude: out of quota, back in 3d/.test(await exec('return document.querySelector(arguments[0]).getAttribute("aria-label")', [alpha])))
  await waitSel(`${beta}[data-quota=used]`)
  check('an idle agent ring shows its pool used', /Codex: 12% used/.test(await exec('return document.querySelector(arguments[0]).getAttribute("aria-label")', [beta])))
  check('an idle agent ring has a white pace tick', await exec('return !!document.querySelector(arguments[0] + " [data-testid=pace-tick]")', [beta]))
  await shot('05-agent-tile-rings')
  await click(`[data-testid=recipient-${'a1'.repeat(32)}]`)
  await waitSel('[data-testid=composer-text]')
  const prefilled = await waitFor(() => exec('return document.querySelector("[data-testid=composer-text]").value'), 'mention inserted').catch(() => '')
  check('picking an agent tile inserts an @mention', prefilled === '@Alpha Bee ', prefilled)
  await click(`[role=dialog] [data-testid=recipient-${'b2'.repeat(32)}]`)
  await click(`[role=dialog] [data-testid=recipient-${'b2'.repeat(32)}]`) // select then deselect Beta: no p tag for Beta
  // WebDriver sendKeys drops astral characters, so set the value and fire input like a paste would.
  await exec('const t=document.querySelector("[data-testid=composer-text]"); t.value=arguments[0]; t.dispatchEvent(new Event("input",{bubbles:true}))', ['@Alpha Bee ship it \u{1F41D}\u2028ok'])
  await shot('07-composer')
  // a retry after a lost receipt must not duplicate
  await fetch(`${base}/__test/lose-next-receipt`, { method: 'POST' })
  await click('[data-testid=send]')
  await waitText('Confirmation is pending')
  check('lost receipt keeps the draft and shows pending state', (await bodyText()).includes('Retry Send'))
  await click('[data-testid=send]')
  await waitFor(async () => !(await exists('.backdrop')), 'composer closed after retry', 20000)
  st = await mockState(mock.port)
  const kind9 = st.relayEvents.filter((e) => e.kind === 9)
  check('exactly one kind 9 reached the relay after the retry', kind9.length === 1, String(kind9.length))
  const ev = kind9[0]
  check('reply tags: h, p (selected agent), e reply root', ev.tags.some((t) => t[0] === 'h' && t[1] === '11111111-1111-4111-8111-111111111111') && ev.tags.some((t) => t[0] === 'p' && t[1] === 'a1'.repeat(32)) && ev.tags.some((t) => t[0] === 'e' && t[1] === '2'.repeat(64) && t[3] === 'reply'), JSON.stringify(ev.tags))
  check('content survives with emoji and U+2028', ev.content === '@Alpha Bee ship it \u{1F41D}\u2028ok', JSON.stringify(ev.content))
  check('relay writes carry verified NIP-98 (payload hash over exact bytes)', st.log.filter((l) => l.path === '/events' && 'nip98' in l).length >= 2 && st.log.filter((l) => l.path === '/events' && 'nip98' in l).every((l) => l.nip98 === 'ok'))
  check('Beta (deselected) is not tagged', !ev.tags.some((t) => t[0] === 'p' && t[1] === 'b2'.repeat(32)))

  // ---- keyboard: back / next ----
  await key('')
  await waitSel('.project .head')
  check('Esc goes back to Home', (await bodyText()).includes('New Thread'))
  await key('n')
  await waitSel('[data-testid=deck-card]')
  check('n opens the review deck from Home', true)
  await key('\uE007')
  await waitSel('[data-testid=messages]')
  check('Enter opens the thread from the deck', true)
  await key('\uE00C')
  await waitSel('[data-testid=deck-card]')
  check('Back returns to the same deck', true)
  await key('\uE00C')
  await waitSel('.project .head')

  // ---- accept a suggested settlement (owner-only, NIP-98) ----
  await clickText('.project[aria-label="#hive-desktop"] .head', '')
  await clickText('.thread-card .name', 'Suggested close')
  await waitText('Fizz suggests settle: finished')
  await waitFor(async () => !(await exec('return [...document.querySelectorAll("button")].find(b=>b.innerText.startsWith("Accept suggested")).disabled')), 'accept enabled')
  await clickText('button', 'Accept suggested settlement')
  await waitFor(async () => (await mockState(mock.port)).threads.find((t) => t.rootId === '5'.repeat(64)).status === 'settled', 'suggestion accepted on server')
  st = await mockState(mock.port)
  const acceptCall = st.log.find((l) => l.path === '/api/triage' && l.body?.includes('"accept"'))
  check('Accept suggested settlement posts root + proposal id as the owner (NIP-98)', acceptCall.auth === 'Nostr' && acceptCall.auth_result === 'owner' && JSON.parse(acceptCall.body).items[0].proposalId === 'prop-5', acceptCall.body)
  await key('\uE00C')
  await key('\uE00C')
  await waitSel('.project .head')

  // ---- New Thread from Home (choose project) ----
  await clickText('button', 'New Thread')
  await waitText('Choose a Project')
  await click('[data-testid=choose-22222222-2222-4222-8222-222222222222]')
  await waitSel('[data-testid=composer-text]')
  await type('[data-testid=composer-text]', 'A brand new thread')
  // No recipient yet, so Enter is a new line; Shift-Enter is always a new line; then Enter sends.
  await key('\uE007')
  await click(`[data-testid=recipient-${'a1'.repeat(32)}]`)
  await exec('const t=document.querySelector("[data-testid=composer-text]"); t.focus(); t.setSelectionRange(t.value.length, t.value.length)')
  await wd('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'kbd', actions: [{ type: 'keyDown', value: '\uE008' }, { type: 'keyDown', value: '\uE007' }, { type: 'keyUp', value: '\uE007' }, { type: 'keyUp', value: '\uE008' }] }] })
  const beforeEnter = await exec('return document.querySelector("[data-testid=composer-text]").value')
  check('Enter without a recipient and Shift-Enter both add a new line', (beforeEnter.match(/\n/g) ?? []).length === 2, JSON.stringify(beforeEnter))
  await exec('const t=document.querySelector("[data-testid=composer-text]"); t.focus(); t.setSelectionRange(t.value.length, t.value.length)')
  await key('\uE007')
  await waitFor(async () => !(await exists('.backdrop')), 'new-thread composer closed by Enter', 20000)
  st = await mockState(mock.port)
  const fresh = st.relayEvents.filter((e) => e.kind === 9 && e.content.includes('brand new'))
  check('New Thread sends kind 9 with h and p and no reply tag', fresh.length === 1 && fresh[0].tags.every((t) => t[0] !== 'e') && fresh[0].tags.some((t) => t[0] === 'p'))
  check('Enter sent the text without adding a new line', fresh[0]?.content === beforeEnter, JSON.stringify(fresh[0]?.content))

  // ---- New Project ----
  await clickText('button', 'New Thread')
  await clickText('button', 'New Project')
  await type('[data-testid=project-name]', 'Linux Hive')
  await click(`[data-testid=agent-${'a1'.repeat(32)}]`)
  await shot('08-new-project')
  await click('[data-testid=create-project]')
  await waitSel('[data-testid=project-done]', 20000)
  st = await mockState(mock.port)
  const k9007 = st.relayEvents.filter((e) => e.kind === 9007)
  const k9000 = st.relayEvents.filter((e) => e.kind === 9000)
  check('New Project publishes kind 9007 (one h tag, name, stream, private) then 9000 per agent', k9007.length === 1 && k9007[0].tags.filter((t) => t[0] === 'h').length === 1 && k9007[0].tags.some((t) => t[0] === 'name' && t[1] === 'Linux Hive') && k9007[0].tags.some((t) => t[0] === 'visibility' && t[1] === 'private') && k9000.length === 1)
  await click('[data-testid=first-thread]')
  await waitSel('[data-testid=composer-text]')
  await shot('09-first-thread')
  await key('')
  // Nothing is open in it yet, so it is under All projects rather than a column.
  await waitFor(async () => {
    if (await exists('[data-testid=all-projects]')) await exec('document.querySelector("[data-testid=all-projects]").click()')
    return exec('return [...document.querySelectorAll(".project-row")].some(r=>r.innerText.includes("Linux Hive"))')
  }, 'new project in All projects')
  check('the new project appears in All projects after refresh', true)
  await clickText('button', '← Back')
  await waitSel('[data-testid=all-projects]')

  // ---- remove the signing identity ----
  await click('button[aria-label=Settings]')
  await clickText('button', 'Remove signing identity')
  await clickText('[role=alertdialog] button', 'Remove signing identity')
  await waitText('Signing identity removed')
  check('signing identity can be removed', (await exec('return document.querySelector("[data-testid=signing-status]").innerText')).includes('No signing identity'))

  await wd('DELETE', `/session/${sid}`)
}

try {
  await main()
} catch (e) {
  check('smoke test ran to completion', false, e.stack ?? String(e))
  try { await shot('failure') } catch {}
}
cleanup()
const passed = results.filter((r) => r.ok).length
console.log(`\n${passed}/${results.length} checks passed`)
process.exit(failures ? 1 : 0)
