// Actual compiled Svelte UI with public-data IPC fixtures. No signing/keyring calls.
// Run from the repository root after npm run build; needs Chromium/chromedriver.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
const children = []
let sid
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const driver = 'http://127.0.0.1:19535'
function start(command, args) { const child = spawn(command, args, { stdio: 'ignore' }); children.push(child) }
async function wd(method, path, body) {
  const response = await fetch(driver + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const result = await response.json()
  if (result.value?.error) throw Error(result.value.message)
  return result.value
}
const js = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args })
async function until(script) {
  for (let attempt = 0; attempt < 120; attempt++) { if (await js(script)) return; await sleep(100) }
  throw Error('Timed out: ' + script)
}
const fixture = `
window.desktop={enabled:true,state:'agent',holder:'first driver',epoch:'epoch-1',gen:4,display:{instance_id:'display-1'},resume_available:false,persist_ok:true};
window.frameMode='image'; window.frameCalls=0; window.stops=0; window.resumes=0;
const now=()=>new Date().toISOString();
function picture() {
 if (!window.jpeg) { const c=document.createElement('canvas'); c.width=1280;c.height=800; const x=c.getContext('2d');x.fillStyle='#432';x.fillRect(0,0,1280,800);window.jpeg=c.toDataURL('image/jpeg').split(',')[1]; }
 return {status:200,epoch:'epoch-1',gen:4,state:'agent',displayId:'display-1',ageMs:280,jpegBase64:window.jpeg};
}
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 switch(cmd){
 case 'app_info':return {version:'test',commit:'desktop-regression'};
 case 'config_get':return 'http://127.0.0.1:19536';
 case 'signing_status':return {saved:true,pubkey:'${'c'.repeat(64)}'};
 case 'device_status':return {paired:true,scope:'triage',label:'Fixture'};
 case 'api_changes':await new Promise(r=>setTimeout(r,1000));return {cursor:'x',dataCursor:'x',working:{generatedAt:now(),entries:[]}};
 case 'api_triage':return {revision:1,generatedAt:now(),needsYou:0,counts:{decisions:0,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[],threads:[]};
 case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
 case 'api_gx10':return {ok:false,stale:true};
 case 'api_version':return {version:'test',commit:'fixture'};
 case 'api_chat_config':return {ownerPubkey:'${'c'.repeat(64)}',mediaHost:'relay.example'};
 case 'desktop_status':{
  if(window.statusError)throw Error('status unavailable');
  const reply={status:200,body:{...window.desktop}};
  if(window.holdStatus){ window.holdStatus=false;return await new Promise(r=>window.releaseStatus=()=>r(reply)); }
  return reply;
 }
 case 'desktop_frame':{
  window.frameCalls++;
  if(window.frameMode==='error')throw Error('capture unavailable');
  if(window.frameMode==='empty')return {status:204,reason:'rate_limited',state:window.desktop.state};
  const reply=picture();
  if(window.frameMode==='hold'){window.frameMode='empty';return await new Promise(r=>window.releaseFrame=()=>r(reply));}
  return reply;
 }
 case 'desktop_stop':window.stops++;window.desktop={...window.desktop,state:'stopped',gen:window.desktop.gen+1};return {status:200,body:{ok:true,state:'stopped',persisted:true,draining:false}};
 case 'desktop_resume':window.resumes++;throw Error('Resume must not be called');
 default:throw Error('Unexpected IPC '+cmd);
 }
}};
`
async function open() {
  await wd('POST', `/session/${sid}/url`, { url: 'http://127.0.0.1:19536' })
  await until('return !!document.querySelector("[data-testid=desktop-open]")')
  await js('document.querySelector("[data-testid=desktop-open]").click()')
  await until('return !!document.querySelector("[data-testid=desktop-frame]")')
}
async function text() { return js('return document.body.innerText') }
try {
  start('chromedriver', ['--port=19535', '--allowed-ips=127.0.0.1'])
  start('python3', ['-m', 'http.server', '19536', '--bind', '127.0.0.1', '--directory', 'dist'])
  for (let n = 0; n < 50; n++) { try { if ((await fetch(driver + '/status')).ok) break } catch {} await sleep(100) }
  const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': { binary: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--window-size=1256,900', `--user-data-dir=/tmp/hive-desktop-regression-${process.pid}`] } } } })
  sid = session.sessionId
  await wd('POST', `/session/${sid}/goog/cdp/execute`, { cmd: 'Page.addScriptToEvaluateOnNewDocument', params: { source: fixture } })

  await open()
  await js("window.frameMode='empty';window.desktop={...window.desktop,epoch:'epoch-2',gen:1,holder:'second driver',display:{instance_id:'display-2'}}")
  await until("return document.body.innerText.includes('second driver')")
  assert.equal(await js('return !!document.querySelector("[data-testid=desktop-frame]")'), false)
  console.log('PASS old image removed after epoch/display change')

  await open()
  await js("window.frameMode='error'")
  await until("return document.body.innerText.includes('Picture unavailable')")
  assert.match(await text(), /updated [1-9]\d*s ago/)
  await sleep(2200)
  assert.equal(await js('return !!document.querySelector("[data-testid=desktop-frame]")'), false)
  assert.doesNotMatch(await text(), /updated 0s ago/)
  console.log('PASS retained image ages, exposes errors and expires')

  await open()
  await js("window.desktop={...window.desktop,state:'stopped',gen:5,persist_ok:false,egress_ok:false,uncontained:true,frame_capture:'unproven'};window.frameMode='empty'")
  await until("return document.body.innerText.includes('not fully contained')")
  assert.match(await text(), /Not saved yet/)
  assert.match(await text(), /Transport unavailable/)
  assert.match(await text(), /Picture capture is unproven/)
  assert.match(await text(), /owner resumes on the desktop host/)
  assert.equal(await js('return !!document.querySelector("[data-testid=desktop-resume]")'), false)
  await js('delete window.desktop.resume_available')
  await sleep(1200)
  assert.equal(await js('return !!document.querySelector("[data-testid=desktop-resume]")'), false)
  await wd('POST', `/session/${sid}/window/rect`, { width: 700, height: 663 })
  const stop = await js('const r=document.querySelector("[data-testid=desktop-stop]").getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:innerHeight}')
  assert(stop.top >= 0 && stop.bottom <= stop.height)
  console.log('PASS faults visible, Resume false/missing hidden, Stop visible at supported minimum')

  await open()
  await js("window.frameMode='hold'")
  await until('return !!window.releaseFrame')
  await js('document.querySelector("[data-testid=desktop-stop]").click()')
  await until("return document.body.innerText.includes('Stopped') && !document.querySelector('[data-testid=desktop-stop]').disabled")
  await js('window.releaseFrame()')
  await sleep(400)
  assert.equal(await js('return !!document.querySelector("[data-testid=desktop-frame]")'), false)
  assert.equal(await js('return window.stops'), 1)
  assert.equal(await js('return window.resumes'), 0)
  console.log('PASS late image after Stop discarded; one Stop, zero Resume calls')

  await open()
  await js('window.holdStatus=true')
  await until('return !!window.releaseStatus')
  await js('document.querySelector("[data-testid=desktop-stop]").click()')
  await until("return document.querySelector('h1').textContent==='Stopped'")
  await js('window.releaseStatus()')
  await sleep(400)
  assert.equal(await js("return document.querySelector('h1').textContent"), 'Stopped')
  console.log('PASS late status cannot undo observed Stop')

  await open()
  await js('window.statusError=true')
  await until("return document.body.innerText.includes('Last state may be out of date')")
  assert.equal(await js('return !!document.querySelector("[data-testid=desktop-frame]")'), false)
  assert.equal(await js('return document.querySelector("[data-testid=desktop-stop]").disabled'), false)
  console.log('PASS status failure shown without disabling Stop')
} finally {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {})
  for (const child of children) child.kill()
}
