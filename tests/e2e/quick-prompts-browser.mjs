// Real built Svelte UI; verifies Continue and Next step? sit between Close and Send and send immediately.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const profile = mkdtempSync(join(tmpdir(), 'hive-quick-prompts-browser-'))
const chrome = spawn(
  process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
  ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
)
const vite = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19549'], { stdio: 'ignore' })
let seq = 0, buffer = '', session
const waiting = new Map()
chrome.stdio[4].on('data', (bytes) => {
  buffer += bytes.toString()
  for (;;) {
    const at = buffer.indexOf('\0'); if (at < 0) break
    const msg = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1)
    const pending = waiting.get(msg.id)
    if (pending) { waiting.delete(msg.id); msg.error ? pending.reject(new Error(msg.error.message)) : pending.resolve(msg.result) }
  }
})
function cdp(method, params = {}, target = session) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout: ' + method)) }, 15000)
    waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v) }, reject: (e) => { clearTimeout(timer); reject(e) } })
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }) + '\0')
  })
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
async function until(expression) {
  for (let n = 0; n < 60; n++) { if (await evaluate(expression)) return; await delay(100) }
  console.error(await evaluate('({body:document.body.innerText,url:location.href})'))
  throw Error('UI condition failed: ' + expression)
}
async function clickText(text) {
  await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b)throw Error('Missing button '+${JSON.stringify(text)});b.click()})()`)
}

try {
  await cdp('Browser.getVersion', {}, null)
  const target = await cdp('Target.createTarget', { url: 'about:blank' }, null)
  session = (await cdp('Target.attachToTarget', { targetId: target.targetId, flatten: true }, null)).sessionId
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false })

  const source = String.raw`
    const now = () => new Date().toISOString();
    const owner = 'a'.repeat(64), agent = 'b'.repeat(64), root = '1'.repeat(64), channel = '11111111-1111-4111-8111-111111111111';
    const members = [
      { pubkey: owner, role: 'owner', label: 'Owner', title: 'Owner' },
      { pubkey: agent, role: 'bot', label: 'Fixture agent', title: 'Fixture agent' },
    ];
    window.sentMessages = [];
    const payload = () => ({
      revision: 1, generatedAt: now(), needsYou: 1,
      counts: { decisions: 1, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
      channels: [{ channelId: channel, channelName: 'Fixture project', channelType: 'stream', status: 'needs_you', counts: { needs_you: 1, in_flight: 0, snoozed: 0, settled: 0 }, lastAt: now() }],
      threads: [{ rootId: root, channelId: channel, channelName: 'Fixture project', channelType: 'stream', rootAt: now(), rootSnippet: 'Review plan', title: 'Review plan', lastId: root, lastAt: now(), lastLabel: 'Fixture agent', lastSnippet: 'Ready?', status: 'needs_you', reportKind: 'question', count: 1 }],
    });
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'app_info': return { version: 'preview', commit: 'quick-prompts' };
          case 'config_get': return 'http://127.0.0.1:19549';
          case 'signing_status': return { saved: true, pubkey: owner };
          case 'device_status': return { paired: true, scope: 'triage' };
          case 'api_triage': return payload();
          case 'api_working': return { generatedAt: now(), entries: [] };
          case 'api_changes': await new Promise((r) => setTimeout(r, 500)); return { cursor: '1'.repeat(64), dataCursor: '1'.repeat(64), working: { generatedAt: now(), entries: [] } };
          case 'api_usage': return { refreshedAt: now(), cacheSeconds: 300, providers: [] };
          case 'api_gx10': return { ok: false, stale: true };
          case 'api_version': return { version: 'preview', commit: 'quick-prompts' };
          case 'api_chat_config': return { ownerPubkey: owner, mediaHost: 'relay.example', nip98EventsUrl: 'https://relay.example/events' };
          case 'desktop_status': return { status: 200, body: { enabled: false } };
          case 'api_members': return structuredClone(members);
          case 'api_thread': return { events: [{ id: root, pubkey: agent, label: 'Fixture agent', createdAt: now(), content: 'Ready?', mentionsOwner: true }], total: 1, truncated: false };
          case 'api_reactions': return { items: [], truncated: false };
          case 'draft_get': return { text: '', recipients: [], attachments: [], pending: null };
          case 'draft_save':
            if (window.interrupt) {
              window.saved = JSON.parse(JSON.stringify(args));
              window.__hiveOpenThread('3'.repeat(64), channel);
              await new Promise(resolve => setTimeout(resolve, 20));
            }
            return null;
          case 'send_message': window.sentMessages.push(JSON.parse(JSON.stringify(args))); return { eventId: '2'.repeat(64) };
          default: throw Error('Unexpected IPC ' + cmd);
        }
      },
    };
  `
  new Function(source)
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source })
  for (let n = 0; n < 50; n++) { try { if ((await fetch('http://127.0.0.1:19549')).ok) break } catch {} await delay(100) }
  await cdp('Page.navigate', { url: 'http://127.0.0.1:19549' })
  await until(`document.body?.textContent.includes('Fixture project')`)

  // 1. Open project -> New Thread composer
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.matches(".project .head")&&b.getAttribute("aria-label")?.includes("#Fixture project")).click()`)
  await until(`!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='New Thread')`)
  await clickText('New Thread')
  await until(`!!document.querySelector('[data-testid="composer-quick-continue"]')`)

  const layout = await evaluate(`(() => {
    const header = document.querySelector('.sheet > header')
    const buttons = [...header.querySelectorAll('button')]
    const rects = buttons.map((b) => ({ text: b.textContent.trim(), disabled: b.disabled, left: b.getBoundingClientRect().left, right: b.getBoundingClientRect().right }))
    return rects
  })()`)
  assert.deepEqual(layout.map((b) => b.text), ['Close', 'Continue', 'Next step?', 'Send'])
  assert.ok(layout[0].right <= layout[1].left, 'Continue must be right of Close')
  assert.ok(layout[1].right <= layout[2].left, 'Next step? must be right of Continue')
  assert.ok(layout[2].right <= layout[3].left, 'Send must be right of Next step?')
  assert.equal(layout[1].disabled, true, 'Continue disabled before recipient selected')
  assert.equal(layout[2].disabled, true, 'Next step? disabled before recipient selected')

  // Select agent -> buttons enable -> click Continue sends immediately
  await evaluate(`document.querySelector('[data-testid="recipient-${'b'.repeat(64)}"]').click()`)
  await until(`!document.querySelector('[data-testid="composer-quick-continue"]').disabled`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="composer-quick-next-step"]').disabled`), false)
  await evaluate(`document.querySelector('[data-testid="composer-quick-continue"]').click()`)
  await until(`window.sentMessages.length === 1 && !document.querySelector('[data-testid="composer-text"]')`)
  const first = await evaluate(`window.sentMessages[0]`)
  assert.equal(first.content, '@Fixture agent continue.')
  assert.deepEqual(first.recipients, ['b'.repeat(64)])

  // 2. Open thread -> tap agent tile -> click Next step? sends immediately
  await until(`document.body.textContent.includes('Review plan')`)
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Review plan')).click()`)
  await until(`!!document.querySelector('[data-testid="recipient-${'b'.repeat(64)}"]')`)
  await evaluate(`document.querySelector('[data-testid="recipient-${'b'.repeat(64)}"]').click()`)
  await until(`!document.querySelector('[data-testid="composer-quick-next-step"]').disabled`)
  await evaluate(`document.querySelector('[data-testid="composer-quick-next-step"]').click()`)
  await until(`window.sentMessages.length === 2 && !document.querySelector('[data-testid="composer-text"]')`)
  const second = await evaluate(`window.sentMessages[1]`)
  assert.equal(second.content, "@Fixture agent what's the next step or is this thread ready to be settled?")
  assert.deepEqual(second.recipients, ['b'.repeat(64)])

  const history = () => evaluate("JSON.parse(localStorage.getItem('hive.thread-trace.v1'))")
  const sent = (await history()).filter(row => ['reply', 'send', 'submit', 'sent', 'failed'].includes(row.step))
  assert.deepEqual(sent.map(row => row.step), ['reply', 'send', 'submit', 'sent'])
  assert.equal(new Set(sent.map(row => row.thread)).size, 1)

  // Refocus the visible thread, then deliver a different notification during draft_save.
  await evaluate("document.dispatchEvent(new Event('visibilitychange'))")
  await evaluate(`document.querySelector('[data-testid="recipient-${'b'.repeat(64)}"]').click()`)
  await until(`!!document.querySelector('[data-testid="composer-quick-continue"]:enabled')`)
  await evaluate(`window.interrupt = true; document.querySelector('[data-testid="composer-quick-continue"]').click()`)
  await until("JSON.parse(localStorage.getItem('hive.thread-trace.v1')).some(row => row.step === 'blocked')")
  const rows = await history()
  const blocked = rows.find(row => row.step === 'blocked')
  assert.equal(rows.find(row => row.step === 'resume').thread, sent[0].thread)
  assert.equal(blocked.thread, sent[0].thread)
  assert.notEqual(blocked.screen, blocked.thread)
  assert.equal(blocked.screen, rows.find(row => row.step === 'notification').thread)
  assert.equal(blocked.screen, rows.filter(row => row.step === 'visible').at(-1).thread)
  assert.equal(await evaluate('window.sentMessages.length'), 2)
  assert.equal(await evaluate('window.saved.rootId'), '1'.repeat(64))
  assert.equal(await evaluate('window.saved.text'), '@Fixture agent continue.')
  assert.doesNotMatch(JSON.stringify(rows), /Fixture agent|Review plan|continue\.|1111111111111111/)
  console.log('PASS: quick-prompts-browser')
} finally {
  vite.kill()
  // Wait for Chrome to exit so it stops writing to the profile before removal.
  const exited = new Promise((resolve) => chrome.once('exit', resolve))
  chrome.kill()
  await Promise.race([exited, delay(1500)])
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    console.warn('Temporary browser profile retained:', profile)
  }
}
