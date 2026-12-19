// The project carousel in a real browser, with a public-data IPC fixture. No signing or keychain.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const SHOTS = process.env.HIVE_SHOTS ?? '/tmp/hive-carousel-shots'
const children = []
const run = (cmd, args) => { const p = spawn(cmd, args, { stdio: 'ignore' }); children.push(p); return p }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const driver = 'http://127.0.0.1:19535', page = 'http://127.0.0.1:19536'
let sid
async function wd(method, path, body) {
  const r = await fetch(driver + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const v = await r.json(); if (v.value?.error) throw Error(v.value.message); return v.value
}
const exec = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args })
const cdp = (cmd, params) => wd('POST', `/session/${sid}/goog/cdp/execute`, { cmd, params })
async function until(script, why = script) { for (let n = 0; n < 60; n++) { if (await exec(script)) return; await wait(100) } throw Error('Timed out: ' + why) }
const shot = async (name) => { await wait(350); writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64')) }
const keys = { left: '', up: '', right: '', down: '', enter: '', escape: '' }
const press = (key) => wd('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'k', actions: [{ type: 'keyDown', value: keys[key] }, { type: 'keyUp', value: keys[key] }] }] })
const size = (width, height, mobile = false) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })
const click = (selector) => exec('document.querySelector(arguments[0]).click()', [selector])
/** Projects whose whole column is on screen, left to right. */
const onScreen = () => exec(`const t=document.querySelector('.lane').getBoundingClientRect();
  return [...document.querySelectorAll('.project')].filter(p=>{const r=p.getBoundingClientRect();return r.left>=t.left-2&&r.right<=t.right+2}).map(p=>p.dataset.testid.slice(8))`)
const showing = async (expected, why) => {
  for (let n = 0; n < 40; n++) { if (JSON.stringify(await onScreen()) === JSON.stringify(expected)) return; await wait(100) }
  assert.deepEqual(await onScreen(), expected, why)
}
const focused = () => exec('return document.activeElement?.dataset?.root ?? null')

const source = `
const now=Date.now(), ago=m=>new Date(now-m*60000).toISOString();
const T=(p,n,min,status,kind,label,title,snippet,more={})=>({rootId:p+n,channelId:p,channelName:p,channelType:p==='bee'?'dm':'stream',rootAt:ago(min+5),rootSnippet:title,title,lastId:p+n,lastAt:ago(min),lastLabel:label,lastSnippet:snippet,status,reportKind:kind,count:3,...more});
window.threads=[
 T('buzz-ui',1,2,'needs_you','question','Alpha Bee','Agent tile quota display concept','Keep the glow on the border as well?'),
 T('buzz-ui',2,9,'needs_you','review','Beta Bee','Daily agent CLI version updates','The update report is ready to review.'),
 T('buzz-ui',3,17,'in_flight',null,'Gamma Bee','Swiping cards for Hive','Checking the swipe gesture on iPhone.'),
 ...Array.from({length:9},(_,i)=>T('buzz-ui',4+i,42+i*20,'needs_you','done','Delta Bee','Finished job '+(i+1),'Both buttons passed the keyboard checks.')),
 T('queue',1,4,'needs_you','review','Echo Bee','Jobs for today','Three suggestions are ready for approval.'),
 T('queue',2,12,'in_flight',null,'Beta Bee','New project walkthrough','Testing the first message on each client.',{waiting:{since:ago(90),due:ago(30),overdue:true,source:'x'}}),
 T('queue',3,60*24*4,'needs_you',null,'Echo Bee','An old thread nobody tagged and whose title is long enough to need a second line on a narrow column','Still open.'),
 T('general',1,6,'needs_you','done','Gamma Bee','First run guide','The guide now covers the first reply.'),
 T('general',2,15,'needs_you','question','Delta Bee','Tablet layout','Keep two columns in portrait?'),
 T('shed',1,50,'in_flight',null,'Delta Bee','Compare two kits','Waiting for the second quote.'),
 T('bee',1,70,'needs_you','question','Foxtrot Bee','A direct message','Can you look at this?'),
 T('date',1,90,'needs_you','done','Beta Bee','Safety pack','Ready.')];
const C=(id,min,status,type='stream')=>({channelId:id,channelName:id,channelType:type,status,counts:{needs_you:0,in_flight:0,snoozed:0,settled:0},lastAt:ago(min)});
window.channels=[C('buzz-ui',2,'needs_you'),C('queue',4,'needs_you'),C('general',6,'needs_you'),C('shed',50,'in_flight'),C('bee',70,'needs_you','dm'),C('date',90,'needs_you'),
 C('settled-today',30,'settled'),C('quiet-one',60*24*20,'settled'),C('quiet-two',60*24*30,'settled')];
window.entries=[{channelId:'buzz-ui',rootId:'buzz-ui3',pubkey:'${'a'.repeat(64)}',expiresAt:new Date(now+3600000).toISOString()}];
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{switch(cmd){
 case 'app_info':return {version:'test',commit:'carousel'};case 'config_get':return '${page}';case 'signing_status':return {saved:false,pubkey:null};
 case 'device_status':return {paired:true,scope:'triage'};
 case 'api_changes':await new Promise(r=>setTimeout(r,200));return {cursor:String(Math.random()),dataCursor:String(window.version??0),working:{generatedAt:new Date().toISOString(),entries:window.entries}};
 case 'api_triage':return {revision:1,generatedAt:new Date().toISOString(),needsYou:window.threads.filter(t=>t.status==='needs_you').length,counts:{decisions:6,done:11,unclassified:0,waiting:1,seedsDue:0},channels:window.channels,threads:window.threads};
 case 'api_desktop_status':case 'desktop_status':return {status:200,body:{enabled:true,state:'agent',holder:'Alpha Bee',epoch:'e',gen:1}};
 case 'api_gx10':return {ok:true,stale:false,gpuPercent:68,collectedAt:new Date().toISOString()};
 case 'api_version':return {version:'test',commit:'fixture'};case 'api_chat_config':return {ownerPubkey:'${'c'.repeat(64)}',mediaHost:'relay.example'};
 case 'api_members':return [];case 'api_thread':return {events:[{id:args.root,label:'Alpha Bee',createdAt:ago(2),content:'Hello.',mentionsOwner:false}],total:1,truncated:false};
 default:throw Error('Unexpected IPC '+cmd)}}};`

try {
  mkdirSync(SHOTS, { recursive: true })
  run(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver', ['--port=19535', '--allowed-ips=127.0.0.1'])
  run('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19536', '--strictPort'])
  for (let n = 0; n < 50; n++) { try { if ((await fetch(driver + '/status')).ok && (await fetch(page)).ok) break } catch { /* starting */ } await wait(100) }
  const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': { binary: process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900', `--user-data-dir=/tmp/hive-carousel-chrome-${process.pid}`] } } } })
  sid = session.sessionId
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source })
  await size(1280, 900)
  await wd('POST', `/session/${sid}/url`, { url: page })
  await until('return !!document.querySelector("[data-working=true].thread-card")', 'a working thread card')

  // Desktop: several projects side by side, newest first, closed ones left out.
  await showing(['buzz-ui', 'queue', 'general'].concat((await onScreen()).length === 4 ? ['shed'] : []), 'newest projects first')
  const perPage = (await onScreen()).length
  assert.ok(perPage >= 3, 'a 1280 px window shows at least three projects')
  assert.equal(await exec('return document.querySelectorAll(".project").length'), 6, 'only projects with something open')
  assert.equal(await exec('return document.querySelector("[data-testid=project-range]").textContent'), `1–${perPage} of 6`)
  assert.equal(await exec('return document.querySelector("[data-testid=desktop-open]").getAttribute("aria-label")'), 'Desktop, Agent · Alpha Bee')
  assert.match(await exec('return document.querySelector("[data-testid=quiet-projects]").textContent'), /2/)
  assert.equal(await exec('return document.querySelector("[data-testid=tab-buzz-ui] .badge").textContent'), '11')
  assert.match(await exec('return document.querySelector("[data-testid=tab-queue]").textContent'), /\+1 old/)
  // As on a phone, the project names are tabs on the All projects line, and those on screen are highlighted.
  const tabsShown = () => exec('return [...document.querySelectorAll("[role=tab][aria-selected=true]")].map(t=>t.dataset.testid.slice(4))')
  assert.deepEqual(await tabsShown(), await onScreen())
  assert.ok(await exec('const a=document.querySelector("[data-testid=all-projects]").getBoundingClientRect(),t=document.querySelector("[data-testid=tab-buzz-ui]").getBoundingClientRect(),l=document.querySelector(".lane").getBoundingClientRect();return Math.abs((a.top+a.bottom)/2-(t.top+t.bottom)/2)<4&&t.bottom<=l.top'), 'tabs share the All projects row, above the columns')
  assert.equal(await exec('return document.querySelector("[data-testid=project-buzz-ui] .head").textContent.trim()'), '12 open threads · Project tools')
  assert.equal(await exec('return document.querySelector("[data-testid=thread-queue2] .status").textContent.trim()'), 'Waiting too long')
  assert.notEqual(await exec('return getComputedStyle(document.querySelector("[data-testid=thread-buzz-ui3]")).boxShadow'), 'none', 'working card glows')
  assert.equal(await exec('return getComputedStyle(document.querySelector("[data-testid=thread-buzz-ui1]")).boxShadow'), 'none')
  await shot('desktop')

  // Home in front holds still: a reply in a far project, a reply to a lower thread, a new thread and a
  // project that closes all leave the card under the pointer where it is. Coming back sorts again.
  const under = () => exec('const r=window.spot;return document.elementFromPoint(r.x,r.y)?.closest("[data-root]")?.dataset.root??null')
  await wait(2300)
  await exec('const r=document.querySelector("[data-testid=thread-general1]").getBoundingClientRect();window.spot={x:r.left+r.width/2,y:r.top+r.height/2}')
  assert.equal(await under(), 'general1')
  await exec('window.savedThreads=window.threads;window.savedChannels=structuredClone(window.channels)')
  const at = () => exec('return new Date().toISOString()')
  await exec('const t=arguments[0];window.channels.find(c=>c.channelId==="date").lastAt=t;window.threads=window.threads.filter(x=>x.channelId!=="queue").map(x=>x.rootId==="general2"?{...x,lastAt:t}:x).concat({...window.threads.find(x=>x.rootId==="general1"),rootId:"general9",lastId:"general9",title:"Just arrived",lastAt:t});window.version=(window.version??0)+1', [await at()])
  await until('return !!document.querySelector("[data-testid=thread-general9]")', 'the new thread arrives')
  await wait(500)
  assert.equal(await under(), 'general1', 'the same thread is still under the pointer')
  assert.deepEqual(await exec('return [...document.querySelectorAll("[data-testid=project-general] [data-root]")].map(c=>c.dataset.root)'), ['general1', 'general2', 'general9'], 'a new thread joins at the end')
  assert.deepEqual(await exec('return [...document.querySelectorAll(".project")].map(p=>p.dataset.testid.slice(8))'), ['buzz-ui', 'queue', 'general', 'shed', 'bee', 'date'], 'projects keep their places, even a closed one')
  assert.deepEqual(await exec('return [...document.querySelectorAll("[data-testid=project-queue] [data-root]")].map(c=>c.dataset.root+":"+c.querySelector(".status").textContent.trim())'), ['queue1:Closed', 'queue2:Closed', 'queue3:Closed'], 'closed threads keep their places and say so')
  assert.match(await exec('return document.querySelector("[data-testid=project-queue] .head").textContent'), /^\s*0 open threads/)
  await shot('held')
  await click('[data-testid=thread-general1]')
  await until('return !!document.querySelector("[data-testid=thread-subject]")')
  await press('escape')
  await until('return !!document.querySelector(".lane")')
  assert.deepEqual(await exec('return [...document.querySelectorAll(".project")].map(p=>p.dataset.testid.slice(8))'), ['date', 'buzz-ui', 'general', 'shed', 'bee'], 'back on home, newest first and the closed one gone')
  // On a phone: a first reply, and a thread above that closes, leave every card exactly where it was.
  const tap = async (x, y) => { await wd('POST', `/session/${sid}/actions`, { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] }) }
  const spots = (p) => exec('return Object.fromEntries([...document.querySelectorAll(`[data-testid=project-${arguments[0]}] [data-root]`)].map(c=>{const r=c.getBoundingClientRect();return [c.dataset.root,[r.x,r.y,r.width,r.height]]}))', [p])
  const opened = () => exec('return !!document.querySelector("[data-testid=thread-subject]")')
  await size(390, 844, true)
  await exec('window.threads=window.savedThreads.map(x=>x.rootId==="buzz-ui1"?{...x,lastSnippet:x.title}:x);window.channels=window.savedChannels;window.version++')
  await click('[data-testid=all-projects]'); await wait(1500); await press('escape')
  await until('return !!document.querySelector("[data-testid=thread-buzz-ui3]")'); await click('[data-testid=tab-buzz-ui]'); await wait(2500)
  const still = await spots('buzz-ui')
  await exec('window.threads=window.threads.filter(x=>x.rootId!=="buzz-ui2").map(x=>x.rootId==="buzz-ui1"?{...x,lastSnippet:"The first reply"}:x);window.version++')
  await until('return document.querySelector("[data-testid=thread-buzz-ui1]").textContent.includes("The first reply")&&document.querySelector("[data-testid=thread-buzz-ui2]").textContent.includes("Closed")', 'the reply and the closed thread show')
  assert.deepEqual(await spots('buzz-ui'), still, 'every card has the same place and height')
  await shot('phone-held')
  const [x, y, w] = still['buzz-ui3']
  await tap(x + w / 2, y + 4)
  await until('return !!document.querySelector("[data-testid=thread-subject]")')
  assert.match(await exec('return document.querySelector("[data-testid=thread-subject]").textContent'), /Swiping cards/, 'a tap at the very top of a card opens that card')
  await press('escape'); await until('return !!document.querySelector("[data-testid=thread-buzz-ui3]")')
  assert.equal(await exec('return !!document.querySelector("[data-testid=thread-buzz-ui2]")'), false, 'back on home, the closed one is gone')

  // Before home holds still, or when a line above appears, the cards can move: a tap straight after opens nothing.
  await click('[data-testid=tab-buzz-ui]'); await wait(2500)
  const onto = await spots('buzz-ui')
  await exec(`window.dispatchEvent(new Event('blur'));const t=new Date().toISOString();window.threads=window.threads.map(x=>x.rootId==='buzz-ui3'?{...x,lastAt:t}:x);window.version++`)
  await until('return document.querySelector("[data-testid=project-buzz-ui] [data-root]").dataset.root==="buzz-ui3"', 'an unheld home sorts')
  await tap(onto['buzz-ui1'][0] + 60, onto['buzz-ui1'][1] + 20); await wait(100)
  assert.equal(await opened(), false, 'a tap right after a move opens nothing')
  assert.equal(await exec("return JSON.parse(localStorage.getItem('hive.thread-trace.v1')).some(r => r.step === 'ignored' && r.thread && r.previousSlot && r.thread !== r.previousSlot && r.movementMS <= 500)"), true)
  await wait(600)
  await tap(onto['buzz-ui1'][0] + 60, onto['buzz-ui1'][1] + 20)
  await until('return !!document.querySelector("[data-testid=thread-subject]")', 'and the next tap opens what is there')
  assert.match(await exec('return document.querySelector("[data-testid=thread-subject]").textContent'), /Swiping cards/)
  await press('escape'); await until('return !!document.querySelector(".lane")')
  await size(1280, 900)
  await exec('window.dispatchEvent(new Event("focus"))')

  // Everything below checks a window that is not in use, which still sorts itself as activity arrives.
  await exec('setInterval(()=>window.dispatchEvent(new Event("blur")),50);window.threads=window.savedThreads;window.channels=window.savedChannels;window.version++')
  await until('return [...document.querySelectorAll(".project")].map(p=>p.dataset.testid.slice(8)).join()==="buzz-ui,queue,general,shed,bee,date"', 'an unused window sorts live')
  await click('[data-testid=tab-buzz-ui]')
  await showing(['buzz-ui', 'queue', 'general', 'shed'].slice(0, perPage))

  // Arrows page to the end and stop there.
  await click('[aria-label="Next projects"]')
  await showing(['buzz-ui', 'queue', 'general', 'shed', 'bee', 'date'].slice(6 - perPage), 'next page ends on the last project')
  assert.equal(await exec('return document.querySelector("[aria-label=\\"Next projects\\"]").disabled'), true)
  await click('[aria-label="Previous projects"]')
  await showing(['buzz-ui', 'queue', 'general', 'shed'].slice(0, perPage))

  // A tab on screen moves nothing; one off screen brings its project in, no further than needed.
  await click('[data-testid=tab-queue]'); await wait(800)
  await showing(['buzz-ui', 'queue', 'general', 'shed'].slice(0, perPage), 'a tab on screen moves nothing')
  await click('[data-testid=tab-date]')
  await showing(['buzz-ui', 'queue', 'general', 'shed', 'bee', 'date'].slice(6 - perPage), 'a tab off screen brings its project in')
  assert.deepEqual(await tabsShown(), await onScreen())
  await click('[data-testid=tab-buzz-ui]')
  await showing(['buzz-ui', 'queue', 'general', 'shed'].slice(0, perPage))

  // Keyboard: down into the threads, right to the next project, Enter opens.
  await press('down'); assert.equal(await focused(), 'buzz-ui1')
  await press('down'); assert.equal(await focused(), 'buzz-ui2')
  await press('right'); assert.equal(await focused(), 'queue2')
  await press('up'); assert.equal(await focused(), 'queue1')
  for (let n = 0; n < 5; n++) await press('right')
  assert.equal(await focused(), 'date1', 'keys reach projects off screen')
  await until('const r=document.activeElement.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth', 'the focused card scrolls into view')
  await press('enter')
  await until('return !!document.querySelector("[data-testid=thread-subject]")')
  await press('escape')
  await until('return !!document.querySelector(".lane")')
  assert.ok((await onScreen()).includes('date'), 'back returns to the same projects')
  await click('[aria-label="Previous projects"]')

  // New activity moves projects: the selected card stays on screen, and Enter opens it.
  const inView = () => exec('const c=document.activeElement;if(!c?.dataset.root)return false;const r=c.getBoundingClientRect(),l=document.querySelector(".lane").getBoundingClientRect(),t=c.closest(".threads").getBoundingClientRect();return r.left>=l.left-2&&r.right<=l.right+2&&r.top>=t.top-2&&r.bottom<=t.bottom+2')
  const backHome = async () => { await press('escape'); await until('return !!document.querySelector(".lane")') }
  const lead = async (id) => { while ((await exec('return document.querySelector("[aria-label=\\"Previous projects\\"]").disabled')) === false) { await click('[aria-label="Previous projects"]'); await wait(100) } for (let n = 0; n < 40 && (await onScreen())[0] !== id; n++) await wait(100); assert.equal((await onScreen())[0], id); await wait(800) }
  await exec('window.savedThreads=window.threads;window.savedChannels=structuredClone(window.channels);window.savedEntries=window.entries')
  const restore = async () => { await exec('window.threads=window.savedThreads;window.channels=structuredClone(window.savedChannels);window.entries=window.savedEntries;window.version=(window.version??0)+1'); await until('return [...document.querySelectorAll(".project")].map(p=>p.dataset.testid.slice(8)).join()==="buzz-ui,queue,general,shed,bee,date"&&[...document.querySelectorAll(".project [data-root]")].map(c=>c.dataset.root).sort().join()===window.savedThreads.map(t=>t.rootId).sort().join()', 'the fixture is back') }
  await lead('buzz-ui')
  await press('down'); for (let n = 0; n < 3; n++) await press('right')
  assert.equal(await focused(), 'shed1')
  await exec('window.channels.find(c=>c.channelId==="date").lastAt=new Date().toISOString();window.version=(window.version??0)+1')
  await until('return document.querySelector(".project").dataset.testid==="project-date"', 'date is now the newest')
  await wait(400)
  assert.equal(await focused(), 'shed1', 'the selection survives the move')
  assert.ok(await inView(), 'the selected card is still on screen')
  // Its own project moving to the front moves the card on the page, which drops its focus.
  await exec('window.channels.find(c=>c.channelId==="shed").lastAt=new Date(Date.now()+1000).toISOString();window.version++')
  await until('return document.querySelector(".project").dataset.testid==="project-shed"', 'shed is now the newest')
  await wait(400)
  assert.equal(await focused(), 'shed1'); assert.ok(await inView())
  await press('enter')
  await until('return document.querySelector("[data-testid=thread-subject]")?.textContent.includes("Compare two kits")', 'Enter opens the selected thread')
  await backHome(); await restore()

  // Threads arriving above the selected card push it down, not out of sight.
  await lead('buzz-ui')
  for (let n = 0; n < 5; n++) await press('down')
  assert.equal(await focused(), 'buzz-ui5')
  await exec('window.threads=[...Array.from({length:6},(_,i)=>({...window.threads[0],rootId:"new"+i,lastId:"new"+i,lastAt:new Date().toISOString()})),...window.threads];window.version++')
  await until('return !!document.querySelector("[data-testid=thread-new5]")')
  await wait(400)
  assert.equal(await focused(), 'buzz-ui5'); assert.ok(await inView(), 'still on screen below the new threads')

  // A shorter window cuts the column off: the selected card scrolls back into sight, and Enter opens it.
  await restore(); await lead('buzz-ui')
  const inWindow = () => exec('const c=document.activeElement;if(!c?.matches("[data-root], .head"))return false;const r=c.getBoundingClientRect(),t=c.closest(".threads")?.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&(!t||r.top>=t.top-2&&r.bottom<=t.bottom+2)')
  const top = async () => { await exec('document.activeElement.blur();document.querySelector("[data-testid=project-buzz-ui] .threads").scrollTop=0;document.querySelector(".home").scrollTop=0'); await wait(100) }
  await size(1400, 900); await top()
  for (let n = 0; n < 5; n++) await press('down')
  assert.equal(await focused(), 'buzz-ui5')
  for (const height of [600, 380]) {
    await size(1400, height); await wait(1000)
    assert.equal(await focused(), 'buzz-ui5'); assert.ok(await inWindow(), `the selected card is on screen at height ${height}`)
  }
  // Scrolling all of Home away from it lets go of the card.
  await exec('const h=document.querySelector(".home");h.scrollTop=0')
  await until('return document.activeElement===document.body', 'a card below the window lets go')
  await size(1400, 600); await lead('buzz-ui'); await top()
  for (let n = 0; n < 5; n++) await press('down')
  await size(1400, 900); await size(1400, 600); await wait(1000)
  await press('enter')
  await until('return document.querySelector("[data-testid=thread-subject]")?.textContent.includes("Finished job 2")', 'Enter opens the card on screen')
  await backHome(); await size(1400, 900); await lead('buzz-ui'); await top()

  // From a project's heading the arrows go to the next heading, so it never stays behind off screen.
  const headed = () => exec('const c=document.activeElement;return c?.matches(".head")?c.closest(".project").dataset.testid.slice(8):null')
  await press('down'); await press('up'); assert.equal(await headed(), 'buzz-ui')
  for (const id of ['queue', 'general', 'shed', 'bee', 'date', 'date']) {
    await press('right'); await wait(900)
    assert.equal(await headed(), id); assert.ok(await inWindow(), `the heading of ${id} is on screen`)
  }
  await press('enter')
  await until('return document.querySelector("h1").textContent==="#date"||document.querySelector("h1").textContent.includes("date")', 'Enter opens the project on screen')
  await backHome()
  // New activity moves its project: the heading keeps the keys and stays on screen.
  await lead('buzz-ui'); await press('down'); await press('up'); assert.equal(await headed(), 'buzz-ui')
  for (let n = 0; n < 3; n++) await press('right')
  await wait(900); assert.equal(await headed(), 'shed')
  for (const id of ['date', 'shed']) {
    await exec(`window.channels.find(c=>c.channelId==="${id}").lastAt=new Date(Date.now()+${id === 'shed' ? 2000 : 1000}).toISOString();window.version=(window.version??0)+1`)
    await until(`return document.querySelector(".project").dataset.testid==="project-${id}"`)
    await wait(400)
    assert.equal(await headed(), 'shed'); assert.ok(await inWindow(), 'the heading is still on screen')
  }
  // Paged away by hand, it lets go, and Enter opens nothing.
  await restore(); await lead('buzz-ui'); await top()
  await press('down'); await press('up'); assert.equal(await headed(), 'buzz-ui')
  await exec('const l=document.querySelector(".lane");l.scrollTo({left:l.scrollWidth,behavior:"instant"})')
  await until('return document.activeElement===document.body', 'a heading scrolled away lets go')
  await press('enter'); await wait(300)
  assert.ok(await exec('return !!document.querySelector(".lane")'), 'Enter stays on home')
  await size(1280, 900); await lead('buzz-ui')
  for (let n = 0; n < 5; n++) await press('down')

  // Scrolled away by hand, a card is no longer selected: Enter opens nothing.
  await exec('const t=document.querySelector("[data-testid=project-buzz-ui] .threads");t.scrollTop=t.scrollHeight')
  await until('return document.activeElement===document.body', 'a card scrolled out of its column lets go')
  await press('enter'); await wait(300)
  assert.ok(await exec('return !!document.querySelector(".lane")'), 'Enter stays on home')
  await restore()
  await exec('document.querySelector("[data-testid=project-buzz-ui] .threads").scrollTop=0'); await wait(100)
  await press('down'); assert.equal(await focused(), 'buzz-ui1')
  await exec('const l=document.querySelector(".lane");l.scrollTo({left:l.scrollWidth,behavior:"instant"})')
  await until('return document.activeElement===document.body', 'a project scrolled away lets go')
  await lead('buzz-ui')

  // A project with a working agent and no threads yet does not stop the arrows.
  await exec('window.threads=window.threads.filter(t=>t.channelId!=="queue");window.entries=[{...window.entries[0],channelId:"queue",rootId:"elsewhere"}];window.version++')
  await until('return document.querySelectorAll("[data-testid=project-queue] .thread-card").length===0&&!!document.querySelector("[data-testid=project-queue][data-working]")', 'queue is working with nothing open')
  await press('down'); assert.equal(await focused(), 'buzz-ui1')
  await press('right'); assert.equal(await focused(), 'general1', 'right crosses the empty project')
  await press('left'); assert.equal(await focused(), 'buzz-ui1', 'and left crosses back')
  // Empty at the far end: still reachable, with nothing selected there.
  await exec('window.threads=window.threads.filter(t=>t.channelId!=="date"&&t.channelId!=="bee");window.entries=["queue","bee","date"].map(c=>({...window.entries[0],channelId:c,rootId:"elsewhere"}));window.version++')
  await until('return document.querySelectorAll("[data-testid=project-date] .thread-card, [data-testid=project-bee] .thread-card").length===0')
  for (let n = 0; n < 2; n++) await press('right')
  assert.equal(await focused(), 'shed1')
  await press('right')
  await until('return document.querySelector("[aria-label=\\"Next projects\\"]").disabled', 'the last, empty project comes on screen')
  assert.equal(await focused(), null)
  // Empty in front: down starts at the first thread there is.
  await restore(); await lead('buzz-ui')
  await exec('window.threads=window.threads.filter(t=>t.channelId!=="buzz-ui");window.version++')
  await until('return document.querySelectorAll("[data-testid=project-buzz-ui] .thread-card").length===0')
  await exec('document.activeElement.blur()')
  await press('down'); assert.equal(await focused(), 'queue1')
  await restore(); await lead('buzz-ui')

  // Each project keeps its place after opening a thread.
  await exec('document.querySelector("[data-testid=project-buzz-ui] .threads").scrollTop=300')
  await wait(100)
  await click('[data-testid=thread-buzz-ui6]')
  await until('return !!document.querySelector("[data-testid=thread-subject]")')
  await press('escape')
  await until('return !!document.querySelector(".lane")')
  assert.equal(await exec('return document.querySelector("[data-testid=project-buzz-ui] .threads").scrollTop'), 300)
  assert.equal(await exec('return document.querySelector("[data-testid=project-general] .threads").scrollTop'), 0)

  // Project page and All projects.
  await click('[data-testid=project-buzz-ui] .head')
  await until('return document.querySelector("h1").textContent==="#buzz-ui"')
  assert.equal(await exec('return document.querySelectorAll(".thread-card").length'), 12)
  assert.ok(await exec('return [...document.querySelectorAll("button")].some(b=>b.textContent==="Canvas")'))
  await shot('project')
  await press('escape')
  await until('return !!document.querySelector("[data-testid=all-projects]")')
  await click('[data-testid=all-projects]')
  await until('return !!document.querySelector("[data-testid=row-quiet-one]")')
  assert.equal(await exec('return document.querySelectorAll("[data-testid^=row-]").length'), 9, 'every project is listed once')
  await shot('all-projects')
  await click('[data-testid=row-bee]')
  await until('return !!document.querySelector(".lane")')
  assert.ok((await onScreen()).includes('bee'), 'All projects jumps to the project on home')
  await click('[data-testid=all-projects]')
  await until('return !!document.querySelector("[data-testid=row-settled-today]")')
  await click('[data-testid=row-settled-today]')
  await until('return document.querySelector("h1").textContent==="#settled-today"', 'a closed project opens its page')
  await press('escape'); await press('escape')

  // Phone: one project, tabs, swipe.
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await size(390, 844, true)
  await until('return !!document.querySelector("[role=tab]")')
  await click('[data-testid=tab-buzz-ui]')
  await showing(['buzz-ui'])
  await exec('document.querySelector("[data-testid=project-buzz-ui] .threads").scrollTop=0')
  await shot('phone')
  const track = await exec('const r=document.querySelector(".lane").getBoundingClientRect();return {x:r.left+r.width*.8,y:r.top+r.height*.5,w:r.width*.7}')
  const swipe = async (dx) => {
    const x = dx < 0 ? track.x : 60, touch = (type, at) => cdp('Input.dispatchTouchEvent', { type, touchPoints: at === null ? [] : [{ x: at, y: track.y }] })
    await touch('touchStart', x)
    for (let n = 1; n <= 10; n++) { await touch('touchMove', x + (dx * n) / 10); await wait(16) }
    await touch('touchEnd', null)
  }
  await swipe(-track.w)
  await showing(['queue'], 'a swipe moves one project')
  assert.equal(await exec('return document.querySelector("[role=tab][aria-selected=true]").dataset.testid'), 'tab-queue')
  await swipe(track.w)
  await showing(['buzz-ui'])
  assert.equal(await exec('return document.documentElement.scrollWidth<=innerWidth'), true, 'no sideways page scroll')

  // New activity reorders projects: the phone stays on the one being read.
  await exec('const c=window.channels.find(c=>c.channelId==="shed");c.lastAt=new Date().toISOString();window.version=1001')
  await until('return document.querySelector("[role=tab]").dataset.testid==="tab-shed"', 'shed is now the newest')
  await showing(['buzz-ui'], 'still on the project being read')
  // Settling its last thread moves on to a neighbour.
  await click('[data-testid=tab-shed]'); await showing(['shed'])
  await exec('window.threads=window.threads.filter(t=>t.channelId!=="shed");window.version=1002')
  await until('return !document.querySelector("[data-testid=tab-shed]")')
  await showing(['buzz-ui'], 'the next project takes its place')

  // On its side there is little height left: the page scrolls instead of hiding the threads.
  await size(844, 390, true)
  await until('return document.querySelector(".home").scrollHeight>document.querySelector(".home").clientHeight')
  assert.ok(await exec('return document.querySelector(".carousel").clientHeight>=300'))
  await shot('phone-landscape')

  await size(1280, 900)
  await exec('document.documentElement.dataset.theme="light"')
  await shot('desktop-light')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  assert.equal(await exec('return getComputedStyle(document.querySelector(".working-bars rect")).animationName'), 'none')
  // Nothing open at all still leaves a way to every project.
  await exec('window.threads=[];window.entries=[];window.version=1003')
  await until('return !document.querySelector(".project")')
  assert.ok(await exec('return /Nothing open/.test(document.querySelector(".carousel").textContent)&&!!document.querySelector("[data-testid=all-projects]")'))
  console.log(`PASS: ${perPage} columns on desktop; paging, keyboard, swipe, tabs; place kept per project; reorder and close; All projects; short screens. Shots in ${SHOTS}`)
} finally {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {})
  for (const child of children) child.kill()
}
