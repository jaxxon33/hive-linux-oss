// A headless Chromium page for the browser tests: the DevTools protocol over a
// pipe, and a stand-in for the owner's Nostr extension that signs for real.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent } from 'nostr-tools'

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function openChrome(key) {
  const profile = mkdtempSync(join(tmpdir(), 'hive-browser-'))
  const chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
    ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  /** Page errors: the test should end with none. */
  const problems = []
  const waiting = new Map()
  let seq = 0, buffer = '', session

  function cdp(method, params = {}, target = session) {
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout: ' + method)) }, 15000)
      waiting.set(id, message => {
        clearTimeout(timer)
        if (message.error) reject(new Error(`${method}: ${message.error.message}`))
        else resolve(message.result)
      })
      chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }) + '\0')
    })
  }
  async function evaluate(expression) {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  chrome.stdio[4].on('data', bytes => {
    buffer += bytes.toString()
    for (let at; (at = buffer.indexOf('\0')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, at))
      buffer = buffer.slice(at + 1)
      const { method, params } = message
      if (method === 'Runtime.exceptionThrown') problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
      if (method === 'Runtime.bindingCalled') {
        const { id, event } = JSON.parse(params.payload)
        void evaluate(`window.__signed(${id}, ${JSON.stringify(finalizeEvent(event, key))})`)
      }
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    }
  })

  async function until(expression, what = expression, seconds = 8) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await delay(50)) {
      if (await evaluate(expression).catch(() => false)) return
    }
    console.error(await evaluate('({ url: location.href, text: document.body.innerText })'), problems)
    throw new Error(`Not within ${seconds} s: ${what}`)
  }
  const button = label => `[...document.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled)`

  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null)
  session = (await cdp('Target.attachToTarget', { targetId, flatten: true }, null)).sessionId
  for (const domain of ['Page', 'Runtime']) await cdp(domain + '.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp('Runtime.addBinding', { name: '__sign' })
  const { identifier } = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    const waiting = new Map(); let n = 0
    window.__signed = (id, event) => { waiting.get(id)(event); waiting.delete(id) }
    window.nostr = { signEvent: event => new Promise(done => { waiting.set(++n, done); __sign(JSON.stringify({ id: n, event })) }) }` })

  return {
    problems, evaluate, until,
    text: (needle, seconds) => until(`document.body.innerText.includes(${JSON.stringify(needle)})`, `text "${needle}"`, seconds),
    noText: (needle, seconds) => until(`!document.body.innerText.includes(${JSON.stringify(needle)})`, `"${needle}" to go`, seconds),
    present: (css, seconds) => until(`!!document.querySelector(${JSON.stringify(css)})`, css, seconds),
    async click(css) {
      await until(`(e => !!e && !e.disabled)(document.querySelector(${JSON.stringify(css)}))`, css)
      await evaluate(`document.querySelector(${JSON.stringify(css)}).click()`)
    },
    async clickText(label) {
      await until(`!!${button(label)}`, `button "${label}"`)
      await evaluate(`${button(label)}.click()`)
    },
    /** Add to what is in the composer, as typing does. */
    type: more => evaluate(`{ const t = document.querySelector('[data-testid=composer-text]'); t.value += ${JSON.stringify(more)}; t.dispatchEvent(new Event('input', { bubbles: true })) }`),
    /** A fresh page load, not just a new #hash. */
    async go(url) {
      await cdp('Page.navigate', { url: 'about:blank' })
      await cdp('Page.navigate', { url })
    },
    removeExtension: () => cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier }),
    async close() {
      chrome.kill()
      await delay(200)
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}
