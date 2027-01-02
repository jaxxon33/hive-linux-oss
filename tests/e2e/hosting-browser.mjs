// Real built Svelte UI; public synthetic IPC, no signing keys or live job writes.
import { preview } from 'vite'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'hive-hosting-browser-'))
const chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-pipe',`--user-data-dir=${profile}`], {stdio:['ignore','ignore','ignore','pipe','pipe']})
let vite
let seq = 0, buffer = '', session
const waiting = new Map()
chrome.stdio[4].on('data', bytes => {
  buffer += bytes.toString()
  for (;;) {
    const at = buffer.indexOf('\0'); if (at < 0) break
    const msg = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1)
    const pending = waiting.get(msg.id)
    if (pending) { waiting.delete(msg.id); msg.error ? pending.reject(new Error(msg.error.message)) : pending.resolve(msg.result) }
  }
})
function cdp(method, params = {}, target = session) {
  return new Promise((resolve,reject) => {
    const id=++seq
    const timer=setTimeout(()=>{waiting.delete(id);reject(new Error('CDP timeout: '+method))},15000)
    waiting.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}})
    chrome.stdio[3].write(JSON.stringify({id,method,params,...(target ? {sessionId:target}:{})})+'\0')
  })
}
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function evaluate(expression) {
  const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
async function until(expression) {
  for(let n=0;n<60;n++){if(await evaluate(expression))return;await delay(100)}
  console.error(await evaluate('({body:document.body.innerText,html:document.body.innerHTML.slice(0,1800),url:location.href})'));throw Error('UI condition failed: '+expression)
}

async function clickText(text) {
  await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b)throw Error('Missing button '+${JSON.stringify(text)});b.click()})()`)
}
async function shot(name){mkdirSync('docs/screenshots',{recursive:true});const s=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});writeFileSync('docs/screenshots/'+name+'.png',Buffer.from(s.data,'base64'))}
try {
  vite = await preview({ preview: { host: '127.0.0.1', port: 0 } })
  await cdp('Browser.getVersion',{},null)
  const target=await cdp('Target.createTarget',{url:'about:blank'},null)
  session=(await cdp('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false})
  const source=String.raw`
    const owner='a'.repeat(64),agent='b'.repeat(64),channel='11111111-1111-4111-8111-111111111111';
    window.fixture={server:sessionStorage.getItem('fixture.server')||'',saved:false,claimed:false,paired:false,providers:[],agents:[],creates:0,loseCreate:true,calls:[]};
    const f=window.fixture, now=()=>new Date().toISOString();
    const status=()=>({claimed:f.claimed,installPubkey:'c'.repeat(64),owner:f.claimed?owner:null,release:'public fixture',version:{version:'1',commit:'fixture'},capabilities:{bootstrap:['setup-status-v1'],hosted:{available:true,capabilities:['agent-create-request-id-v1','provider-create-only-v1'],providerKinds:['openai-compatible']}}});
    const payload=()=>({revision:1,generatedAt:now(),needsYou:0,counts:{decisions:0,done:0,unclassified:0,waiting:0,seedsDue:0},channels:f.claimed?[{channelId:channel,channelName:'My project',channelType:'stream',status:'settled',counts:{needs_you:0,in_flight:0,snoozed:0,settled:0},lastAt:now()}]:[],threads:[]});
    window.__TAURI_INTERNALS__={invoke:async(cmd,args={})=>{
      f.calls.push(cmd);
      switch(cmd){
        case 'app_info':return {version:'fixture',commit:'hosting-preview'};
        case 'config_get':return f.server;
        case 'config_set_server':if(args.url.includes('/bad'))throw {message:'Use only the server origin.'};f.server=args.url;sessionStorage.setItem('fixture.server',f.server);return f.server;
        case 'signing_status':return {saved:f.saved,pubkey:f.saved?owner:null};
        case 'server_review':return {server:f.server,previous:status(),current:{...status(),installPubkey:'d'.repeat(64)}};
        case 'server_trust_replacement':if(args.expected.installPubkey!=='d'.repeat(64))throw Error('Wrong reviewed identity');f.saved=false;f.paired=false;f.trusted=true;return;
        case 'setup_status':return status();
        case 'setup_generate':f.saved=true;return {saved:true,pubkey:owner};
        case 'setup_recovery':return 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqps52s3re';
        case 'setup_claim':if(args.code!=='test-claim')throw {message:'The claim code expired. Make a new one on the server.'};f.claimed=true;f.paired=true;return {status:'approved'};
        case 'setup_pair_owner':f.paired=true;return {status:'approved'};
        case 'device_status':return {paired:f.paired,scope:f.paired?'triage':null,label:'Fixture device'};
        case 'api_triage':return payload();
        case 'api_changes':await new Promise(r=>setTimeout(r,1000));return {cursor:'1'.repeat(64),dataCursor:'1'.repeat(64),working:{generatedAt:now(),entries:[]}};
        case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
        case 'api_gx10':return {ok:false,stale:true};
        case 'api_version':return {version:'1',commit:'fixture'};
        case 'api_chat_config':return {ownerPubkey:owner,mediaHost:'fixture.invalid'};
        case 'desktop_status':return {status:404};
        case 'api_agents':return [];
        case 'project_draft_get':return {channelId:'22222222-2222-4222-8222-222222222222',name:'',about:'',visibility:'private',selected:[],created:false,added:[],event:null};
        case 'hosted_request':{
          if(args.path==='agents'&&args.method==='GET')return {agents:f.agents};
          if(args.path==='providers')return {providers:f.providers};
          if(args.path.startsWith('providers/')){
            if(args.body.createOnly!==true)throw Error('Missing createOnly');
            if(args.path==='providers/server-refused')throw {message:'Fixture provider refused'};
            if(f.providers.some(p=>p.id===args.path.slice(10)))throw {message:'Connection already exists.'};
            f.providers.push({id:args.path.slice(10),kind:args.body.kind,baseUrl:args.body.baseUrl,hasKey:!!args.body.apiKey});return f.providers.at(-1);
          }
          if(args.path==='agents'&&args.method==='POST'){
            if(f.createConflict)throw {kind:'http',message:'HTTP 409: saved intent conflicts.'};
            if(!f.intent){f.intent=args.body;f.creates++;f.agents.push({id:'new-agent',name:args.body.name,pubkey:agent,state:'awaiting_authorization',providerId:args.body.providerId,model:args.body.model,instructions:args.body.instructions})}
            if(JSON.stringify(f.intent)!==JSON.stringify(args.body))throw Error('Retry intent changed');
            if(f.loseCreate){f.loseCreate=false;throw {message:'Connection dropped after reservation. Resume creation.'}}
            return f.agents[0];
          }
          if(args.path.endsWith('/stop'))f.agents[0].state='stopped';
          if(args.path.endsWith('/start'))f.agents[0].state='running';
          return f.agents[0];
        }
        case 'hosted_authorize':f.agents[0].state='running';return f.agents[0];
        case 'hosted_add_to_project':if(args.channel!==channel)throw Error('Wrong project');f.member=true;return {added:true};
        default:throw Error('Unexpected IPC '+cmd);
      }
    }};`
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source})
  await cdp('Page.navigate',{url: vite.resolvedUrls.local[0]})
  await until(`!!document.querySelector('[data-testid="server-url"]')`)
  async function input(selector,value,event='input') {
    await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing input');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}))})()`)
  }
  await input('[data-testid="server-url"]','https://hive.fixture.example')
  await clickText('Save address')
  await until(`document.body.innerText.includes('Ready for its first owner')`)
  assert.equal(await evaluate(`document.body.innerText.includes('Saved.')`),true)
  // Unclaimed server setup gate: Back, Android back, deep links and reload all stay in Settings.
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="setup-gate-notice"]')`),true)
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='← Back').disabled`),true)
  assert.equal(await evaluate(`window.__hiveBack()`),false)
  assert.equal(await evaluate(`window.__hiveOpenThread('${'1'.repeat(64)}',null)`),true)
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="setup-gate-notice"]')`),true)
  assert.equal(await evaluate(`localStorage.getItem('hive.setup.pending.https://hive.fixture.example')`),'1')
  await evaluate('fixture.beforeReload = true')
  await cdp('Page.reload')
  await until(`window.fixture && !fixture.beforeReload && document.body?.innerText.includes('Ready for its first owner')`)
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="setup-gate-notice"]')`),true)
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='← Back').disabled`),true)
  await clickText('Create my signing identity')
  await until(`!!document.querySelector('[aria-label="Recovery key"]')`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Recovery key"]').value.startsWith('nsec1')`),true)
  await evaluate(`window.dispatchEvent(new Event('blur'))`)
  await until(`!document.querySelector('[aria-label="Recovery key"]')`)
  await evaluate(`(()=>{const box=[...document.querySelectorAll('input[type="checkbox"]')].find(el=>el.parentElement.textContent.includes('saved my recovery'));box.click()})()`)
  await input('[aria-label="First-owner claim code"]','expired-code')
  await clickText('Claim my server')
  await until(`document.body.innerText.includes('claim code expired')`)
  assert.equal(await evaluate('fixture.saved'),true)
  await input('[aria-label="First-owner claim code"]','test-claim')
  await clickText('Claim my server')
  await until(`document.body.innerText.includes('Server claimed and this device connected')`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="First-owner claim code"]')===null`),true)
  assert.equal(await evaluate(`document.querySelector('[data-testid="setup-gate-notice"]')===null`),true)
  assert.equal(await evaluate(`localStorage.getItem('hive.setup.pending.https://hive.fixture.example')`),null)
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='← Back').disabled`),false)
  await clickText('Load agents and connections')
  await until(`!!document.querySelector('[aria-label="Connection ID"]')`)
  await input('[aria-label="Connection ID"]','phone test')
  await input('[aria-label="Provider API base URL"]','https://provider.fixture.example/v1')
  await clickText('Add connection')
  await until(`document.querySelector('[data-testid="provider-feedback"]')?.textContent.includes('optional hyphens')`)
  assert.equal(await evaluate('fixture.providers.length'),0)
  await evaluate(`document.querySelector('[data-testid="provider-feedback"]').scrollIntoView({block:'center'})`)
  assert.equal(await evaluate(`(()=>{const r=document.querySelector('[data-testid="provider-feedback"]').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()`),true)
  await input('[aria-label="Connection ID"]','phonetest')
  await clickText('Add connection')
  await until(`document.querySelector('[data-testid="provider-feedback"]')?.textContent.includes('Connection phonetest added.')`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Provider connection"]').value`),'phonetest')
  await input('[aria-label="Connection ID"]','phonetest')
  await input('[aria-label="Provider API base URL"]','https://provider.fixture.example/v1')
  await clickText('Add connection')
  await until(`document.querySelector('[data-testid="provider-feedback"]')?.textContent.includes('already exists')`)
  assert.equal(await evaluate('fixture.providers.length'),1)
  await input('[aria-label="Connection ID"]','server-refused')
  await clickText('Add connection')
  await until(`document.querySelector('[data-testid="provider-feedback"]')?.textContent.includes('Fixture provider refused')`)
  await input('[aria-label="Connection ID"]','my-provider')
  await input('[aria-label="Provider API base URL"]','https://provider.fixture.example/v1')
  await input('[aria-label="Provider API key"]','public-test-value')
  await clickText('Add connection')
  await until(`fixture.providers.length===2`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Provider API key"]').value`),'')
  await input('[aria-label="Agent name"]','My helper')
  await input('[aria-label="Day-to-day instructions"]','Answer my project questions.')
  await input('[aria-label="Provider connection"]','my-provider','change')
  await input('[aria-label="Model ID"]','my-model')
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Create agent').disabled`),true)
  await evaluate(`(()=>{const box=[...document.querySelectorAll('input[type="checkbox"]')].find(el=>el.parentElement.textContent.includes('allow this provider'));box.click()})()`)
  // A storage failure must not turn an unsaved request into a one-click retry.
  await cdp('Emulation.setDeviceMetricsOverride',{width:360,height:740,deviceScaleFactor:1,mobile:true})
  await evaluate(`(()=>{const set=Storage.prototype.setItem;fixture.restore=()=>{Storage.prototype.setItem=set}
    Storage.prototype.setItem=function(key,value){
      if(key.startsWith('hive.hosted.create|')) throw new DOMException('Full','QuotaExceededError')
      return set.call(this,key,value)
    }})()`)
  await clickText('Create agent')
  await until(`document.body.innerText.includes('No request was sent') || document.body.innerText.includes('Resume creation')`)
  assert.equal(await evaluate(`document.body.innerText.includes('Resume creation')`),false)
  assert.equal(await evaluate('fixture.creates'),0)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Agent name"]').value`),'My helper')
  await evaluate('fixture.restore()')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false})
  await clickText('Create agent')
  await until(`document.body.innerText.includes('Resume creation')`)
  assert.equal(await evaluate('fixture.creates'),1)
  await clickText('Resume creation')
  await until(`document.body.innerText.includes('Process: running')`)
  assert.equal(await evaluate('fixture.creates'),1)
  await input('select','11111111-1111-4111-8111-111111111111','change')
  await clickText('Add to chosen project')
  await until('fixture.member===true')
  await clickText('Stop…')
  await until(`!!document.querySelector('[role="alertdialog"][aria-label="Stop agent"]')`)
  await clickText('Stop agent')
  await until(`document.body.innerText.includes('Process: stopped')`)
  await clickText('Start')
  await until(`document.body.innerText.includes('Process: running')`)
  // A fresh server's directory has no agents; New Project still offers the hosted one.
  await clickText('New project…')
  await until(`!!document.querySelector('[data-testid="agent-${'b'.repeat(64)}"]')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="agent-${'b'.repeat(64)}"]').textContent.includes('My helper')`),true)
  await clickText('Close')
  await until(`!document.querySelector('[data-testid="project-name"]')`)
  await evaluate(`document.querySelector('.card').scrollIntoView({block:'center'})`)
  await shot('self-hosted-agent-setup')
  await input('[data-testid="server-url"]','https://hive.fixture.example/bad')
  await clickText('Save address')
  await until(`document.body.innerText.includes('Use only the server origin.')`)
  assert.equal(await evaluate('fixture.saved'),true)
  assert.equal(await evaluate(`document.querySelector('[data-testid="server-url"]').value`),'https://hive.fixture.example')
  // An unrecoverable retry can be explicitly discarded without deleting an agent.
  await evaluate(`(()=>{const draft={requestId:'22222222-2222-4222-8222-222222222222',name:'Old retry',instructions:'',providerId:'my-provider',model:'my-model'};localStorage.setItem('hive.hosted.create|'+fixture.server+'|'+'c'.repeat(64)+'|'+'a'.repeat(64),JSON.stringify(draft));fixture.createConflict=true})()`)
  await clickText('Check server setup')
  await until(`document.body.innerText.includes('Resume creation')`)
  await clickText('Resume creation')
  await until(`document.body.innerText.includes('HTTP 409')`)
  await clickText('Discard saved retry…')
  await until(`document.body.innerText.includes('Discard this retry?')`)
  await clickText('Discard saved retry')
  await until(`!document.body.innerText.includes('Resume creation')`)
  assert.equal(await evaluate('fixture.agents.length'),1)
  await clickText('Review changed server identity…')
  await until(`!!document.querySelector('[aria-label="Trust replacement server"]')`)
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Trust this server and clear saved access').disabled`),true)
  await evaluate(`(()=>{const box=[...document.querySelectorAll('input[type="checkbox"]')].find(el=>el.parentElement.textContent.includes('separate recovery key'));box.click()})()`)
  await clickText('Trust this server and clear saved access')
  await until('fixture.trusted===true && fixture.saved===false')
  assert.equal(await evaluate(`Object.keys(localStorage).some(k=>k.startsWith('hive.hosted.create|'+fixture.server+'|'))`),false)
  // After claim, Back leaves Settings for Home; Settings remains reachable from Home.
  await until(`!!document.querySelector('[data-testid="server-url"]') && ![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='← Back')?.disabled`)
  await clickText('← Back')
  await until(`!!document.querySelector('button[aria-label="Settings"]')`)
  await evaluate(`document.querySelector('button[aria-label="Settings"]').click()`)
  await until(`!!document.querySelector('[data-testid="server-url"]')`)
  await input('[data-testid="server-url"]','')
  await clickText('Save address')
  await until(`document.body.innerText.includes('Server address cleared.')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="server-url"]').value`),'')
  console.log('PASS: fresh setup, hidden recovery, claim failure/retry, provider consent/create-only, saved agent retry, bot access, stop/start rejected switch, conflicting retry discard and reviewed trust reset (synthetic IPC)')
} finally {
  chrome.kill(); await vite?.close()
  for(const p of waiting.values())p.reject(new Error('Test closed'))
  await delay(500); rmSync(profile,{recursive:true,force:true})
}
