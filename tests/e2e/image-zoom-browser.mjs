// The full-size image viewer in a real browser: buttons, keys, Ctrl+scroll (trackpad pinch),
// scrolling and dragging when zoomed, double-click, and two-finger pinch and double-tap on a
// touch screen. Public-data IPC fixture; no signing or keychain.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const SHOTS = process.env.HIVE_SHOTS ?? '/tmp/hive-image-zoom-shots'
const children = []
const run = (cmd, args) => { const p = spawn(cmd, args, { stdio: 'ignore' }); children.push(p); return p }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const driver = 'http://127.0.0.1:19565', page = 'http://127.0.0.1:19566'
const root = '3'.repeat(64), channel = '33333333-3333-4333-8333-333333333333', sha = 'ab'.repeat(32)
let sid
async function wd(method, path, body) {
  const r = await fetch(driver + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const v = await r.json(); if (v.value?.error) throw Error(v.value.message); return v.value
}
const exec = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args })
const cdp = (cmd, params) => wd('POST', `/session/${sid}/goog/cdp/execute`, { cmd, params })
async function until(script, why = script) { for (let n = 0; n < 80; n++) { if (await exec(script)) return; await wait(100) } throw Error('Timed out: ' + why) }
const shot = async (name) => { await wait(300); writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64')) }
const state = () => exec(`const v=document.querySelector('[data-testid=image-viewer]'),r=v.getBoundingClientRect(),m=getComputedStyle(v.querySelector('img')).transform.match(/matrix\\(([^)]+)\\)/);
  const t=m?m[1].split(',').map(Number):[1,0,0,1,0,0];
  return {z:Number(v.dataset.zoom),x:t[4],y:t[5],left:r.left,top:r.top,w:r.width,h:r.height,
    level:document.querySelector('[data-testid=image-zoom-level]').textContent,
    fitOff:document.querySelector('[data-testid=image-fit]').disabled,outOff:document.querySelector('[data-testid=image-zoom-out]').disabled}`)
async function zoomIs(test, why) {
  for (let n = 0; n < 40; n++) { const s = await state(); if (test(s)) return s; await wait(50) }
  assert.fail(`${why}: ${JSON.stringify(await state())}`)
}
const fitted = (why) => zoomIs((s) => s.z === 1 && s.x === 0 && s.y === 0 && s.level === 'Fitted', why)
const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra })
const touch = (type, points) => cdp('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
const key = (k) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, text: k }).then(() => cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k }))

const source = `
const now=()=>new Date().toISOString();
async function photo(){const c=new OffscreenCanvas(1600,1000),g=c.getContext('2d');
  const grad=g.createLinearGradient(0,0,1600,1000);grad.addColorStop(0,'#f80');grad.addColorStop(1,'#124');g.fillStyle=grad;g.fillRect(0,0,1600,1000);
  g.strokeStyle='#fff';g.lineWidth=4;for(let x=0;x<=1600;x+=100){g.beginPath();g.moveTo(x,0);g.lineTo(x,1000);g.stroke()}for(let y=0;y<=1000;y+=100){g.beginPath();g.moveTo(0,y);g.lineTo(1600,y);g.stroke()}
  g.fillStyle='#fff';g.font='bold 120px sans-serif';g.fillText('ZOOM ME',500,540);
  return await (await c.convertToBlob({type:'image/png'})).arrayBuffer()}
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{switch(cmd){
 case 'app_info':return {version:'test',commit:'image-zoom'};case 'config_get':return '${page}';
 case 'signing_status':return {saved:false,pubkey:null};case 'device_status':return {paired:false};
 case 'api_changes':await new Promise(r=>setTimeout(r,500));return {cursor:'c',dataCursor:'0',working:{generatedAt:now(),entries:[]}};
 case 'api_working':return {generatedAt:now(),entries:[]};
 case 'api_triage':return {revision:1,generatedAt:now(),needsYou:1,counts:{decisions:1,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:'${channel}',channelName:'general',channelType:'stream',status:'needs_you',counts:{needs_you:1,in_flight:0,snoozed:0,settled:0},lastAt:now()}],threads:[{rootId:'${root}',channelId:'${channel}',channelName:'general',channelType:'stream',rootAt:now(),rootSnippet:'Logo options',title:'Logo options',lastId:'${root}',lastAt:now(),lastLabel:'Alpha Bee',lastSnippet:'Here is the logo.',status:'needs_you',reportKind:'question',count:1}]};
 case 'api_agent_tiles':return {agents:[],uses:{}};case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
 case 'api_gx10':return {ok:false,stale:true};case 'api_version':return {version:'test',commit:'fixture'};
 case 'api_chat_config':return {ownerPubkey:'${'c'.repeat(64)}',mediaHost:'relay.example'};case 'api_members':return [];
 case 'api_thread':return {events:[{id:args.root,label:'Alpha Bee',createdAt:now(),content:'Here is the logo.\\n![logo](https://relay.example/media/${sha}.png)',mentionsOwner:true}],total:1,truncated:false};
 case 'api_media':return await photo();
 default:throw Error('Unexpected IPC '+cmd)}}};`

try {
  mkdirSync(SHOTS, { recursive: true })
  run(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver', ['--port=19565', '--allowed-ips=127.0.0.1'])
  run('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19566', '--strictPort'])
  for (let n = 0; n < 50; n++) { try { if ((await fetch(driver + '/status')).ok && (await fetch(page)).ok) break } catch { /* starting */ } await wait(100) }
  const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': { binary: process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900', `--user-data-dir=/tmp/hive-zoom-chrome-${process.pid}`] } } } })
  sid = session.sessionId
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source })
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await wd('POST', `/session/${sid}/url`, { url: page })
  await until(`return !!document.querySelector('[data-testid="thread-${root}"]')`, 'the thread card')
  await exec(`document.querySelector('[data-testid="thread-${root}"]').click()`)
  await until('return !!document.querySelector(".shots button img")', 'the photo preview')
  await exec('document.querySelector(".shots button").click()')
  await until('return document.querySelector("[data-testid=image-viewer]")?.getBoundingClientRect().width>0', 'the full-size viewer')

  // Opens with the whole photo in view, as large as the window allows, in the image's shape.
  let s = await fitted('opens fitted')
  assert.ok(s.w > 1000 && s.w <= 1280 && s.h <= 900 && Math.abs(s.w / s.h - 1.6) < 0.01, `fitted size ${s.w}x${s.h}`)
  assert.ok(s.fitOff && s.outOff, 'Fit and Zoom out wait until zoomed')
  // The photo fills its frame undistorted (the thumbnail's size limits must not reach it).
  const img = await exec('const r=document.querySelector("[data-testid=image-viewer] img").getBoundingClientRect();return {w:r.width,h:r.height}')
  assert.ok(Math.abs(img.w - s.w) < 1 && Math.abs(img.h - s.h) < 1, `photo ${img.w}x${img.h} in a ${s.w}x${s.h} frame`)
  await shot('fitted')
  const mid = { x: s.left + s.w / 2, y: s.top + s.h / 2 }

  // Buttons and keys zoom about the middle.
  await exec('document.querySelector("[data-testid=image-zoom-in]").click()')
  s = await zoomIs((v) => v.z === 1.5, 'Zoom in')
  assert.ok(Math.abs(s.x + s.w * 0.25) < 1 && Math.abs(s.y + s.h * 0.25) < 1, 'zoomed about the middle')
  assert.match(s.level, /^\d+%$/)
  await exec('document.querySelector("[data-testid=image-fit]").click()')
  await fitted('Fit')
  await key('+'); await zoomIs((v) => v.z === 1.5, '+ key')
  await key('-'); await fitted('- key')
  await key('='); await key('='); await zoomIs((v) => v.z === 2.25, '= key twice')
  await key('0'); await fitted('0 key')

  // Ctrl+scroll (how a trackpad pinch arrives) zooms about the pointer: the photo point under it stays put.
  const at = { x: s.left + s.w * 0.3, y: s.top + s.h * 0.4 }
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -60, modifiers: 2 })
  s = await zoomIs((v) => v.z > 1.5, 'Ctrl+scroll zooms in')
  const under = { x: (at.x - s.left - s.x) / s.z, y: (at.y - s.top - s.y) / s.z }
  assert.ok(Math.abs(under.x - s.w * 0.3) < 1.5 && Math.abs(under.y - s.h * 0.4) < 1.5, `pointer stays on the same spot: ${JSON.stringify(under)}`)
  await shot('zoomed')

  // Zoomed in, plain scrolling and dragging move the photo, but never past its edges.
  const before = s
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mid.x, y: mid.y, deltaX: 0, deltaY: 80 })
  s = await zoomIs((v) => v.y < before.y, 'scrolling moves the zoomed photo')
  await mouse('mouseMoved', mid.x, mid.y); await mouse('mousePressed', mid.x, mid.y, { clickCount: 1 })
  await mouse('mouseMoved', mid.x + 5000, mid.y + 5000, { buttons: 1 }); await mouse('mouseReleased', mid.x + 5000, mid.y + 5000, { clickCount: 1 })
  s = await zoomIs((v) => v.x === 0 && v.y === 0, 'dragging stops at the top-left edge')
  assert.ok(s.z > 1.5, 'dragging does not change the zoom')

  // Double-click fits a zoomed photo and zooms a fitted one about the click.
  const dbl = async (x, y) => { for (const c of [1, 2]) { await mouse('mousePressed', x, y, { clickCount: c }); await mouse('mouseReleased', x, y, { clickCount: c }) } }
  await dbl(mid.x, mid.y); await fitted('double-click on a zoomed photo')
  await dbl(mid.x, mid.y); await zoomIs((v) => v.z === 2.5, 'double-click on a fitted photo')
  await key('0'); await fitted('back to fitted')

  // A phone: the photo fits the narrow screen; two fingers pinch, one finger drags, double-tap toggles.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  s = await zoomIs((v) => v.z === 1 && v.w <= 390 && v.w > 250, 'fits a phone screen')
  const phoneImg = await exec('const r=document.querySelector("[data-testid=image-viewer] img").getBoundingClientRect();return {w:r.width,h:r.height}')
  assert.ok(Math.abs(phoneImg.w - s.w) < 1 && Math.abs(phoneImg.h - s.h) < 1, 'photo fills its frame on a phone')
  const c = { x: s.left + s.w / 2, y: s.top + s.h / 2 }
  await touch('touchStart', [[c.x - 30, c.y], [c.x + 30, c.y]])
  for (const d of [45, 60, 75, 90]) await touch('touchMove', [[c.x - d, c.y], [c.x + d, c.y]])
  await touch('touchEnd', [])
  s = await zoomIs((v) => v.z > 2.5, 'two-finger pinch zooms in')
  await shot('phone-pinched')
  const pinched = s
  await touch('touchStart', [[c.x, c.y]])
  for (const d of [10, 20, 30]) await touch('touchMove', [[c.x + d, c.y + d]])
  await touch('touchEnd', [])
  s = await zoomIs((v) => v.x > pinched.x && v.z === pinched.z, 'one finger drags the zoomed photo')
  for (let n = 0; n < 2; n++) { await touch('touchStart', [[c.x, c.y]]); await touch('touchEnd', []); await wait(80) }
  await fitted('double-tap on a zoomed photo')
  for (let n = 0; n < 2; n++) { await touch('touchStart', [[c.x, c.y]]); await touch('touchEnd', []); await wait(80) }
  await zoomIs((v) => v.z === 2.5, 'double-tap on a fitted photo')
  await touch('touchStart', [[c.x - 90, c.y], [c.x + 90, c.y]])
  for (const d of [70, 50, 30, 15]) await touch('touchMove', [[c.x - d, c.y], [c.x + d, c.y]])
  await touch('touchEnd', [])
  await fitted('pinching in zooms back out to fitted')
  await shot('phone-fitted')
  console.log(`PASS: image zoom — buttons, keys, Ctrl+scroll about the pointer, scroll/drag clamped, double-click, phone pinch/drag/double-tap. Shots in ${SHOTS}`)
} finally {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {})
  for (const child of children) child.kill()
}
