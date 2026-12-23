// A hive2://new-thread link (Android) opens the composer with the agent tagged.
// Real Svelte UI, with a public-data IPC fixture. Nothing is signed or sent.
// Needs `npm run build`, chromedriver and Chromium (CHROMEDRIVER_BINARY, CHROMIUM_BINARY).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const children = []
const run = (cmd, args) => children.push(spawn(cmd, args, { stdio: 'ignore' }))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const general = '11111111-1111-4111-8111-111111111111'
const alpha = 'a1'.repeat(32), beta = 'b2'.repeat(32)
const driver = 'http://127.0.0.1:19575', page = 'http://127.0.0.1:19576'
const profile = mkdtempSync(join(tmpdir(), 'hive-link-chrome-'))
let sid
async function wd(method, path, body) {
  const r = await fetch(driver + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const v = await r.json()
  if (v.value?.error) throw Error(v.value.message)
  return v.value
}
const exec = (script) => wd('POST', `/session/${sid}/execute/sync`, { script, args: [] })
async function until(script) {
  for (let n = 0; n < 50; n++) { if (await exec(`return ${script}`)) return; await wait(100) }
  throw Error(`timed out: ${script}`)
}
const open = (link) => exec(`return window.__hiveNewThread(${JSON.stringify(link)})`)
const picked = `[...document.querySelectorAll('[data-testid^=recipient-][aria-pressed=true]')].map(b=>b.dataset.testid.slice(10)).join()`
const text = `document.querySelector('[data-testid=composer-text]')?.value`

try {
  run(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver', ['--port=19575', '--allowed-ips=127.0.0.1'])
  run('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '19576', '--strictPort'])
  for (let n = 0; n < 50; n++) { try { if ((await fetch(driver + '/status')).ok && (await fetch(page)).ok) break } catch {} await wait(100) }
  sid = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': {
    binary: process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
    args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--window-size=412,900', `--user-data-dir=${profile}`] } } } })).sessionId
  const source = `
    const now=()=>new Date().toISOString();
    window.holdTriage=true;
    window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{switch(cmd){
      case 'app_info':return {version:'test',commit:'test'};
      case 'config_get':return '${page}';
      case 'signing_status':return {saved:false,pubkey:null};
      case 'device_status':return {paired:false};
      case 'draft_get':return {text:'',recipients:[],attachments:[],pending:null};
      case 'draft_save':return null;
      case 'api_triage':while(window.holdTriage)await new Promise(r=>setTimeout(r,50));
        return {revision:1,generatedAt:now(),needsYou:0,counts:{decisions:0,done:0,unclassified:0,waiting:0,seedsDue:0},threads:[],
          channels:[{channelId:'${general}',channelName:'general',channelType:'stream',status:'quiet',counts:{needs_you:0,in_flight:0,snoozed:0,settled:0},lastAt:now()}]};
      case 'api_members':return [{pubkey:'${alpha}',label:'Alpha Bee',title:'Alpha Bee',role:'bot'},{pubkey:'${beta}',label:'Beta Bee',title:'Beta Bee',role:'bot'}];
      case 'api_agents':return [];
      default:throw Error('Unexpected IPC '+cmd)}}};`
  await wd('POST', `/session/${sid}/goog/cdp/execute`, { cmd: 'Page.addScriptToEvaluateOnNewDocument', params: { source } })
  await wd('POST', `/session/${sid}/url`, { url: page })
  await until('!!window.__hiveNewThread')

  // Cold start: "not yet" until the projects have loaded, so Android asks again.
  const link = (agent) => `hive2://new-thread?channel=general&agent=${agent}`
  assert.equal(await open(link(alpha)), false)
  assert.equal(await exec(`return !!document.querySelector('[data-testid=composer-text]')`), false)
  await exec('window.holdTriage=false')
  for (let n = 0; !(await open(link(alpha))); n++) { assert.ok(n < 50, 'projects never loaded'); await wait(100) }
  await until(`${picked}==='${alpha}'`)
  assert.equal((await exec(`return ${text}`)).trim(), '@Alpha Bee')

  // Another link while the composer is open switches to that agent.
  assert.equal(await open(link(beta)), true)
  await until(`${picked}==='${beta}'`)
  if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64'))

  // An unknown agent still opens the project's composer, with nobody tagged.
  assert.equal(await open(link('c3'.repeat(32))), true)
  await until(`${picked}===''&&${text}===''`)

  // An unknown project or some other link changes nothing.
  await exec(`window.__hiveBack()`)
  await until(`!document.querySelector('[data-testid=composer-text]')`)
  assert.equal(await open(`hive2://new-thread?channel=missing&agent=${alpha}`), true)
  assert.equal(await open('hive2://thread/abc'), true)
  await wait(300)
  assert.equal(await exec(`return !!document.querySelector('[data-testid=composer-text]')`), false)
  console.log('new-thread link: all checks passed')
} finally {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {})
  for (const c of children) c.kill()
  await wait(200)
  rmSync(profile, { recursive: true, force: true })
}
