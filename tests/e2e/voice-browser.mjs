// Speak, Read aloud, the reply banner and Talk: the real built UI on a phone-sized
// Android page, with a stand-in for HiveVoice.kt that hears what this script says.
// SHOTS=<folder> also saves pictures.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

const profile = mkdtempSync(join(tmpdir(), 'hive-voice-browser-'))
const chrome = spawn(
  process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
  ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
)
const vite = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19578'], { stdio: 'ignore' })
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
    const owner = 'a'.repeat(64), agent = 'b'.repeat(64), channel = '11111111-1111-4111-8111-111111111111';
    const id = (n) => String(n).repeat(64);
    const members = [
      { pubkey: owner, role: 'owner', label: 'Owner', title: 'Owner' },
      { pubkey: agent, role: 'bot', label: 'Bee', title: 'Bee' },
    ];
    // What the page asked Kotlin (native) and Rust (calls) to do.
    window.native = []; window.calls = []; window.drafts = {}; window.mic = 'ready'; window.quiet = false;
    const tell = (message) => window.__hiveVoiceEvent(message);
    let mouth = null, ear = null;
    window.__hiveVoice = {
      prepare: (id) => setTimeout(() => tell({ type: 'prepared', id, state: window.mic })),
      begin: () => { window.native.push(['begin']); return !window.inCall },
      end: () => window.native.push(['end']),
      speak: (id, text) => { window.native.push(['speak', text]); mouth = id; if (!window.quiet) setTimeout(() => window.spoken(), 20) },
      stopSpeaking: () => { mouth = null },
      listen: (id, hints) => { window.native.push(['listen', JSON.parse(hints)]); setTimeout(() => { ear = id; tell({ type: 'listening', id }) }, 50) },
      finishListening: () => { const id = ear; ear = null; setTimeout(() => tell({ type: 'heard', id, text: window.last ?? '' })) },
      cancelListening: () => { ear = null },
      openSettings: () => window.native.push(['openSettings']),
    };
    window.spoken = (ok = true) => { const id = mouth; mouth = null; if (id) tell({ type: 'spoken', id, ok }) };
    window.listening = () => !!ear;
    window.say = (text) => { window.last = text; tell({ type: 'words', id: ear, text }) };
    window.break = (reason) => { const id = ear; ear = null; tell({ type: 'failed', id, reason }) };
    window.interrupt = () => { ear = mouth = null; tell({ type: 'interrupted' }) };
    const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
    const thread = (n, title, lastSnippet, reportKind) => ({ rootId: id(n), channelId: channel, channelName: 'fix-ture', channelType: 'stream', rootAt: at(130), rootSnippet: title, title, lastId: id(n), lastAt: at(125), lastLabel: 'Bee', lastSnippet, status: 'needs_you', reportKind, count: 2 });
    window.rows = [thread(1, 'Plan', 'It is ready. Should I ship the plan today?', 'question'), thread(3, 'Report', 'All finished.', 'done')];
    window.events = { [id(1)]: [{ id: id(1), pubkey: agent, label: 'Bee', createdAt: at(125), content: '**Ready** to ship.\n\nStatus: question', mentionsOwner: true }],
      [id(3)]: [{ id: id(3), pubkey: agent, label: 'Bee', createdAt: at(125), content: 'All finished.', mentionsOwner: false }] };
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, given) => {
        const args = JSON.parse(JSON.stringify(given ?? {}));
        const key = args.channelId + '|' + args.rootId;
        switch (cmd) {
          case 'app_info': case 'api_version': return { version: 'preview', commit: 'voice' };
          case 'config_get': return 'http://127.0.0.1:19578';
          case 'signing_status': return { saved: true, pubkey: owner };
          case 'device_status': return { paired: true, scope: 'triage' };
          case 'api_triage':
            if (window.offline) throw { kind: 'network', message: 'No connection.' };
            return { revision: 1, generatedAt: now(), needsYou: window.rows.length, counts: { decisions: 1, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
              channels: [{ channelId: channel, channelName: 'fix-ture', channelType: 'stream', status: 'needs_you', counts: { needs_you: 1, in_flight: 0, snoozed: 0, settled: 0 }, lastAt: now() }],
              threads: structuredClone(window.rows) };
          case 'api_working': return { generatedAt: now(), entries: [] };
          case 'api_changes': await new Promise((r) => setTimeout(r, 500)); return { cursor: '1'.repeat(64), dataCursor: '1'.repeat(64), working: { generatedAt: now(), entries: [] } };
          case 'api_usage': return { refreshedAt: now(), cacheSeconds: 300, providers: [] };
          case 'api_gx10': return { ok: false, stale: true };
          case 'api_chat_config': return { ownerPubkey: owner, mediaHost: 'relay.example', nip98EventsUrl: 'https://relay.example/events' };
          case 'desktop_status': return { status: 200, body: { enabled: false } };
          case 'api_members': return structuredClone(members);
          case 'api_agents': return [];
          case 'api_thread': return { ownerPubkey: owner, total: 1, truncated: false, events: structuredClone(window.events[args.root] ?? []) };
          case 'api_reactions': return { items: [], truncated: false };
          case 'pending_answers': return window.savedAnswers ?? {};
          case 'draft_get': return structuredClone(window.drafts[key]) ?? { text: '', recipients: [], attachments: [], pending: null };
          case 'draft_save': window.drafts[key] = { text: args.text, recipients: args.recipients, attachments: [], pending: null }; return null;
          case 'triage_action':
            window.calls.push(['triage_action', args.body]);
            window.rows = window.rows.filter((t) => t.rootId !== (args.body.rootIds?.[0] ?? args.body.items[0].rootId));
            return {};
          case 'send_message': {
            window.calls.push(['send_message', args.rootId, args.content, args.recipients, args.requestId]);
            if (window.lost) { window.savedAnswers = { [args.requestId]: args.content }; throw { kind: 'network', message: 'No connection.' } }
            const eventId = String(window.calls.length % 10).repeat(63) + 'e';
            const event = { id: eventId, pubkey: owner, label: 'Owner', createdAt: now(), content: args.content, mentionsOwner: false };
            (window.events[args.rootId ?? eventId] ??= []).push(event);
            window.sent = { eventId, rootId: args.rootId ?? eventId };
            window.savedAnswers = {}; delete window.drafts[key];
            return { eventId };
          }
          default: throw Error('Unexpected IPC ' + cmd);
        }
      },
    };
    // The agent answers in the thread the last message went to.
    window.answer = (id, content, more = {}) => window.events[window.sent.rootId].push({ id, pubkey: agent, label: 'Bee', createdAt: now(), content, mentionsOwner: false, ...more });
  `
  new Function(source)
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source })
  for (let n = 0; n < 50; n++) { try { if ((await fetch('http://127.0.0.1:19578')).ok) break } catch {} await delay(100) }
  const PLAN = '1'.repeat(64), REPORT = '3'.repeat(64), AGENT = 'b'.repeat(64)
  const sel = (id) => `[data-testid="${id}"]`
  const click = (id) => evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(sel(id))});if(!b||b.disabled)throw Error('Cannot press ${id}');b.click()})()`)
  const has = (id) => evaluate(`!!document.querySelector(${JSON.stringify(sel(id))})`)
  const appears = (id) => until(`!!document.querySelector(${JSON.stringify(sel(id))}+':enabled,'+${JSON.stringify(sel(id))}+':not(button)')`)
  const text = (id) => evaluate(`document.querySelector(${JSON.stringify(sel(id))})?.textContent.replace(/\\s+/g,' ').trim() ?? null`)
  const shows = (id, words) => until(`document.querySelector(${JSON.stringify(sel(id))})?.textContent.includes(${JSON.stringify(words)})`)
  const message = () => evaluate(`document.querySelector('[data-testid=composer-text]').value`)
  const native = async (name) => (await evaluate('window.native')).filter((n) => n[0] === name)
  const calls = async (name) => (await evaluate('window.calls')).filter((c) => c[0] === name)
  const reset = () => evaluate('window.native=[];window.calls=[]')
  const say = async (words) => { await until('window.listening()'); await evaluate(`window.say(${JSON.stringify(words)})`) }
  const openThread = async (root) => { await evaluate(`window.__hiveOpenThread('${root}',null)`); await until(`!!document.querySelector('[data-event="${root}"]') && !!document.querySelector('[data-testid="recipient-${AGENT}"]')`) }
  const fits = () => evaluate('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight')

  await cdp('Page.navigate', { url: 'http://127.0.0.1:19578' })
  await until(`document.body?.textContent.includes('fix-ture') && !!window.__hiveOpenThread`)

  // Home: Talk joins the row of controls, which still fits a small phone.
  for (const [width, height] of [[360, 740], [412, 915]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    const controls = await evaluate(`[...document.querySelectorAll('.home-top .btn')].map(b=>[(b.getAttribute('aria-label')??b.textContent).trim(),b.getBoundingClientRect().top])`)
    assert.deepEqual(controls.map(([name]) => name), ['Jobs', 'New Thread', 'Talk', 'Next', 'Search', 'Settings'])
    assert.ok(controls.every(([, top]) => Math.abs(top - controls[0][1]) < 8), 'one row: ' + JSON.stringify(controls))
    await shot(`home-${width}`)
  }

  // Read aloud, stop, and read again. The Status line and markdown are not read.
  await openThread(PLAN)
  await evaluate('window.quiet=true')
  await click('read-aloud')
  await shows('voice-reply-banner', 'Bee says…')
  assert.deepEqual(await native('speak'), [['speak', 'Bee says: Ready to ship.']])
  assert.equal(await fits(), true)
  assert.ok(await evaluate(`document.querySelector('.actions').getBoundingClientRect().bottom <= document.querySelector('.voice-banner').getBoundingClientRect().top`), 'the banner covers nothing')
  await shot('reading')
  await click('voice-reply-stop')
  await shows('voice-reply-banner', 'Bee replied')
  assert.equal((await native('end')).length, 1)
  await click('voice-reply-again')
  await evaluate('window.spoken()')
  await appears('voice-reply-again')
  assert.equal(await has('voice-reply-reply'), false)
  await click('voice-reply-close')
  await until(`!document.querySelector('.voice-banner')`)
  await evaluate('window.quiet=false')

  // Speak says why it can't, and where to allow it.
  await click('reply')
  await appears('composer-speak')
  await evaluate(`window.mic='denied'`)
  await click('composer-speak')
  await appears('microphone-settings')
  await click('microphone-settings')
  assert.equal((await native('openSettings')).length, 1)
  await evaluate(`window.mic='unsupported'`)
  await click('composer-speak')
  await until(`document.querySelector('.sheet .error')?.textContent.trim() === "This phone can't recognise speech on its own yet. Type your message instead."`)
  await evaluate(`window.mic='ready'`)

  // Speak: the words join what is typed, however long the pause, and nothing is sent by itself.
  await evaluate(`(()=>{const t=document.querySelector('[data-testid=composer-text]');t.value='Hello';t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await reset()
  await click('composer-speak')
  assert.equal(await text('composer-voice'), null) // Not before the microphone is on.
  await say('please ship')
  await shows('composer-voice', 'Listening on this phone.')
  assert.deepEqual((await native('listen'))[0][1].sort(), ['Bee', 'fix-ture'])
  assert.equal(await evaluate(`document.querySelector('[data-testid=send]').disabled`), true)
  await delay(1500)
  await shot('speaking')
  await say('please ship it')
  await click('composer-speak')
  await until(`document.querySelector('[data-testid=composer-text]').value === 'Hello please ship it'`)
  await shows('composer-voice', 'Check the words')
  assert.deepEqual([await calls('send_message'), (await native('end')).length], [[], 1])

  // Silence and a call: the message keeps what it had, plus what was heard before the call.
  await click('composer-speak')
  await until('window.listening()')
  await evaluate(`window.last=''`)
  await click('composer-speak')
  await until(`document.querySelector('.sheet .error')?.textContent === "I didn't hear anything."`)
  await click('composer-speak')
  await say('today')
  await evaluate('window.interrupt()')
  await until(`document.querySelector('[data-testid=composer-text]').value === 'Hello please ship it today'`)
  assert.equal(await text('composer-speak'), 'Speak')

  // Closing keeps it. Once sent, the banner waits for the answer; in an older thread it waits for Play.
  await clickText('Close')
  await click('reply')
  await until(`document.querySelector('[data-testid=composer-text]')?.value === 'Hello please ship it today'`)
  await shows('composer-voice', 'Check the words')
  await until(`!!document.querySelector('.sheet [data-testid="recipient-${AGENT}"]')`)
  await evaluate(`document.querySelector('.sheet [data-testid="recipient-${AGENT}"]').click()`)
  await reset()
  await click('send')
  await shows('voice-reply-banner', 'Waiting for Bee…')
  assert.deepEqual(await calls('send_message'), [['send_message', PLAN, 'Hello please ship it today @Bee ', [AGENT], null]])
  await evaluate(`window.answer('5'.repeat(64),'On it.')`)
  await shows('voice-reply-banner', 'Bee is working on it')
  await evaluate(`window.answer('6'.repeat(64),'One. Two. Three. Four.\\n\\nStatus: done')`)
  await shows('voice-reply-banner', 'Bee replied')
  assert.deepEqual(await native('speak'), [])
  await click('voice-reply-play')
  await appears('voice-reply-more')
  await click('voice-reply-more')
  await until(`window.native.filter(n=>n[0]==='speak').length === 2`)
  assert.deepEqual((await native('speak')).map((n) => n[1]), ['Bee says: One. Two. Three.', 'Four.'])

  // Reply from Home: opens that thread, already listening. The answer to a voice reply in a voice thread plays by itself.
  await evaluate('window.__hiveBack()')
  await until(`!!document.querySelector('.home')`)
  await appears('voice-reply-reply')
  await shot('banner-home')
  await click('voice-reply-reply')
  await say('thanks')
  assert.equal(await text('composer-destination'), 'Replying in #fix-ture · Plan')
  await click('composer-speak')
  await until(`document.querySelector('[data-testid=composer-text]').value === '@Bee thanks'`)
  await clickText('Close')
  await click('voice-reply-close')

  // A new thread started by voice: the answer is read as soon as it comes.
  await evaluate('window.__hiveBack()')
  await clickText('New Thread')
  await clickText('#fix-ture')
  await until(`!!document.querySelector('.sheet [data-testid="recipient-${AGENT}"]')`)
  await evaluate(`document.querySelector('.sheet [data-testid="recipient-${AGENT}"]').click()`)
  await click('composer-speak')
  await say('what is new')
  await click('composer-speak')
  await until(`document.querySelector('[data-testid=composer-text]').value === '@Bee what is new'`)
  await reset()
  await click('send')
  await shows('voice-reply-banner', 'Waiting for Bee…')
  await evaluate(`window.answer('7'.repeat(64),'Nothing new.\\nStatus: done')`)
  await until(`window.native.some(n=>n[0]==='speak')`)
  assert.deepEqual(await native('speak'), [['speak', 'Bee says: Nothing new.']])
  await click('voice-reply-close')

  // Talk: hears the list, settles one, replies to the next and has it read back first.
  await reset()
  await click('talk-open')
  await until('window.listening()')
  assert.equal(await text('voice-status'), 'Listening')
  assert.equal(await text('voice-line'), '2 things need you: 1 question and 1 done report. Number 1 of 2. Bee in fix ture asks you a question. Should I ship the plan today? Waiting 2 hours. Say next, reply, settle, snooze, or stop.')
  await shot('talk')
  await say('settle')
  await shows('voice-line', 'Settled.')
  assert.deepEqual((await calls('triage_action')).map((c) => c[1].action), ['settle'])
  await say('reply')
  await shows('voice-line', 'Replying to Bee.')
  await say('good work')
  await shows('voice-line', 'Your reply to Bee: good work. Say send to send it.')
  assert.deepEqual(await calls('send_message'), [])
  await say('maybe')
  await shows('voice-line', 'Nothing was sent.')
  await say('reply')
  await shows('voice-line', 'Replying to Bee.')
  await say('good work')
  await shows('voice-line', 'Say send to send it.')
  await evaluate('window.lost=true')
  await say('send')
  await shows('voice-line', 'Here is where things stand.')
  assert.deepEqual(await calls('send_message'), [['send_message', REPORT, '@Bee good work', [AGENT], REPORT]])
  assert.match(JSON.stringify(await native('speak')), /I couldn't confirm that reply was sent/)
  await say('open')
  await until(`!document.querySelector('.sheet') && !!document.querySelector('[data-event="${REPORT}"]')`)
  assert.equal((await native('begin')).length, (await native('end')).length)

  // The reply that may not have arrived can be sent again, from its thread.
  await evaluate('window.lost=false')
  await reset()
  await appears('retry-saved-reply')
  await click('retry-saved-reply')
  await until(`!document.querySelector('[data-testid=retry-saved-reply]')`)
  assert.deepEqual(await calls('send_message'), [['send_message', REPORT, '@Bee good work', [AGENT], REPORT]])

  // Talk ends on silence, on Stop, when the phone is needed elsewhere, and never reads an old list.
  await evaluate('window.__hiveBack()')
  await click('talk-open')
  await until('window.listening()')
  await evaluate(`window.break('Speech recognition stopped working. Try again.')`)
  await shows('voice-line', 'stopped working')
  await appears('voice-restart')
  await click('voice-restart')
  await until('window.listening()')
  await evaluate('window.interrupt()')
  await shows('voice-status', 'Done')
  await click('voice-restart')
  await until('window.listening()')
  await click('voice-stop')
  await shows('voice-status', 'Done')
  await evaluate('window.inCall=true')
  await click('voice-restart')
  await shows('voice-status', 'Something else is using the sound')
  await evaluate('window.inCall=false;window.offline=true')
  await click('voice-restart')
  await shows('voice-status', "Couldn't reach Hive. Not reading an old list.")
  await evaluate(`window.offline=false;window.mic='denied'`)
  await click('voice-restart')
  await appears('voice-settings')
  await reset()
  await evaluate(`window.mic='ready'`)
  await click('voice-restart')
  await until('window.listening()')
  await evaluate('window.__hiveBack()')
  await until(`!document.querySelector('.sheet')`)
  assert.deepEqual([await evaluate('window.listening()'), (await native('end')).length], [false, 1])

  // Without the phone's voice (Linux, a browser) there are no voice buttons.
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: 'delete window.__hiveVoice' })
  await cdp('Page.navigate', { url: 'http://127.0.0.1:19578/?plain' })
  await until(`document.body?.textContent.includes('fix-ture') && !!window.__hiveOpenThread`)
  assert.equal(await has('talk-open'), false)
  await evaluate(`window.__hiveOpenThread('${REPORT}',null)`)
  await until(`!!document.querySelector('[data-event="${REPORT}"]')`)
  assert.equal(await has('read-aloud'), false)
  await click('reply')
  await until(`!!document.querySelector('[data-testid=composer-text]')`)
  assert.equal(await has('composer-speak'), false)
  console.log('PASS: voice-browser')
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
