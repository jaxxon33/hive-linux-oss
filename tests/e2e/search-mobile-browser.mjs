// Search result cards stay inside a phone-width sheet.
// Real Svelte UI with a public-data IPC fixture over Chromium CDP.
// Needs `npm run build` and Chromium (CHROMIUM_BINARY).
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const children = []
const run = (cmd, args, opts = {}) => {
  const p = spawn(cmd, args, { stdio: 'ignore', ...opts })
  children.push(p)
  return p
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const channel = '11111111-1111-4111-8111-111111111111'
const rootA = 'a'.repeat(64)
const rootB = 'b'.repeat(64)
const rootC = 'c'.repeat(64)
const owner = 'd'.repeat(64)
const agent = 'e'.repeat(64)
const cdpPort = 19621
const vitePort = 19622
const shots = process.env.SHOTS ?? '/tmp/hive-search-mobile-shots'

let ws
let nextId = 1
const pending = new Map()
function cdp(method, params = {}) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evalJS(expr) {
  const res = await cdp('Runtime.evaluate', {
    expression: `(() => { ${expr} })()`,
    returnByValue: true,
    awaitPromise: true,
  })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
  }
  return res.result?.value
}
async function until(expr, timeoutMs = 15000) {
  const tries = Math.ceil(timeoutMs / 100)
  for (let n = 0; n < tries; n++) {
    if (await evalJS(expr)) return
    await wait(100)
  }
  const dump = await evalJS(
    `return [...document.querySelectorAll("[data-testid]")].map(e=>e.dataset.testid).join(" ") + " | " + document.body.innerText.slice(0, 600)`
  )
  throw new Error(`Timeout waiting for: ${expr}\nDOM: ${dump}`)
}
async function shot(name) {
  mkdirSync(shots, { recursive: true })
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`${shots}/${name}`, Buffer.from(data, 'base64'))
}

const longHits = [
  {
    eventId: 'hit1',
    rootId: rootA,
    channelName: 'general',
    label: 'C',
    snippet:
      '**Aussie 4WD Game — resume the Android build. The Android game can now be resumed. Repo: jaxxon33/aussie-4wd-game-android-long-unbroken-token',
  },
  {
    eventId: 'hit2',
    rootId: rootB,
    channelName: 'Rescue',
    label: 'Paul',
    snippet:
      '@Claude-Opus @Neon @C @Muse The Aussie 4WD phone screen in YOU ARE https://drive.google.com/file/d/1sPIZRbEHCLUxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/view?usp=sharing',
  },
  {
    eventId: 'hit3',
    rootId: rootC,
    channelName: 'general',
    label: 'C',
    snippet:
      '**Aussie 4WD Rescue — bring Android up to the iPhone app. Android app updated to match the iPhone app layout and search results.',
  },
]

try {
  run('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], {
    cwd: process.cwd(),
  })
  const chromeBin = process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium'
  run(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--window-size=390,844',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=/tmp/search-mobile-chrome-${process.pid}`,
    'about:blank',
  ])
  let target
  for (let n = 0; n < 80; n++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (target) break
    } catch {}
    await wait(100)
  }
  if (!target) throw new Error('Chromium CDP target not found')

  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
    }
  })

  await cdp('Page.enable')
  await cdp('Runtime.enable')

  const source = `
    const now = () => new Date().toISOString();
    const hits = ${JSON.stringify(longHits)}.map(hit => ({
      ...hit, channelId: '${channel}', createdAt: now()
    }));
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'app_info': return { version: 'test', commit: 'search-mobile' };
          case 'config_get': return 'http://127.0.0.1:${vitePort}';
          case 'signing_status': return { saved: true, pubkey: '${owner}' };
          case 'device_status': return { paired: true, scope: 'triage', label: 'test' };
          case 'api_changes': await new Promise(r => setTimeout(r, 400)); return { cursor: '0', dataCursor: '0', working: { generatedAt: now(), entries: [] } };
          case 'api_working': return { generatedAt: now(), entries: [] };
          case 'api_triage': return {
            revision: 1, generatedAt: now(), needsYou: 1,
            counts: { decisions: 1, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
            channels: [{ channelId: '${channel}', channelName: 'general', channelType: 'stream', status: 'needs_you', counts: { needs_you: 1, in_flight: 0, snoozed: 0, settled: 0 }, lastAt: now() }],
            threads: [{
              rootId: '${rootA}', channelId: '${channel}', channelName: 'general', channelType: 'stream',
              rootAt: now(), rootSnippet: 'Aussie', lastId: 'e1', lastAt: now(), lastLabel: 'C',
              lastSnippet: 'Aussie', status: 'needs_you', reportKind: 'done',
              mentionLastId: 'e1', mentionLastAt: now(), count: 1
            }]
          };
          case 'api_usage': return { refreshedAt: now(), cacheSeconds: 300, providers: [] };
          case 'api_gx10': return { ok: false, stale: true };
          case 'api_version': return { version: 'test', commit: 'search-mobile' };
          case 'api_chat_config': return { ownerPubkey: '${owner}', mediaHost: 'relay.example' };
          case 'api_members': return [{ pubkey: '${agent}', role: 'bot', title: 'Agent' }];
          case 'api_reactions': return { items: [], truncated: false };
          case 'api_thread': return { ownerPubkey: '${owner}', events: [{ id: 'e1', label: 'C', pubkey: '${agent}', createdAt: now(), content: 'Aussie thread', mentionsOwner: false }], total: 1, truncated: false };
          case 'api_search': return { items: hits };
          default: return null;
        }
      }
    };
  `
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source })

  const measure = () => evalJS(`
    const body = document.querySelector('.sheet .body');
    const sheet = document.querySelector('.sheet');
    const cards = [...document.querySelectorAll('[data-testid^=search-hit-]')];
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, left: r.left, right: r.right, scrollW: el.scrollWidth, clientW: el.clientWidth };
    };
    return {
      innerWidth,
      pageScroll: document.documentElement.scrollWidth,
      sheet: box(sheet),
      body: box(body),
      cards: cards.map(card => {
        const snippet = card.querySelector('.search-snippet') ?? card.querySelector('span:last-child');
        return { id: card.dataset.testid, ...box(card), snippet: snippet ? box(snippet) : null, text: card.innerText };
      }),
    };
  `)

  const assertFits = (metrics, label) => {
    assert.ok(metrics.pageScroll <= metrics.innerWidth + 1, `${label}: page scrollWidth ${metrics.pageScroll} > ${metrics.innerWidth}`)
    assert.ok(metrics.body.scrollW <= metrics.body.clientW + 1, `${label}: search body overflow ${metrics.body.scrollW} > ${metrics.body.clientW}`)
    assert.ok(metrics.sheet.w <= metrics.innerWidth + 1, `${label}: sheet wider than viewport (${metrics.sheet.w})`)
    assert.ok(metrics.cards.length >= 3, `${label}: expected search hits, got ${metrics.cards.length}`)
    for (const card of metrics.cards) {
      assert.ok(card.w <= metrics.body.clientW + 1, `${label}: ${card.id} width ${card.w} > body ${metrics.body.clientW}`)
      assert.ok(card.right <= metrics.body.right + 1, `${label}: ${card.id} clips past the body (${card.right} > ${metrics.body.right})`)
      assert.ok(card.scrollW <= card.clientW + 1, `${label}: ${card.id} text overflow ${card.scrollW} > ${card.clientW}`)
      if (card.snippet) {
        assert.ok(card.snippet.w <= card.clientW + 1, `${label}: ${card.id} snippet wider than card`)
        assert.ok(card.snippet.scrollW <= card.snippet.clientW + 1, `${label}: ${card.id} snippet text clipped`)
      }
      assert.match(card.text, /Aussie/, `${label}: ${card.id} lost its snippet`)
    }
  }

  // Phone: 390×844, the layout from the QA screenshot.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp('Page.navigate', { url: `http://127.0.0.1:${vitePort}` })
  await until('return !!document.querySelector("[data-testid=hive-search]")')
  await evalJS('document.querySelector("[data-testid=hive-search]").click()')
  await until('return !!document.querySelector("[data-testid=hive-search-field]")')
  await evalJS(`
    const el = document.querySelector("[data-testid=hive-search-field]");
    el.value = "Aussie";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  `)
  await until('return document.querySelectorAll("[data-testid^=search-hit-]").length >= 3')
  await wait(150)
  const phone = await measure()
  assert.ok(phone.body.clientW <= 360, `phone search body should stay near 356px, got ${phone.body.clientW}`)
  assertFits(phone, 'phone home search')
  await shot('search-mobile-home.png')

  // In-thread search uses grouped cards; they must wrap the same way.
  await evalJS('document.querySelector(".sheet header .btn").click()')
  await until('return !document.querySelector("[data-testid=hive-search-field]")')
  await evalJS(`document.querySelector('[data-testid="thread-${rootA}"]')?.click()`)
  await until('return !!document.querySelector("[data-testid=thread-search]")')
  await evalJS('document.querySelector("[data-testid=thread-search]").click()')
  await until('return !!document.querySelector("[data-testid=hive-search-field]")')
  await evalJS(`
    const el = document.querySelector("[data-testid=hive-search-field]");
    el.value = "Aussie";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  `)
  await until('return document.querySelectorAll("[data-testid^=search-hit-]").length >= 3')
  await wait(150)
  assertFits(await measure(), 'phone thread search')
  await shot('search-mobile-thread.png')

  // Desktop stays a single readable column inside the 720px sheet.
  await evalJS('document.querySelector(".sheet header .btn").click()')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp('Page.navigate', { url: `http://127.0.0.1:${vitePort}` })
  await until('return !!document.querySelector("[data-testid=hive-search]")')
  await evalJS('document.querySelector("[data-testid=hive-search]").click()')
  await until('return !!document.querySelector("[data-testid=hive-search-field]")')
  await evalJS(`
    const el = document.querySelector("[data-testid=hive-search-field]");
    el.value = "Aussie";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  `)
  await until('return document.querySelectorAll("[data-testid^=search-hit-]").length >= 3')
  await wait(150)
  const desktop = await measure()
  assertFits(desktop, 'desktop home search')
  assert.ok(desktop.sheet.w <= 721, `desktop sheet should stay at most 720px, got ${desktop.sheet.w}`)
  assert.ok(desktop.cards[0].w > 500, `desktop cards should still use the sheet width, got ${desktop.cards[0].w}`)
  await shot('search-desktop-home.png')

  console.log('PASS: search result cards stay inside the sheet on a 390×844 phone and on desktop')
} finally {
  if (ws) ws.close()
  for (const p of children) p.kill('SIGTERM')
}
