// What Hive must never get wrong, in the browser build against the mock server:
// signing in, pairing, sending, threads, mentions, and a network that drops.
//
//   npm run build:web && node tests/e2e/critical-browser.mjs [words from a name, or a part like 1/2]
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { finalizeEvent, nip19 } from 'nostr-tools'
import { delay, openChrome } from './chrome-page.mjs'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const ALPHA = 'a1'.repeat(32), BETA = 'b2'.repeat(32)
const ASK = '2'.repeat(64), WORKING = '3'.repeat(64)

const mock = spawn('node', ['tests/mock-hive-api/server.mjs'],
  { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HIVE_MOCK_WEB_DIR: 'dist-web', HIVE_MOCK_REQUIRE_AUTH: '1' } })
const { port, ownerNsec } = await new Promise((resolve, reject) => {
  mock.stdout.once('data', line => resolve(JSON.parse(line)))
  mock.once('exit', code => reject(new Error('mock server exited: ' + code)))
})
const key = nip19.decode(ownerNsec).data
const server = `http://127.0.0.1:${port}`
const home = `http://localhost:${port}/hive/`

const control = async (name, body) => (await fetch(`${server}/__test/${name}`, { method: 'POST', body: JSON.stringify(body ?? {}) })).json()
const offline = on => control('offline', { on })
const agentSays = (content, over = {}) => control('agent-says', { content, ...over })
const state = async () => (await fetch(`${server}/__test/state`)).json()
const sent = async () => (await state()).relayEvents.filter(e => e.kind === 9)

/** One owner request signed with NIP-98, as another Hive app would send it. */
async function asOwner(path, data) {
  const url = server + path, body = JSON.stringify(data)
  const event = finalizeEvent({ kind: 27235, created_at: Math.floor(Date.now() / 1000), content: '',
    tags: [['u', url], ['method', 'POST'], ['payload', createHash('sha256').update(body).digest('hex')], ['nonce', String(Math.random())]] }, key)
  const reply = await fetch(url, { method: 'POST', body, headers: { authorization: 'Nostr ' + Buffer.from(JSON.stringify(event)).toString('base64') } })
  assert.equal(reply.status, 200)
  return reply.json()
}

let page
const inbox = () => page.present(`[data-testid=thread-${ASK}]`)
const inComposer = recipient => `.backdrop [data-testid=recipient-${recipient}]`
const message = id => `[data-testid=messages] [data-event="${id}"]`
async function signIn() {
  await page.go(home)
  await page.click('[data-testid=sign-in]')
  await page.text('Signed in as')
  await page.clickText('← Back')
  await inbox()
  await settled()
}
/** Up to date and waiting for the next change, as Hive is most of the time. */
async function settled() {
  for (let n = 0; n < 100; n++, await delay(100)) if ((await state()).watching === 1) return
  throw new Error('Hive never asked the server for changes')
}
/** What Hive does when its window is shown again: read everything now. */
const shownAgain = () => page.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`)
async function openThread(root) {
  await page.evaluate(`location.hash = '#thread=${root}'`)
  await page.present(message(root))
}
async function replyTo(recipient, words) {
  await page.click(`[data-testid=recipient-${recipient}]`)
  await page.until(`document.querySelector('[data-testid=composer-text]')?.value.endsWith(' ')`, 'the mention')
  await page.type(words)
}

const checks = {
  async 'a new thread names its recipients and belongs to no other thread'() {
    await signIn()
    await page.clickText('New Thread')
    await page.click(`[data-testid=choose-${PROJECT}]`)
    await page.click(inComposer(ALPHA))
    await page.click(inComposer(BETA))
    await page.type('please compare notes')
    await page.click('[data-testid=send]')
    await page.until(`!document.querySelector('.backdrop')`, 'the composer to close')
    const [event, ...more] = await sent()
    assert.equal(more.length, 0)
    assert.equal(event.content, '@Alpha Bee @Beta Bee please compare notes')
    assert.deepEqual(event.tags, [['h', PROJECT], ['p', ALPHA], ['p', BETA]])
    await page.present(`[data-testid=thread-${event.id}]`)
  },

  async 'a reply shows at once in the open thread, and a mention of the owner stands out'() {
    await signIn()
    await openThread(WORKING)
    const plain = await agentSays('Halfway there', { rootId: WORKING })
    await page.present(message(plain.eventId))
    const asks = await agentSays('@Owner which colour?', { rootId: WORKING, mentionsOwner: true, reportKind: 'question' })
    await page.present(message(asks.eventId))
    assert.equal(await page.evaluate(`document.querySelector('${message(plain.eventId)}').classList.contains('owner-mention')`), false)
    assert.equal(await page.evaluate(`document.querySelector('${message(asks.eventId)}').classList.contains('owner-mention')`), true)
    await page.until(`document.querySelector('[data-testid=thread-state], .actions .muted')?.innerText.startsWith('Needs you')`, 'the thread to need the owner')
  },

  async 'a mention in another thread counts on Home and never moves the open thread'() {
    await signIn()
    const count = `Number(document.querySelector('[data-testid=count-needsYou] b').innerText)`
    const before = await page.evaluate(count)
    await openThread(ASK)
    const other = await agentSays('@Owner please look', { mentionsOwner: true })
    await delay(500)
    assert.equal(await page.evaluate('location.hash'), `#thread=${ASK}`)
    assert.equal(await page.evaluate(`!!document.querySelector('${message(other.eventId)}')`), false)
    await page.clickText('← Back')
    await page.present(`[data-testid=thread-${other.rootId}]`)
    await page.until(`${count} === ${before + 1}`, 'one more needing the owner')
  },

  async 'a reply goes to the thread it was written in'() {
    await signIn()
    await openThread(WORKING)
    await replyTo(ALPHA, 'keep going')
    // The inbox reorders underneath while the owner is writing.
    await agentSays('@Owner something newer', { mentionsOwner: true })
    await delay(300)
    await page.click('[data-testid=send]')
    await page.until(`!document.querySelector('.backdrop')`, 'the composer to close')
    const [event] = await sent()
    assert.deepEqual(event.tags, [['h', '22222222-2222-4222-8222-222222222222'], ['p', ALPHA], ['e', WORKING, '', 'reply']])
    await page.present(message(event.id))
  },

  async 'what arrived while offline shows soon after the network returns, and the error goes'() {
    await signIn()
    await openThread(WORKING)
    await offline(true)
    await shownAgain()
    await page.clickText('← Back')
    await page.text("couldn't reach the server")
    const missed = await agentSays('@Owner you were away', { mentionsOwner: true })
    await offline(false)
    await page.present(`[data-testid=thread-${missed.rootId}]`, 12)
    await page.noText("couldn't reach the server", 12)
  },

  async 'a short drop with nothing new clears its error without waiting a minute'() {
    await signIn()
    await offline(true)
    await shownAgain()
    await page.text("couldn't reach the server")
    await offline(false)
    await page.noText("couldn't reach the server", 12)
  },

  async 'a thread opened offline loads once the network returns'() {
    await signIn()
    await offline(true)
    await page.evaluate(`location.hash = '#thread=${ASK}'`)
    await page.text("couldn't reach the server")
    await offline(false)
    await page.present(message(ASK), 12)
    await page.noText("couldn't reach the server", 12)
  },

  async 'a message written offline can be sent from the same window afterwards'() {
    await signIn()
    await openThread(WORKING)
    await offline(true)
    await page.clickText('Reply')
    await page.text("couldn't reach the server")
    await page.type('written on the train')
    await offline(false)
    await page.present(inComposer(ALPHA), 12)
    await page.click(inComposer(ALPHA))
    await page.click('[data-testid=send]')
    await page.until(`!document.querySelector('.backdrop')`, 'the composer to close')
    const events = await sent()
    assert.equal(events.length, 1)
    assert.match(events[0].content, /^written on the train @Alpha Bee/)
  },

  async 'a send that never left is kept, and Retry sends it once'() {
    await signIn()
    await openThread(WORKING)
    await replyTo(ALPHA, 'only once')
    await offline(true)
    await page.click('[data-testid=send]')
    await page.text("couldn't reach the server")
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=composer-text]').value`), '@Alpha Bee only once')
    assert.equal((await sent()).length, 0)
    await offline(false)
    await page.click('[data-testid=send]')
    await page.until(`!document.querySelector('.backdrop')`, 'the composer to close')
    assert.deepEqual((await sent()).map(e => e.content), ['@Alpha Bee only once'])
  },

  async 'an expired sign-in asks to sign in again and keeps the draft'() {
    await signIn()
    await openThread(WORKING)
    await replyTo(ALPHA, 'do not lose me')
    await delay(400) // the draft saves itself
    await control('expire-sessions')
    await page.click('[data-testid=send]')
    await page.present('.backdrop [role=alert], .backdrop .error')
    await shownAgain()
    await page.clickText('Close')
    await page.text('Not signed in.')
    await page.click('[data-testid=sign-in]')
    await page.text('Signed in as')
    await page.evaluate(`location.hash = '#thread=${WORKING}'`)
    await page.clickText('Reply')
    await page.until(`document.querySelector('[data-testid=composer-text]')?.value === '@Alpha Bee do not lose me'`, 'the draft')
  },

  async 'a device whose access is revoked can connect again'() {
    await page.removeExtension()
    await page.go(home)
    const pair = async () => {
      await page.clickText('Connect to Buzz')
      await page.present('.pair-code')
      const userCode = (await page.evaluate(`document.querySelector('.pair-code').innerText`)).replace('-', '')
      await asOwner('/api/auth/devices', { action: 'approve', userCode, scope: 'triage' })
      await page.text('view + settle/snooze')
    }
    await pair()
    await settled()
    const { devices } = await state()
    await asOwner('/api/auth/devices', { action: 'revoke', id: devices.at(-1).id })
    await shownAgain()
    await page.noText('view + settle/snooze')
    await pair()
    await page.clickText('← Back')
    await inbox()
  },

  async 'thread snooze menu dismisses on outside tap, cancels Set time, and clamps under 60s'() {
    await signIn()
    await openThread(ASK)
    // Open Snooze menu and verify tapping outside hits the dismiss backdrop and closes it.
    await page.click('[data-testid=snooze]')
    await page.present('.snooze-menu')
    await page.present('[data-testid=snooze-dismiss]')
    assert.equal(await page.evaluate(`(() => {
      const settle = document.querySelector('[data-testid=settle]').getBoundingClientRect()
      const hit = document.elementFromPoint(settle.left + settle.width / 2, settle.top + settle.height / 2)
      return hit?.dataset?.testid ?? null
    })()`), 'snooze-dismiss')
    assert.equal(await page.evaluate(`(() => {
      const item = document.querySelector('.snooze-menu [role=menuitem]').getBoundingClientRect()
      const hit = document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2)
      return !!hit?.closest('.snooze-menu')
    })()`), true)
    await page.click('[data-testid=snooze-dismiss]')
    await page.until(`!document.querySelector('.snooze-menu')`, 'snooze menu to close on outside tap')
    assert.equal((await state()).log.filter(r => r.path === '/api/triage').length, 0)

    // Open Set time… and cancel without snoozing.
    await page.click('[data-testid=snooze]')
    await page.clickText('Set time…')
    await page.present('[data-testid=snooze-time-picker]')
    await page.present('[data-testid=snooze-time-cancel]')
    await page.click('[data-testid=snooze-time-cancel]')
    await page.until(`!document.querySelector('.snooze-menu')`, 'snooze menu to close on Cancel')
    assert.equal((await state()).log.filter(r => r.path === '/api/triage').length, 0)

    // Empty value disables Snooze; a time under 60s ahead (in the past) stays enabled and clamps to now + 60s.
    await page.click('[data-testid=snooze]')
    await page.clickText('Set time…')
    await page.present('[data-testid=snooze-time-picker]')
    await page.evaluate(`{
      const input = document.querySelector('[data-testid=snooze-time-picker]')
      input.value = ''
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }`)
    await page.until(`document.querySelector('[data-testid=snooze-time-confirm]')?.disabled === true`, 'snooze confirm to disable when empty')
    const before = Date.now()
    await page.evaluate(`{
      const input = document.querySelector('[data-testid=snooze-time-picker]')
      const past = new Date(Date.now() - 120_000)
      const pad = n => String(n).padStart(2, '0')
      input.value = [past.getFullYear(), pad(past.getMonth() + 1), pad(past.getDate())].join('-') + 'T' + pad(past.getHours()) + ':' + pad(past.getMinutes())
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }`)
    await page.until(`document.querySelector('[data-testid=snooze-time-confirm]')?.disabled === false`, 'snooze confirm to enable for under-60s time')
    await page.click('[data-testid=snooze-time-confirm]')
    await page.until(`!document.querySelector('.snooze-menu')`, 'snooze menu to close after confirm')
    await page.present('[data-testid=undo-triage]')
    const writes = (await state()).log.filter(r => r.path === '/api/triage').map(r => JSON.parse(r.body))
    assert.equal(writes.length, 1)
    assert.equal(writes[0].action, 'snooze')
    assert.deepEqual(writes[0].rootIds, [ASK])
    const untilMs = Date.parse(writes[0].until)
    assert.ok(untilMs >= before + 59_000 && untilMs <= Date.now() + 65_000, `expected clamped ~now+60s, got ${writes[0].until}`)
  },
}

const only = process.argv[2]
const [part, parts] = /^(\d+)\/(\d+)$/.exec(only ?? '')?.slice(1).map(Number) ?? []
const chosen = Object.entries(checks).filter(([name], n) => parts ? n % parts === part - 1 : !only || name.includes(only))
const failures = []
try {
  for (const [name, check] of chosen) {
    await control('reset')
    page = await openChrome(key)
    try {
      await check()
      assert.deepEqual(page.problems, [], 'no page errors')
      console.log('ok', name)
    } catch (error) {
      failures.push(name)
      console.error('FAILED', name, '\n', error)
    } finally {
      await page.close()
    }
  }
} finally {
  mock.kill()
}
if (failures.length) {
  console.error(`${failures.length} failed:\n` + failures.map(name => `  ${name}`).join('\n'))
  process.exitCode = 1
}
