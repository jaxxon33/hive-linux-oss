// Real Svelte UI with an IPC fixture over Chromium CDP:
// reading-progress protection (450->451 & stuck-cursor 101->501->502),
// Jump to latest (anchored delayed reload, unfocused immediate scroll,
// non-triage visibility, Settle lock until newest visible), and
// Search parity + stale-row invalidation (alpha->beta->alpha & error clear).
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import assert from "node:assert/strict"

const children = []
const run = (cmd, args, opts = {}) => {
  const p = spawn(cmd, args, { stdio: "ignore", ...opts })
  children.push(p)
  return p
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const channel = "11111111-1111-4111-8111-111111111111"
const rootA = "a".repeat(64)
const rootB = "b".repeat(64)
const owner = "c".repeat(64)
const agent = "d".repeat(64)
const cdpPort = 19541
const vitePort = 19542
const shots = process.env.SHOTS ?? "/tmp/linux-reading-shots"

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
  const res = await cdp("Runtime.evaluate", {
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
  const { data } = await cdp("Page.captureScreenshot", { format: "png" })
  writeFileSync(`${shots}/${name}`, Buffer.from(data, "base64"))
}
async function goto(url) {
  await cdp("Page.navigate", { url })
  await wait(300)
}

try {
  run("node", ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(vitePort)], {
    cwd: process.cwd(),
  })
  const chromeBin = process.env.CHROMIUM_BINARY ?? "/usr/bin/chromium"
  run(chromeBin, [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--window-size=1256,820",
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=/tmp/reading-chrome-${process.pid}`,
    "about:blank",
  ])
  let target
  for (let n = 0; n < 80; n++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
      if (target) break
    } catch {}
    await wait(100)
  }
  if (!target) throw new Error("Chromium CDP target not found")

  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true })
    ws.addEventListener("error", reject, { once: true })
  })
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
    }
  })

  await cdp("Page.enable")
  await cdp("Runtime.enable")

  const source = `
    const now = () => new Date().toISOString();
    const mkEvent = (id, label, content) => ({
      id, label, pubkey: "${agent}", createdAt: now(), content, mentionsOwner: false
    });
    window.__mode = window.__mode || {
      canTriage: sessionStorage.getItem("test.canTriage") !== "0",
      delayUnanchoredMs: Number(sessionStorage.getItem("test.delayMs") || "0"),
      extraLatest: sessionStorage.getItem("test.extraLatest") === "1",
      alphaCalls: 0,
      releaseFirstAlpha: null
    };
    window.__searchLog = [];
    const oldPage = Array.from({ length: 40 }, (_, i) => mkEvent("e" + (i + 1), "Agent", "Old message " + (i + 1) + " — filler text to ensure scroll height."));
    const normalPage = Array.from({ length: 52 }, (_, i) => mkEvent("m" + (450 + i), "Agent", "Normal message " + (450 + i) + "\\nLine two of message " + (450 + i) + "\\nLine three of message " + (450 + i)));
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        switch (cmd) {
          case "app_info": return { version: "test", commit: "reading-test" };
          case "config_get": return "http://127.0.0.1:${vitePort}";
          case "signing_status": return window.__mode.canTriage ? { saved: true, pubkey: "${owner}" } : { saved: false, pubkey: null };
          case "device_status": return window.__mode.canTriage ? { paired: true, scope: "triage", label: "test" } : { paired: false, scope: null, label: null };
          case "api_changes": await new Promise(r => setTimeout(r, 400)); return { cursor: "0", dataCursor: "0", working: { generatedAt: now(), entries: [] } };
          case "api_working": return { generatedAt: now(), entries: [] };
          case "api_triage": {
            const lastId = window.__mode.extraLatest ? "m503" : "m501";
            return {
              revision: 1, generatedAt: now(), needsYou: 1,
              counts: { decisions: 1, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
              channels: [{ channelId: "${channel}", channelName: "hive", channelType: "stream", status: "needs_you", counts: { needs_you: 1, in_flight: 0, snoozed: 0, settled: 0 }, lastAt: now() }],
              threads: [{
                rootId: "${rootA}", channelId: "${channel}", channelName: "hive", channelType: "stream",
                rootAt: now(), rootSnippet: "Long thread", lastId, lastAt: now(), lastLabel: "Agent",
                lastSnippet: "Newest " + lastId, status: "needs_you", reportKind: "done",
                mentionLastId: lastId, mentionLastAt: now(), count: 501
              }]
            };
          }
          case "api_usage": return { refreshedAt: now(), cacheSeconds: 300, providers: [] };
          case "api_gx10": return { ok: false, stale: true };
          case "api_version": return { version: "test", commit: "reading-fixture" };
          case "api_chat_config": return { ownerPubkey: "${owner}", mediaHost: "relay.example" };
          case "api_members": return [{ pubkey: "${agent}", role: "bot", title: "Agent" }];
          case "api_reactions": return { items: [], truncated: false };
          case "api_thread": {
            if (args.focus === "e10") {
              return { ownerPubkey: "${owner}", events: oldPage, total: 501, truncated: true, anchored: true };
            }
            if (window.__mode.delayUnanchoredMs > 0) {
              await new Promise(r => setTimeout(r, window.__mode.delayUnanchoredMs));
            }
            const evs = window.__mode.extraLatest
              ? [...normalPage, mkEvent("m502", "Agent", "Newer 502\\nLine2\\nLine3"), mkEvent("m503", "Agent", "Newest 503\\nLine2\\nLine3")]
              : normalPage;
            return { ownerPubkey: "${owner}", events: evs, total: evs.length, truncated: true, anchored: false };
          }
          case "api_search": {
            const q = args.query;
            window.__searchLog.push({ q, root: args.root ?? null });
            if (q === "failquery") throw new Error("search backend down");
            if (q === "alpha") {
              const callNum = ++window.__mode.alphaCalls;
              if (callNum === 1) {
                await new Promise(r => { window.__mode.releaseFirstAlpha = r; });
                return { items: [{ eventId: "stale-alpha-1", rootId: "${rootB}", channelId: "${channel}", channelName: "stale", label: "Old", createdAt: "2026-11-01T00:00:00Z", snippet: "STALE ALPHA 1" }] };
              }
              return { items: [
                { eventId: "e10", rootId: "${rootA}", channelId: "${channel}", channelName: "hive", label: "Agent", createdAt: "2026-11-10T10:00:00Z", snippet: "…matching alpha in thread A newer…" },
                { eventId: "e5", rootId: "${rootA}", channelId: "${channel}", channelName: "hive", label: "Agent", createdAt: "2026-11-09T10:00:00Z", snippet: "…older alpha in thread A…" },
                { eventId: "b1", rootId: "${rootB}", channelId: "${channel}", channelName: "other", label: "Agent", createdAt: "2026-11-11T10:00:00Z", snippet: "…newest alpha in thread B…" }
              ] };
            }
            if (q === "beta") {
              return { items: [{ eventId: "beta-1", rootId: "${rootB}", channelId: "${channel}", channelName: "other", label: "Agent", createdAt: "2026-11-12T00:00:00Z", snippet: "beta result" }] };
            }
            return { items: [] };
          }
          default: return null;
        }
      }
    };
  `
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source })
  await goto(`http://127.0.0.1:${vitePort}`)
  await until('return !!document.querySelector(".project .head")')

  // Seed bookmark at m450 ("read through 450 of 501").
  await evalJS(`localStorage.setItem("hive.lastRead.${rootA}", "m450")`)

  // 1. Home Search: alpha (slow) -> beta -> alpha (fast) -> release first alpha late!
  await evalJS(`document.querySelector("[data-testid=hive-search]")?.click() || [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label")?.includes("Search") || b.textContent?.includes("Search"))?.click()`)
  await until('return !!document.querySelector("[data-testid=hive-search-field]")')

  const typeInSearch = async (val) => {
    await evalJS(`
      const el = document.querySelector("[data-testid=hive-search-field]");
      el.value = ${JSON.stringify(val)};
      el.dispatchEvent(new Event("input", { bubbles: true }));
    `)
  }

  await typeInSearch("alpha")
  await until("return window.__mode.alphaCalls === 1")
  // While alpha #1 is in flight, edit to beta -> stale rows must stay hidden
  await typeInSearch("beta")
  await wait(30)
  await typeInSearch("alpha")
  await until('return !!document.querySelector("[data-testid=search-hit-b1]")')
  // Release slow first alpha -> must NOT overwrite second alpha!
  await evalJS("window.__mode.releaseFirstAlpha && window.__mode.releaseFirstAlpha()")
  await wait(200)
  assert.equal(
    await evalJS('return !!document.querySelector("[data-testid=search-hit-stale-alpha-1]")'),
    false,
    "late first alpha must NOT overwrite second alpha"
  )

  // Verify Home search shows ONE newest match per thread, newest thread first
  const homeHits = await evalJS(
    'return [...document.querySelectorAll("[data-testid^=search-hit-]")].map(e => ({ id: e.dataset.testid, text: e.innerText }))'
  )
  assert.deepEqual(
    homeHits.map((h) => h.id),
    ["search-hit-b1", "search-hit-e10"],
    `expected newest-per-thread newest-first, got ${JSON.stringify(homeHits)}`
  )
  assert.ok(homeHits[0].text.includes("#other"), `expected #channel caption: ${homeHits[0].text}`)
  assert.ok(homeHits[1].text.includes("matching alpha"), `expected matching text visible: ${homeHits[1].text}`)

  // Test error clears stale hits
  await typeInSearch("failquery")
  await until('return document.body.innerText.includes("search backend down")')
  assert.equal(
    await evalJS('return document.querySelectorAll("[data-testid^=search-hit-]").length'),
    0,
    "stale hits must clear on error"
  )

  // Re-run alpha and open the old anchored search hit e10 (with delayed un-anchored reload!)
  await evalJS("window.__mode.delayUnanchoredMs = 600")
  await typeInSearch("alpha")
  await until('return !!document.querySelector("[data-testid=search-hit-e10]")')
  await evalJS('document.querySelector("[data-testid=search-hit-e10]").click()')

  // Wait for anchored page to render e10 and show Jump to latest
  await until('return !!document.querySelector("[data-event=e10]") && !!document.querySelector("[data-testid=jump-to-latest]")')
  await wait(150)

  const history = await evalJS("return JSON.parse(localStorage.getItem('hive.thread-trace.v1'))")
  const search = history.filter(row => row.step === 'search').at(-1)
  assert.ok(search?.thread)
  assert.equal(history.filter(row => row.step === 'visible').at(-1)?.thread, search.thread)
  assert.doesNotMatch(JSON.stringify(history), /alpha|beta/)
  // Bookmark must NOT be overwritten by anchored hit
  assert.equal(
    await evalJS(`return localStorage.getItem("hive.lastRead.${rootA}")`),
    "m450",
    "old anchored search hit must NOT overwrite bookmark m450"
  )
  assert.equal(
    await evalJS('return document.querySelector("[data-testid=settle]").disabled'),
    true,
    "Settle must stay locked on anchored hit"
  )
  await shot("linux-anchored-jump.png")

  // 2. Click Jump to latest with 600ms delayed load
  await evalJS('document.querySelector("[data-testid=jump-to-latest]").click()')
  await wait(150)
  // Mid-reload: Settle stays locked and bookmark stays m450
  assert.equal(
    await evalJS('return document.querySelector("[data-testid=settle]").disabled'),
    true,
    "Settle must stay locked while un-anchored page is loading"
  )
  assert.equal(
    await evalJS(`return localStorage.getItem("hive.lastRead.${rootA}")`),
    "m450",
    "bookmark must not move during delayed reload"
  )

  // Wait for un-anchored newest page to arrive and scroll to m501, unlocking Settle
  await until('return !!document.querySelector("[data-event=m501]") && document.querySelector("[data-testid=settle]").disabled === false')
  const lastVisible = await evalJS(`
    const sc = document.querySelector("[data-testid=messages]");
    const el = sc.querySelector("[data-event=m501]");
    const sr = sc.getBoundingClientRect(), er = el.getBoundingClientRect();
    return er.bottom <= sr.bottom + 2 && er.top >= sr.top - 2;
  `)
  assert.equal(lastVisible, true, "m501 must be visible in viewport after Jump to latest")
  assert.equal(
    await evalJS('return !!document.querySelector("[data-testid=jump-to-latest]")'),
    false,
    "Jump to latest should hide once at newest"
  )
  await shot("linux-after-jump.png")

  // 3. In-thread search keeps ALL hits (e10 AND e5)
  await evalJS(`document.querySelector('[aria-label="Search this thread"]')?.click() || [...document.querySelectorAll("button")].find(b => b.textContent?.includes("Search"))?.click()`)
  await until('return !!document.querySelector("[data-testid=hive-search-field]")')
  await typeInSearch("alpha")
  await until('return document.querySelectorAll("[data-testid^=search-hit-]").length >= 2')
  const threadHits = await evalJS('return [...document.querySelectorAll("[data-testid^=search-hit-]")].map(e => e.dataset.testid)')
  assert.ok(threadHits.includes("search-hit-e10") && threadHits.includes("search-hit-e5"), `in-thread search must keep all hits: ${threadHits}`)

  // 4. Normal reopen after bookmark m450 lands on m451, unfocused Jump to latest, AND stuck-cursor m101 -> m501 -> m502!
  await evalJS(`localStorage.setItem("hive.lastRead.${rootA}", "m450"); sessionStorage.setItem("test.delayMs", "0");`)
  await goto(`http://127.0.0.1:${vitePort}`)
  await until('return !!document.querySelector(".project .head")')
  await evalJS('document.querySelector(".project .head").click()')
  await until(`return !!document.querySelector('[data-testid="thread-${rootA}"]')`)
  await evalJS(`document.querySelector('[data-testid="thread-${rootA}"]').click()`)
  await until('return !!document.querySelector("[data-event=m451]")')
  await wait(150)
  const m451Top = await evalJS(`
    const sc = document.querySelector("[data-testid=messages]");
    const el = sc.querySelector("[data-event=m451]");
    return Math.abs(el.getBoundingClientRect().top - sc.getBoundingClientRect().top) < 80;
  `)
  assert.equal(m451Top, true, "normal reopen after bookmark m450 must land on m451")
  assert.equal(
    await evalJS('return !!document.querySelector("[data-testid=jump-to-latest]")'),
    true,
    "unfocused thread with newer messages below must offer Jump to latest"
  )
  assert.equal(
    await evalJS('return document.querySelector("[data-testid=settle]").disabled'),
    true,
    "Settle must stay locked while unread messages are below"
  )
  // Stuck-cursor test: seed m101, click unfocused Jump to latest -> advances to m501 -> reopen with m502+m503 lands on m502!
  await evalJS(`localStorage.setItem("hive.lastRead.${rootA}", "m101")`)
  await evalJS('document.querySelector("[data-testid=jump-to-latest]").click()')
  await until('return document.querySelector("[data-testid=settle]").disabled === false')
  assert.equal(
    await evalJS(`return localStorage.getItem("hive.lastRead.${rootA}")`),
    "m501",
    "normal page must advance off-page bookmark m101 to m501"
  )
  await evalJS(`sessionStorage.setItem("test.extraLatest", "1")`)
  await goto(`http://127.0.0.1:${vitePort}`)
  await until('return !!document.querySelector(".project .head")')
  await evalJS('document.querySelector(".project .head").click()')
  await until(`return !!document.querySelector('[data-testid="thread-${rootA}"]')`)
  await evalJS(`document.querySelector('[data-testid="thread-${rootA}"]').click()`)
  await until('return !!document.querySelector("[data-event=m502]")')
  await wait(150)
  const m502Top = await evalJS(`
    const sc = document.querySelector("[data-testid=messages]");
    const el = sc.querySelector("[data-event=m502]");
    const sr = sc.getBoundingClientRect(), er = el.getBoundingClientRect();
    return er.top >= sr.top - 2 && er.bottom <= sr.bottom + 2;
  `)
  assert.equal(m502Top, true, "reopen after advancing m101->m501 with m502+m503 added must land on m502")

  // 5. Non-triage user still gets Jump to latest and can jump to bottom!
  await evalJS(`
    localStorage.setItem("hive.lastRead.${rootA}", "m450");
    sessionStorage.setItem("test.canTriage", "0");
    sessionStorage.setItem("test.extraLatest", "0");
  `)
  await goto(`http://127.0.0.1:${vitePort}`)
  await until('return !!document.querySelector(".project .head")')
  await evalJS('document.querySelector(".project .head").click()')
  await until(`return !!document.querySelector('[data-testid="thread-${rootA}"]')`)
  await evalJS(`document.querySelector('[data-testid="thread-${rootA}"]').click()`)
  await until('return !!document.querySelector("[data-testid=jump-to-latest]")')
  assert.equal(
    await evalJS('return !!document.querySelector("[data-testid=settle]")'),
    false,
    "non-triage user should not see Settle button"
  )
  await evalJS('document.querySelector("[data-testid=jump-to-latest]").click()')
  await until('return !document.querySelector("[data-testid=jump-to-latest]")')

  console.log("PASS: Linux reading progress, Jump to latest (anchored delayed, unfocused, non-triage), Settle lock, and Search parity + stale invalidation")
} finally {
  if (ws) ws.close()
  for (const p of children) p.kill("SIGTERM")
}
