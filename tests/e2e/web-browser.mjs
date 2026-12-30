// The browser build (`npm run build:web`) against the mock server, in headless
// Chromium: real cookies, real content policy, and real signatures from a
// stand-in for the owner's Nostr extension.
//
//   npm run build:web && node tests/e2e/web-browser.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { finalizeEvent, nip19 } from 'nostr-tools'

const profile = mkdtempSync(join(tmpdir(), 'hive-web-browser-'))
const shots = process.env.E2E_SHOTS ?? 'docs/screenshots'
const chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
  ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
const mock = spawn('node', ['tests/mock-hive-api/server.mjs'],
  { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HIVE_MOCK_WEB_DIR: 'dist-web', HIVE_MOCK_REQUIRE_AUTH: '1' } })

let seq = 0, buffer = '', session
const waiting = new Map(), problems = []
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let key

chrome.stdio[4].on('data', bytes => {
  buffer += bytes.toString()
  for (let at; (at = buffer.indexOf('\0')) >= 0;) {
    const message = JSON.parse(buffer.slice(0, at))
    buffer = buffer.slice(at + 1)
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    if (message.method === 'Log.entryAdded' && /Content Security Policy/.test(message.params.entry.text)) problems.push(message.params.entry.text)
    if (message.method === 'Runtime.bindingCalled') {
      const { id, event } = JSON.parse(message.params.payload)
      void evaluate(`window.__signed(${id}, ${JSON.stringify(finalizeEvent(event, key))})`)
    }
    const pending = waiting.get(message.id)
    if (pending) {
      waiting.delete(message.id)
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result)
    }
  }
})
function cdp(method, params = {}, target = session) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout: ' + method)) }, 15000)
    waiting.set(id, { resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) } })
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }) + '\0')
  })
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
async function until(expression, what = expression) {
  for (let n = 0; n < 80; n++) {
    if (await evaluate(expression).catch(() => false)) return
    await delay(100)
  }
  console.error(await evaluate('({url: location.href, body: document.body.innerText})'), problems)
  throw Error('Never happened: ' + what)
}
const text = needle => until(`document.body.innerText.includes(${JSON.stringify(needle)})`, `text "${needle}"`)
const present = css => until(`!!document.querySelector(${JSON.stringify(css)})`, css)
async function click(css) {
  await present(css)
  await evaluate(`document.querySelector(${JSON.stringify(css)}).click()`)
}
async function clickText(label) {
  const find = `[...document.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled)`
  await until(`!!${find}`, `button "${label}"`)
  await evaluate(`${find}.click()`)
}
async function shot(name) {
  mkdirSync(shots, { recursive: true })
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'))
}
const passed = what => console.log('ok', what)

const A = 'a1'.repeat(32), LONG = '1'.repeat(64), ASK = '2'.repeat(64)
let failed = true
try {
  const { port, ownerNsec } = await new Promise((resolve, reject) => {
    mock.stdout.once('data', line => resolve(JSON.parse(line)))
    mock.once('exit', code => reject(new Error('mock server exited: ' + code)))
  })
  key = nip19.decode(ownerNsec).data
  const page = `http://localhost:${port}/hive`
  const state = async () => (await fetch(`http://127.0.0.1:${port}/__test/state`)).json()
  await cdp('Browser.getVersion', {}, null)
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null)
  session = (await cdp('Target.attachToTarget', { targetId, flatten: true }, null)).sessionId
  for (const domain of ['Page', 'Runtime', 'Log']) await cdp(domain + '.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp('Runtime.addBinding', { name: '__sign' })
  const extension = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    const waiting = new Map(); let n = 0
    window.__signed = (id, event) => { waiting.get(id)(event); waiting.delete(id) }
    window.nostr = { signEvent: event => new Promise(done => { waiting.set(++n, done); __sign(JSON.stringify({ id: n, event })) }) }` })

  // A TV's link opens Settings with its code, before the owner has signed in.
  await cdp('Page.navigate', { url: `${page}?pair=ABCD1234` })
  await text('Not signed in.')
  assert.equal(await evaluate('location.pathname + location.search'), '/hive/')
  assert.equal(await evaluate(`document.querySelector('input[placeholder^="Pairing code"]').value`), 'ABCD1234')
  assert.equal(await evaluate(`document.querySelector('[data-testid=nsec]')`), null)
  await shot('web-01-sign-in')
  await click('[data-testid=sign-in]')
  await text('Signed in as')
  assert.doesNotMatch(await evaluate('document.cookie + JSON.stringify(localStorage)'), /buzz_triage|nsec/)
  passed('signs in with the extension; the page holds no key and cannot read the session')
  await clickText('Check pairing code')
  await text('Approve Kitchen TV?')
  await clickText('Approve device')
  await text('Approved Kitchen TV.')
  passed('approves a TV from its link')

  // Home, a thread with a picture, and the browser's own Back button.
  await clickText('← Back')
  await present('.project[aria-label="#buzz-ui"]')
  await shot('web-02-home')
  await evaluate(`localStorage.setItem('hive.lastRead.${LONG}', 'e1')`)
  await click(`[data-testid=thread-${LONG}] .name`)
  await present('[data-testid=messages] [data-event]')
  await until(`location.hash === '#thread=${LONG}'`)
  await until(`[...document.querySelectorAll('.shots img')].some(i => i.naturalWidth > 0)`, 'a picture')
  await present('[data-testid=drive-video-play]')
  await shot('web-03-thread')
  // Escape should close the sheet without also navigating away from the thread.
  for (const width of [360, 1200]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 360 })
    await click('[data-testid=thread-search]')
    await present('.sheet[role=dialog]')
    const sheet = await evaluate(`(() => {
      const dialog = document.querySelector('.sheet[role=dialog]')
      const rect = dialog.getBoundingClientRect()
      return { background: getComputedStyle(dialog).backgroundColor, fits: rect.left >= 0 && rect.right <= innerWidth }
    })()`)
    assert.notEqual(sheet.background, 'rgba(0, 0, 0, 0)', 'modal must have a visible background')
    assert.ok(sheet.fits, 'modal must fit the viewport')
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await until(`!document.querySelector('.backdrop')`)
    assert.equal(await evaluate('location.hash'), `#thread=${LONG}`)
  }
  passed('search is readable on phone and desktop and Escape closes only the dialog')

  await evaluate('history.back()')
  await present('.project[aria-label="#buzz-ui"]')
  assert.equal(await evaluate('location.pathname + location.hash'), '/hive/')
  await evaluate('history.forward()')
  await present('[data-testid=messages] [data-event]')
  await evaluate('history.back()')
  await present('.project[aria-label="#buzz-ui"]')
  await evaluate(`location.hash = '#thread=${ASK}'`)
  await text('Should we ship this week?')
  await evaluate('history.back()')
  await present('.project[aria-label="#buzz-ui"]')
  passed('reads threads and pictures; Back, Forward and pasted links work')

  // A link to one thread, a lost receipt, and exactly one message.
  await cdp('Page.navigate', { url: 'about:blank' })
  await cdp('Page.navigate', { url: `${page}/#thread=${ASK}` })
  await text('Should we ship')
  await click(`[data-testid=recipient-${A}]`)
  await until(`document.querySelector('[data-testid=composer-text]')?.value === '@Alpha Bee '`, 'the mention')
  await evaluate(`{ const t = document.querySelector('[data-testid=composer-text]'); t.value = '@Alpha Bee ship it 🐝'; t.dispatchEvent(new Event('input', { bubbles: true })) }`)
  await fetch(`http://127.0.0.1:${port}/__test/lose-next-receipt`, { method: 'POST' })
  await click('[data-testid=send]')
  await text('Confirmation is pending')
  await click('[data-testid=send]')
  await until(`!document.querySelector('.backdrop')`, 'the composer to close')
  const sent = (await state()).relayEvents.filter(e => e.kind === 9)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].content, '@Alpha Bee ship it 🐝')
  assert.deepEqual(sent[0].tags, [['h', '11111111-1111-4111-8111-111111111111'], ['p', A], ['e', ASK, '', 'reply']])
  assert.equal(await evaluate(`Object.keys(localStorage).filter(k => k.startsWith('hive.web.')).length`), 0)
  passed('replies through the relay pass-through; a retry never sends twice')

  await until(`!document.querySelector('[data-testid=settle]').disabled`, 'Settle')
  await click('[data-testid=settle]')
  for (let n = 0; (await state()).threads.find(t => t.rootId === ASK).status !== 'settled'; n++) {
    assert.ok(n < 50, 'the thread settles')
    await delay(100)
  }
  passed('settles')

  // Phone layout.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp('Page.navigate', { url: 'about:blank' })
  await cdp('Page.navigate', { url: `${page}/` })
  await present('.project')
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scrolling on a phone')
  await shot('web-04-phone')

  // Signing out clears the session and anything unsent.
  await click('button[aria-label=Settings]')
  await clickText('Sign out…')
  await clickText('Sign out')
  await text('Not signed in.')
  assert.equal(await evaluate(`fetch('/api/triage').then(r => r.status)`), 401)
  passed('signs out')

  // A browser with no extension pairs like any other device.
  await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: extension.identifier })
  await cdp('Page.navigate', { url: 'about:blank' })
  await cdp('Page.navigate', { url: `${page}/` })
  await click('[data-testid=sign-in]')
  await text('no Nostr signing extension')
  await clickText('Connect to Buzz')
  await present('.pair-code')
  const userCode = (await evaluate(`document.querySelector('.pair-code').innerText`)).replace('-', '')
  const url = `http://127.0.0.1:${port}/api/auth/devices`
  const body = JSON.stringify({ action: 'approve', userCode, scope: 'triage' })
  const { createHash } = await import('node:crypto')
  const approval = finalizeEvent({ kind: 27235, created_at: Math.floor(Date.now() / 1000), content: '',
    tags: [['u', url], ['method', 'POST'], ['payload', createHash('sha256').update(body).digest('hex')]] }, key)
  assert.equal((await fetch(url, { method: 'POST', body, headers: { authorization: 'Nostr ' + Buffer.from(JSON.stringify(approval)).toString('base64') } })).status, 200)
  await text('view + settle/snooze')
  await clickText('← Back')
  await present('.project[aria-label="#buzz-ui"]')
  passed('pairs without an extension')

  assert.deepEqual(problems, [], 'no page errors or blocked content')
  failed = false
} finally {
  chrome.kill()
  mock.kill()
  await delay(200)
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  if (failed) process.exitCode = 1
}
