// Real Svelte UI with an IPC fixture: Home Next opens one card, skip writes
// nothing, snooze uses the same triage call and Undo toast, and the end
// line counts what is still needs-you.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const children = []
const run = (cmd, args) => {
  const p = spawn(cmd, args, { stdio: 'ignore' })
  children.push(p)
  return p
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const channel = '11111111-1111-4111-8111-111111111111'
const ask = 'a'.repeat(64)
const plain = 'b'.repeat(64)
const done = 'd'.repeat(64)
const owner = 'c'.repeat(64)
let sid
const driver = 'http://127.0.0.1:19545'
const shots = process.env.SHOTS ?? '/tmp/deck-shots'

async function wd(method, path, body) {
  const r = await fetch(driver + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const v = await r.json()
  if (v.value?.error) throw Error(v.value.message)
  return v.value
}
const exec = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args })
async function until(script) {
  for (let n = 0; n < 80; n++) {
    if (await exec(script)) return
    await wait(200)
  }
  throw Error(script + '\n' + (await exec('return document.body.innerText.slice(0, 700)')))
}
const shot = async (name) => {
  mkdirSync(shots, { recursive: true })
  writeFileSync(`${shots}/${name}.png`, Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64'))
}

try {
  run(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver', ['--port=19545', '--allowed-ips=127.0.0.1'])
  run('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19546'])
  for (let n = 0; n < 50; n++) {
    try {
      if ((await fetch(driver + '/status')).ok) break
    } catch {}
    await wait(100)
  }
  await wait(400)
  const session = await wd('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'chrome',
        'goog:chromeOptions': {
          binary: process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
          args: [
            '--headless=new',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--window-size=1100,800',
            '--force-prefers-reduced-motion',
            `--user-data-dir=/tmp/deck-chrome-${process.pid}`,
          ],
        },
      },
    },
  })
  sid = session.sessionId
  const source = `
 window.calls=[]; window.st={${JSON.stringify(ask)}:'needs_you',${JSON.stringify(plain)}:'needs_you',${JSON.stringify(done)}:'needs_you'};
 window.failNext=false;
 const now=()=>new Date().toISOString();
 const t=(id,title,extra)=>({rootId:id,channelId:${JSON.stringify(channel)},channelName:'Hive',channelType:'stream',rootAt:now(),rootSnippet:title,title,lastId:id,lastAt:now(),lastLabel:'Codex',lastSnippet:title,status:window.st[id],count:2,...extra});
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
  switch(cmd){
   case 'app_info': return {version:'test',commit:'deck'};
   case 'config_get': return 'http://127.0.0.1:19546';
   case 'signing_status': return {saved:true,pubkey:${JSON.stringify(owner)}};
   case 'device_status': return {paired:true,scope:'triage',label:'test'};
   case 'api_changes': await new Promise(r=>setTimeout(r,500)); return {cursor:'0',dataCursor:'0',working:{generatedAt:now(),entries:[]}};
   case 'api_working': return {generatedAt:now(),entries:[]};
   case 'api_triage': return {revision:1,generatedAt:now(),needsYou:Object.values(window.st).filter(s=>s==='needs_you').length,counts:{decisions:1,done:1,unclassified:1,waiting:0,seedsDue:0},channels:[{channelId:${JSON.stringify(channel)},channelName:'Hive',channelType:'stream',status:'needs_you',counts:{needs_you:3,in_flight:0,snoozed:0,settled:0},lastAt:now()}],threads:[t(${JSON.stringify(done)},'Shipped it',{reportKind:'done'}),t(${JSON.stringify(plain)},'Something else'),t(${JSON.stringify(ask)},'Need a decision',{reportKind:'question'})]};
   case 'api_usage': return {refreshedAt:now(),cacheSeconds:300,providers:[]};
   case 'api_gx10': return {ok:false,stale:true};
   case 'api_version': return {version:'test',commit:'deck'};
   case 'api_chat_config': return {ownerPubkey:${JSON.stringify(owner)},mediaHost:'relay.example'};
   case 'api_members': return [];
   case 'api_reactions': return {items:[],truncated:false};
   case 'api_thread': return {ownerPubkey:${JSON.stringify(owner)},events:[{id:args.root,label:'Codex',pubkey:${JSON.stringify(owner)},createdAt:now(),content:'The full thread.',mentionsOwner:true}],total:1,truncated:false};
   case 'triage_action': {
     const b=args.body; window.calls.push(b);
     if (window.failNext) { window.failNext=false; throw new Error('Could not snooze'); }
     if (b.action==='snooze') window.st[b.rootIds[0]]='snoozed';
     if (b.action==='undo') { window.st[b.rootIds[0]]='needs_you'; return {refused:[]}; }
     return {};
   }
   default: return null;
  }
 }};`
  await wd('POST', `/session/${sid}/goog/cdp/execute`, { cmd: 'Page.addScriptToEvaluateOnNewDocument', params: { source } })
  await wd('POST', `/session/${sid}/url`, { url: 'http://127.0.0.1:19546' })
  await until('return [...document.querySelectorAll("button")].some(b => b.textContent.trim()==="Next" && !b.disabled)')
  const reduced = await exec('return window.matchMedia("(prefers-reduced-motion: reduce)").matches')
  console.log('prefers-reduced-motion', reduced)
  await exec('[...document.querySelectorAll("button")].find(b => b.textContent.trim()==="Next").click()')
  await until('return document.body.innerText.includes("Need a decision") && !!document.querySelector("[data-testid=deck-card]")')
  await shot('01-card')
  // Tap opens the thread. Back returns to the same card.
  await exec('document.querySelector("[data-testid=deck-card]").click()')
  await until('return document.body.innerText.includes("The full thread.")')
  await exec('[...document.querySelectorAll("button")].find(b => b.textContent.includes("Back")).click()')
  await until('return document.body.innerText.includes("Need a decision") && !!document.querySelector("[data-testid=deck-card]")')
  // Skip writes nothing and reveals the next card.
  await exec('document.querySelector("[data-testid=deck-skip]").click()')
  await until('return document.body.innerText.includes("Something else") && !document.body.innerText.includes("Need a decision")')
  assert.deepEqual(await exec('return window.calls'), [])
  await shot('02-after-skip')
  // A failed save leaves this card and shows the error.
  await exec('window.failNext=true; document.querySelector("[data-testid=deck-snooze]").click()')
  await until('return !!document.querySelector("[data-testid=deck-snooze-menu].snooze-menu") && [...document.querySelectorAll("[role=menuitem]")].some(b => b.textContent==="1 hour")')
  await shot('03-snooze-choices')
  // Cancel closes the choices and stays on this card.
  await exec('document.querySelector("[data-testid=snooze-cancel]").click()')
  await until('return !document.querySelector("[data-testid=deck-snooze-menu]") && document.body.innerText.includes("Something else")')
  // A tap on the card also closes the choices and stays on this card.
  await exec('document.querySelector("[data-testid=deck-snooze]").click()')
  await until('return !!document.querySelector("[data-testid=deck-snooze-menu].snooze-menu")')
  await exec('document.querySelector("[data-testid=deck-card]").click()')
  await until('return ![...document.querySelectorAll("[role=menuitem]")].some(b => b.textContent==="1 hour") && document.body.innerText.includes("Something else") && !document.body.innerText.includes("The full thread.")')
  await exec('document.querySelector("[data-testid=deck-snooze]").click()')
  await until('return [...document.querySelectorAll("[role=menuitem]")].some(b => b.textContent==="1 hour")')
  await exec('[...document.querySelectorAll("[role=menuitem]")].find(b => b.textContent==="1 hour").click()')
  await until('return document.body.innerText.includes("Could not snooze") && document.body.innerText.includes("Something else")')
  await shot('04-snooze-failed')
  // The same call succeeds, the Undo toast shows, and the next card is the done report.
  await exec('document.querySelector("[data-testid=deck-snooze]").click()')
  await until('return [...document.querySelectorAll("[role=menuitem]")].some(b => b.textContent==="1 hour")')
  await exec('[...document.querySelectorAll("[role=menuitem]")].find(b => b.textContent==="1 hour").click()')
  await until('return !!document.querySelector("[data-testid=undo-triage]") && document.body.innerText.includes("Shipped it")')
  const actions = await exec('return window.calls.map(b => b.action)')
  assert.deepEqual(actions, ['snooze', 'snooze'])
  assert.equal(await exec(`return window.st[${JSON.stringify(plain)}]`), 'snoozed')
  await shot('05-snoozed-undo')
  await exec('document.querySelector("[data-testid=deck-skip]").click()')
  await until('return document.body.innerText.includes("End of review, 2 left pending")')
  await shot('06-end-pending')
  await exec('document.querySelector("[data-testid=undo-triage]").click()')
  await until('return document.body.innerText.includes("End of review, 3 left pending")')
  assert.equal(await exec(`return window.st[${JSON.stringify(plain)}]`), 'needs_you')
  assert.deepEqual(await exec('return window.calls.map(b => b.action)'), ['snooze', 'snooze', 'undo'])
  await shot('07-after-undo')
  console.log('PASS deck', shots)
} finally {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {})
  for (const child of children) child.kill()
}
