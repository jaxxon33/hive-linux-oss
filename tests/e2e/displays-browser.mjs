// The TVs screen and Show on TV in the compiled UI, with fixture replies. No signing or keyring calls.
// Run from the repository root after npm run build; needs Chromium/chromedriver.
// SHOTS=<dir> also saves pictures of each step.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const children = []
let sid
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const driver = 'http://127.0.0.1:19575'
const app = 'http://127.0.0.1:19576'
function start(command, args) { const child = spawn(command, args, { stdio: 'ignore' }); children.push(child) }
async function wd(method, path, body) {
  const response = await fetch(driver + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const result = await response.json()
  if (result.value?.error) throw Error(result.value.message)
  return result.value
}
const js = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args })
async function until(script) {
  for (let attempt = 0; attempt < 80; attempt++) { if (await js(script)) return; await sleep(100) }
  throw Error('Timed out: ' + script + '\n' + await js('return document.body.innerText'))
}
const click = id => js(`document.querySelector('[data-testid="${id}"]').click()`)
const type = (id, text) => js(`const e=document.querySelector('[data-testid="${id}"]');e.value=arguments[0];e.dispatchEvent(new Event('input',{bubbles:true}))`, [text])
const text = () => js('return document.body.innerText')
async function shot(name) { if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64')) }

const ROOT = '1'.repeat(64)
const CHANNEL = '11111111-1111-4111-8111-111111111111'
const fixture = `
window.calls=[]; window.access=Number(sessionStorage.getItem('access')||200);
window.list=[
 {id:'bridge-lounge',name:'Lounge TV',canPower:true,canEdit:false,state:'offline',detail:'Off',showing:null},
 {id:'kitchen',name:'Kitchen tablet',canPower:false,canEdit:true,state:'ready',detail:'Ready',showing:null}];
const now=()=>new Date().toISOString();
const thread={rootId:'${ROOT}',channelId:'${CHANNEL}',channelName:'general',channelType:'stream',rootAt:now(),rootSnippet:'Status board',title:'Status board',lastId:'${ROOT}',lastAt:now(),lastLabel:'Ada',lastSnippet:'Status board',status:'needs_you',reportKind:'question',count:1};
window.__TAURI_INTERNALS__={transformCallback:()=>0,invoke:async(cmd,args)=>{
 switch(cmd){
 case 'app_info':return {version:'test',commit:'displays'};
 case 'config_get':return '${app}';
 case 'signing_status':return {saved:true,pubkey:'${'c'.repeat(64)}'};
 case 'device_status':return {paired:true,scope:'triage',label:'Fixture'};
 case 'api_changes':await new Promise(r=>setTimeout(r,1000));return {cursor:'x',dataCursor:'x',working:{generatedAt:now(),entries:[]}};
 case 'api_triage':return {revision:1,generatedAt:now(),needsYou:1,counts:{decisions:1,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:'${CHANNEL}',channelName:'general',channelType:'stream',status:'needs_you',counts:{needs_you:1,in_flight:0,snoozed:0,settled:0},lastAt:now()}],threads:[thread]};
 case 'api_thread':return {events:[{id:args.root,label:'Ada',createdAt:now(),content:'The [status board](https://status.example/wall) and the [plan](https://plan.example/) are up.',mentionsOwner:true}],total:1,truncated:false};
 case 'api_members':return [];
 case 'api_reactions':return {items:[],truncated:false};
 case 'api_agent_tiles':return {agents:[],uses:{}};
 case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
 case 'api_gx10':return {ok:false,stale:true};
 case 'api_version':return {version:'test',commit:'fixture'};
 case 'api_chat_config':return {ownerPubkey:'${'c'.repeat(64)}',mediaHost:'relay.example'};
 case 'desktop_status':return {status:200,body:{enabled:false}};
 case 'displays_list':return window.access===200?{status:200,body:{displays:window.list,addUrl:'https://hive.example/tv'}}:{status:window.access,body:{error:'no'}};
 case 'displays_act':{
  window.calls.push(args);
  if(args.body.url==='https://refused.example')throw {kind:'http',message:"Kitchen tablet isn't connected."};
  const d=window.list.find(x=>x.id===args.id);
  if(args.action==='show')Object.assign(d,{state:'sending',detail:'Sending status.example…',showing:{kind:'link',title:'status.example',since:now()}});
  else Object.assign(d,{state:args.action==='off'?'turning_off':'ready',detail:args.action==='off'?'Turning off…':'Ready',showing:null});
  return null;
 }
 case 'displays_manage':window.calls.push(args);if(args.action==='add')window.list.push({id:'new',name:args.body.name,canPower:false,canEdit:true,state:'ready',detail:'Ready',showing:null});return null;
 default:return null;
 }
}};
`
const lastCall = () => js('return window.calls[window.calls.length-1]')
async function run(size, name) {
  const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': { binary: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', `--window-size=${size}`, `--user-data-dir=/tmp/hive-displays-${name}-${process.pid}`] } } } })
  sid = session.sessionId
  await wd('POST', `/session/${sid}/goog/cdp/execute`, { cmd: 'Page.addScriptToEvaluateOnNewDocument', params: { source: fixture } })
  await wd('POST', `/session/${sid}/url`, { url: app })
  await until('return !!document.querySelector("[data-testid=displays-open]")')
  await shot(`${name}-home`)
  // Home leads to the TVs screen before this device is allowed; a server without displays has no icon.
  await js('window.access=403')
  await click('displays-open')
  await until("return document.body.innerText.includes(\"isn't allowed to use TVs yet\")")
  await js("sessionStorage.setItem('access','403')")
  await wd('POST', `/session/${sid}/refresh`, {})
  await until('return !!document.querySelector("[data-testid=displays-open]")')
  await js("sessionStorage.removeItem('access')")
  await wd('POST', `/session/${sid}/refresh`, {})
  await until('return !!document.querySelector("[data-testid=displays-open]")')
  console.log(`PASS ${name}: the TVs icon shows before the device is allowed`)

  // From a post: two links, so a choice, and only that link is sent.
  await js(`window.__hiveOpenThread('${ROOT}')`)
  await until('return !!document.querySelector("[data-testid=show-on-tv]")')
  await click('show-on-tv')
  await until('return !!document.querySelector("[data-testid=tv-bridge-lounge]")')
  assert.deepEqual(await js('return [...document.querySelector("[data-testid=tv-item]").options].map(o=>o.text)'), ['status board', 'plan'])
  await click('tv-bridge-lounge')
  await until("return document.querySelector('[data-testid=tv-bridge-lounge]').innerText.includes('Sending')")
  assert.deepEqual(await lastCall(), { id: 'bridge-lounge', action: 'show', body: { url: 'https://status.example/wall', root: ROOT } })
  await js("Object.assign(window.list[0],{state:'unconfirmed',detail:\"Unconfirmed: status.example was sent, but can't report back\"})")
  await until("return document.querySelector('[data-testid=tv-bridge-lounge]').innerText.includes('Unconfirmed')")
  await shot(`${name}-sheet`)
  console.log(`PASS ${name}: Show on TV sends the chosen link and follows its state`)

  await js('[...document.querySelectorAll("button")].find(b=>b.textContent==="All TVs").click()')
  await until('return !!document.querySelector("[data-testid=display-kitchen]")')
  await shot(`${name}-tvs`)
  assert.equal(await js('return document.documentElement.scrollWidth<=window.innerWidth'), true, 'no sideways scrolling')
  await js('[...document.querySelectorAll("button")].find(b=>b.textContent==="Turn off Lounge TV").click()')
  await until("return document.querySelector('[data-testid=display-bridge-lounge]').innerText.includes('Turning off')")
  assert.equal((await lastCall()).action, 'off')

  // A link typed without https://, then a refusal shown in the server's words.
  await js("const s=document.querySelector('select[aria-label=Display]');s.value='kitchen';s.dispatchEvent(new Event('change',{bubbles:true}))")
  await type('tv-link', 'status.example/wall')
  await click('tv-send')
  await until("return document.body.innerText.includes('Sent to Kitchen tablet.')")
  assert.deepEqual(await lastCall(), { id: 'kitchen', action: 'show', body: { url: 'https://status.example/wall' } })
  await type('tv-link', 'refused.example')
  await click('tv-send')
  await until("return document.body.innerText.includes(\"Kitchen tablet isn't connected.\")")
  await js('[...document.querySelectorAll("button")].find(b=>b.textContent==="Stop showing").click()')
  await until("return document.body.innerText.includes('Kitchen tablet cleared.')")
  console.log(`PASS ${name}: status, send a link, refusal, stop and off`)

  await click('tv-adding')
  await until('return !!document.querySelector("[data-testid=tv-code]")')
  assert.match(await text(), /https:\/\/hive\.example\/tv/)
  await type('tv-code', 'abcd-efgh')
  await type('tv-name', 'Hall')
  await shot(`${name}-add`)
  await click('tv-add')
  await until('return !!document.querySelector("[data-testid=display-new]")')
  assert.deepEqual(await lastCall(), { id: null, action: 'add', body: { code: 'ABCDEFGH', name: 'Hall' } })
  console.log(`PASS ${name}: adding a display with its code`)

  await js('window.access=403')
  await until("return document.body.innerText.includes(\"isn't allowed to use TVs yet\")")
  await js('window.access=404')
  await until("return !document.body.innerText.includes('Lounge TV')")
  console.log(`PASS ${name}: a device that is not allowed is told how`)
  await wd('DELETE', `/session/${sid}`)
}
try {
  start('chromedriver', ['--port=19575', '--allowed-ips=127.0.0.1'])
  start('python3', ['-m', 'http.server', '19576', '--bind', '127.0.0.1', '--directory', 'dist'])
  for (let n = 0; n < 50; n++) { try { if ((await fetch(driver + '/status')).ok) break } catch {} await sleep(100) }
  await run('1256,900', 'wide')
  await run('500,900', 'narrow')
} finally {
  for (const child of children) child.kill()
}
