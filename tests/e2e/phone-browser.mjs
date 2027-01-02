// Real built Svelte UI on a phone-sized Android page with a stand-in for HivePhone.kt.
// SHOTS=<folder> also saves pictures.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

const profile = mkdtempSync(join(tmpdir(), 'hive-phone-browser-'))
const chrome = spawn(
  process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
  ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
)
const vite = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19577'], { stdio: 'ignore' })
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
  await cdp('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 1, mobile: true })

  await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15; Phone) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36' })
  const shot = async (name) => {
    if (!process.env.SHOTS) return
    writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'))
  }

  const source = String.raw`
    const now = () => new Date().toISOString();
    const owner = 'a'.repeat(64), agent = 'b'.repeat(64), root = '1'.repeat(64), old = '4'.repeat(64);
    const channel = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
    const members = [
      { pubkey: owner, role: 'owner', label: 'Owner', title: 'Owner' },
      { pubkey: agent, role: 'bot', label: 'Fixture agent', title: 'Fixture agent' },
    ];
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0)).buffer;
    const image = 'https://relay.example/media/' + 'c'.repeat(64) + '.png';
    // What the app asked Kotlin (native) and Rust (calls) to do.
    window.native = []; window.calls = []; window.drafts = {};
    window.settings = { on: true, allowed: true };
    const note = (name, result) => (...args) => { window.native.push([name, ...args]); return result };
    window.__hivePhone = {
      send: note('send'), setViewing: note('viewing'), needsYou: note('needsYou'), setDark: note('dark'), copy: note('copy'),
      clearNotifications: note('clearNotifications'),
      savePhoto: note('savePhoto', 'Pictures/Hive'), sharePhoto: note('sharePhoto', true),
      notifications: () => JSON.stringify(window.settings), openNotificationSettings: note('openSettings'),
      setNotifications: (on) => { window.settings.on = on },
    };
    const project = (channelId, channelName) => ({ channelId, channelName, channelType: 'stream', status: 'needs_you', counts: { needs_you: 1, in_flight: 0, snoozed: 0, settled: 0 }, lastAt: now() });
    const payload = () => window.inboxEmpty
      ? {
          revision: 2, generatedAt: now(), needsYou: 0,
          counts: { decisions: 0, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
          channels: [project(channel, 'fixture'), project(other, 'second')],
          threads: [],
        }
      : {
          revision: 1, generatedAt: now(), needsYou: 1,
          counts: { decisions: 1, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
          channels: [project(channel, 'fixture'), project(other, 'second')],
          threads: [{ rootId: root, channelId: channel, channelName: 'fixture', channelType: 'stream', rootAt: now(), rootSnippet: 'Review plan', title: 'Review plan', lastId: root, lastAt: now(), lastLabel: 'Fixture agent', lastSnippet: 'Ready?', status: 'needs_you', reportKind: 'question', count: 2 }],
        };
    const question = (id, content) => ({ id, pubkey: agent, label: 'Fixture agent', createdAt: now(), content, mentionsOwner: true, choices: { questions: [{ prompt: null, multiple: false, options: ['Yes', 'No'] }], answered: false } });
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, given) => {
        const args = JSON.parse(JSON.stringify(given ?? {}));
        switch (cmd) {
          case 'app_info': return { version: 'preview', commit: 'phone' };
          case 'config_get': return 'http://127.0.0.1:19577';
          case 'signing_status': return { saved: true, pubkey: owner };
          case 'device_status': return { paired: true, scope: 'triage' };
          case 'api_triage': return payload();
          case 'api_working': return { generatedAt: now(), entries: [] };
          case 'api_changes': await new Promise((r) => setTimeout(r, 500)); return { cursor: '1'.repeat(64), dataCursor: '1'.repeat(64), working: { generatedAt: now(), entries: [] } };
          case 'api_usage': return { refreshedAt: now(), cacheSeconds: 300, providers: [] };
          case 'api_gx10': return { ok: false, stale: true };
          case 'api_version': return { version: 'preview', commit: 'phone' };
          case 'api_chat_config': return { ownerPubkey: owner, mediaHost: 'relay.example', nip98EventsUrl: 'https://relay.example/events' };
          case 'desktop_status': return { status: 200, body: { enabled: false } };
          case 'api_members': return structuredClone(members);
          case 'api_agents': return [{ pubkey: agent, name: 'fixture-worker', title: 'Fixture agent' }];
          case 'api_thread': return { ownerPubkey: owner, total: 2, truncated: false, events: [
            question(old, 'An earlier one.\n\nChoices: Yes / No\nStatus: question ![a](' + image + ')'),
            question(root, 'Ready?\n\nChoices: Yes / No\nStatus: question')] };
          case 'api_reactions': return { items: [], truncated: false };
          case 'api_media': return png;
          case 'media_save': return 'c'.repeat(64) + '.png';
          case 'pending_answers': return window.savedAnswers ?? {};
          case 'draft_get': return structuredClone(window.drafts[args.channelId + '|' + args.rootId]) ?? { text: '', recipients: [], attachments: [], pending: null };
          case 'draft_save':
            window.calls.push(['draft_save', args.text, args.recipients]);
            window.drafts[args.channelId + '|' + args.rootId] = { text: args.text, recipients: args.recipients, attachments: [], pending: null };
            return null;
          case 'send_message':
            window.calls.push(['send_message', args.content, args.requestId]);
            if (window.offline) throw { kind: 'network', message: 'No connection.' };
            return { eventId: '2'.repeat(64) };
          default: throw Error('Unexpected IPC ' + cmd);
        }
      },
    };
  `
  new Function(source)
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source })
  for (let n = 0; n < 50; n++) { try { if ((await fetch('http://127.0.0.1:19577')).ok) break } catch {} await delay(100) }
  const ROOT = '1'.repeat(64), OLD = '4'.repeat(64), AGENT = 'b'.repeat(64)
  const click = (selector) => evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});if(!b||b.disabled)throw Error('Cannot press ${selector.replace(/['"\\]/g, '')}');b.click()})()`)
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent.replace(/\\s+/g,' ').trim() ?? null`)
  const type = (value) => evaluate(`(()=>{const t=document.querySelector('[data-testid=composer-text]');t.value=${JSON.stringify(value)};t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  const steps = async () => (await evaluate(`window.native.filter(n=>n[0]==='send').map(n=>n[1]+' '+n[3])`))
  const reset = () => evaluate('window.native=[];window.calls=[]')
  const ready = `!!document.querySelector('[data-testid="recipient-${AGENT}"]')`
  const composer = '.sheet [data-testid="composer-text"]'
  const openThread = async () => { await evaluate(`window.__hiveOpenThread('${ROOT}',null)`); await until(`!!document.querySelector('[data-event="${ROOT}"]') && ${ready}`) }

  await cdp('Page.navigate', { url: 'http://127.0.0.1:19577' })
  await until(`document.body?.textContent.includes('fixture') && !!window.__hiveOpenThread`)

  // Home: icons with their names kept for screen readers, and the widget gets the inbox.
  const icons = await evaluate(`[...document.querySelectorAll('.home-top .btn')].map(b=>({name:(b.getAttribute('aria-label')??b.textContent).trim(),width:b.getBoundingClientRect().width,height:b.getBoundingClientRect().height,top:b.getBoundingClientRect().top}))`)
  assert.deepEqual(icons.map((b) => b.name), ['Jobs', 'New Thread', 'Next', 'Search', 'Settings'])
  assert.ok(icons.every((b) => Math.abs(b.top - icons[0].top) < 8), 'one row of controls: ' + JSON.stringify(icons))
  assert.ok(icons[1].width < 60, 'New Thread is an icon')
  assert.ok(icons.every((b) => b.width > 47.9 && b.height > 47.9), 'big enough to touch: ' + JSON.stringify(icons))
  assert.deepEqual(await evaluate(`window.native.filter(n=>n[0]==='dark')`), [['dark', true]], 'Android bars follow the page')
  const widget = JSON.parse(await evaluate(`window.native.filter(n=>n[0]==='needsYou').at(-1)[1]`))
  assert.deepEqual(widget.threads.map((t) => [t.rootId, t.reportKind]), [[ROOT, 'question']])
  assert.deepEqual(await evaluate(`window.native.filter(n=>n[0]==='clearNotifications')`), [])
  await shot('home')

  // A thread link opens the thread; the header names it once and the action bar does not repeat it.
  await openThread()
  assert.equal(await text('[data-testid=thread-subject]'), 'Review plan')
  assert.equal(await text('[data-testid=thread-state]'), '#fixture · Needs you · question · 2 messages')
  assert.equal(await evaluate(`!!document.querySelector('.actions .subject')`), false)
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true)
  assert.deepEqual(await evaluate(`window.native.filter(n=>n[0]==='viewing').at(-1)`), ['viewing', ROOT])
  await shot('thread')

  // Copy.
  await click(`[data-event="${ROOT}"] [data-testid=copy-message]`)
  assert.match((await evaluate(`window.native.find(n=>n[0]==='copy')`))[1], /^Ready\?/)

  // The composer says where the reply goes, and closing at once keeps the last words.
  await click('[data-testid=reply]')
  await until(`!!document.querySelector('.sheet [data-testid="recipient-${AGENT}"]')`)
  assert.equal(await text('[data-testid=composer-destination]'), 'Replying in #fixture · Review plan')
  assert.equal(await evaluate(`!!document.querySelector('[data-testid=take-photo]')`), true)
  await reset()
  await type('Half a thought')
  await shot('composer')
  await clickText('Close')
  await until(`window.calls.length > 0`)
  assert.deepEqual(await evaluate('window.calls'), [['draft_save', 'Half a thought', []]])

  // A draft that only names the agent is not kept.
  {
    await evaluate('window.drafts={}')
    await click(`.actions [data-testid="recipient-${AGENT}"]`)
    await until(`document.querySelector(${JSON.stringify(composer)})?.value === '@Fixture agent '`)
    await reset()
    await click(`.sheet [data-testid="recipient-${AGENT}"]`)
    await click(`.sheet [data-testid="recipient-${AGENT}"]`)
    await evaluate(`(()=>{const t=document.querySelector(${JSON.stringify(composer)});t.value='@Fixture agent ';t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    await clickText('Close')
    await until(`window.calls.length > 0`)
    assert.deepEqual(await evaluate('window.calls.at(-1)'), ['draft_save', '', []])
  }

  // Android hears about each step of a send.
  await click(`.actions [data-testid="recipient-${AGENT}"]`)
  await until(`!!document.querySelector('[data-testid=send]:enabled')`)
  await reset()
  await evaluate('window.offline=true')
  await click('[data-testid=send]')
  await until(`document.querySelector('.sheet [role=alert]')?.textContent.includes('No connection')`)
  assert.deepEqual(await steps(), ['begin reply', 'sending reply', 'failed reply'])
  await reset()
  await evaluate('window.offline=false')
  await click('[data-testid=send]')
  await until(`!document.querySelector('.sheet')`)
  assert.deepEqual(await steps(), ['begin reply', 'sending reply', 'ended reply'])

  // A choice waits for Undo. Leaving cancels it and says so; Undo is quiet.
  const hide = (hidden) => evaluate(`Object.defineProperty(document,'hidden',{value:${hidden},configurable:true});document.dispatchEvent(new Event('visibilitychange'))`)
  const yes = `[data-testid="quick-replies-${ROOT}"] button`
  await until(`!!document.querySelector(${JSON.stringify(yes)})`)
  await reset()
  await click(yes)
  await until(`!!document.querySelector('[data-testid=quick-reply-pending]')`)
  await hide(true)
  await hide(false)
  assert.deepEqual(await steps(), ['begin choice', 'left choice'])
  await until(`!document.querySelector('[data-testid=quick-reply-pending]')`)
  await reset()
  await click(yes)
  await until(`!!document.querySelector('[data-testid=quick-reply-pending]')`)
  await clickText('Undo')
  assert.deepEqual(await steps(), ['begin choice', 'ended choice'])
  assert.deepEqual(await evaluate(`window.calls.filter(c=>c[0]==='send_message')`), [])

  // An answer that was signed but never confirmed can be sent again after a restart.
  await evaluate(`window.savedAnswers={'${ROOT}':'@Fixture agent Yes'};window.__hiveBack()`)
  await openThread()
  await until(`!!document.querySelector('[data-testid=retry-saved-answer]')`)
  assert.equal(await evaluate(`document.querySelectorAll('[data-testid=retry-saved-answer]').length`), 1)
  await reset()
  await click('[data-testid=retry-saved-answer]')
  await until(`window.calls.some(c=>c[0]==='send_message')`)
  assert.deepEqual(await evaluate(`window.calls.find(c=>c[0]==='send_message')`), ['send_message', '@Fixture agent Yes', ROOT])
  assert.deepEqual(await steps(), ['begin choice', 'sending choice', 'ended choice'])

  // Photos go to the gallery or to another app.
  await until(`!!document.querySelector('.shots img')`)
  await click('.shots button')
  await until(`!!document.querySelector('[data-testid=share-photo]')`)
  await clickText('Save')
  await until(`document.querySelector('.sheet')?.textContent.includes('Saved to Pictures/Hive')`)
  await click('[data-testid=share-photo]')
  await until(`window.native.some(n=>n[0]==='sharePhoto')`)
  assert.deepEqual(await evaluate(`window.native.filter(n=>/Photo/.test(n[0]))`), [['savePhoto', 'c'.repeat(64) + '.png'], ['sharePhoto', 'c'.repeat(64) + '.png']])
  await clickText('Close')

  // Sharing a page: choose the project, and its link is ready to send. Last used comes first next time.
  const chooser = `[...document.querySelectorAll('[data-testid^=choose-]')].map(b=>b.textContent.trim())`
  assert.equal(await evaluate(`window.__hiveShare('https://example.com/a?b=1','A page')`), true)
  await until(`!!document.querySelector('[data-testid=shared-text]')`)
  await shot('share')
  assert.deepEqual((await evaluate(chooser)).sort(), ['#fixture', '#second'])
  await clickText('#second')
  await until(`document.querySelector(${JSON.stringify(composer)})?.value === 'A page\\n\\nhttps://example.com/a?b=1'`)
  assert.equal(await text('[data-testid=composer-destination]'), 'New thread in #second')
  await evaluate(`window.__hiveShare('https://example.com/2',null)`)
  await until(`!!document.querySelector('[data-testid=shared-text]')`)
  assert.equal((await evaluate(chooser))[0], '#second · last used')
  await click('[data-testid^=choose-]')
  await until(`document.querySelector(${JSON.stringify(composer)})?.value === 'A page\\n\\nhttps://example.com/a?b=1\\n\\nhttps://example.com/2'`)

  await clickText('Close')
  await until(`!document.querySelector('.sheet')`)
  assert.deepEqual(await evaluate(`window.calls.filter(c=>c[0]==='send_message').length`), 1)

  // The Notifications switch, and the way out when Android blocks them.
  await evaluate('window.__hiveBack()')
  await until(`!!document.querySelector('[aria-label=Settings]')`)
  await click('[aria-label=Settings]')
  await until(`!!document.querySelector('[data-testid=toggle-notifications]')`)
  assert.match(await text('[data-testid=notification-status]'), /^Allowed/)
  await click('[data-testid=toggle-notifications]')
  assert.match(await text('[data-testid=notification-status]'), /^Off/)
  await click('[data-testid=toggle-notifications]')
  await evaluate('window.settings.allowed=false')
  await hide(false)
  await clickText('Open phone settings')
  assert.equal(await evaluate(`window.native.some(n=>n[0]==='openSettings')`), true)
  await evaluate(`document.querySelector('[data-testid=toggle-notifications]').scrollIntoView({block:'center'})`)
  await shot('settings')

  // On its side the home controls take one thin line.
  await evaluate('window.__hiveBack()')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 915, height: 412, deviceScaleFactor: 1, mobile: true, screenOrientation: { type: 'landscapePrimary', angle: 90 } })
  await until(`document.querySelector('.home-top')?.getBoundingClientRect().height < 48`)
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.telemetry')).display`), 'none')
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true)
  await shot('landscape')

  // When needsYou reaches 0 on a live refresh, Android notifications and badge are cleared.
  await evaluate('window.native=[]; window.inboxEmpty=true')
  await hide(false)
  await until(`window.native.some(n=>n[0]==='clearNotifications')`)
  assert.deepEqual(await evaluate(`window.native.filter(n=>n[0]==='clearNotifications')`), [['clearNotifications']])
  console.log('PASS: phone-browser')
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
