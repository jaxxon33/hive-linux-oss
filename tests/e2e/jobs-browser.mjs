// Real built Svelte UI; public synthetic IPC, no signing keys or live job writes.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'hive-jobs-browser-'))
const chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-pipe',`--user-data-dir=${profile}`], {stdio:['ignore','ignore','ignore','pipe','pipe']})
const vite = spawn('node',['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','19536'],{stdio:'ignore'})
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
const CH_ID = 'c0ffee00-0000-4000-8000-000000000033'
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function evaluate(expression) {
  const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
async function until(expression) {
  for(let n=0;n<60;n++){if(await evaluate(expression))return;await delay(100)}
  throw Error('UI condition failed: '+expression)
}
try {
  await cdp('Browser.getVersion',{},null)
  const target=await cdp('Target.createTarget',{url:'about:blank'},null)
  session=(await cdp('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false})
  const source=`
  const now=()=>new Date().toISOString();
  window.jobRows=[
    {id:'health',name:'Worker health check',host:'worker',schedule:'Every minute',enabled:true,result:'failed',lastRunAt:now(),nextRunAt:now(),controllable:true,error:null},
    {id:'stills',name:'Scheduled snapshots',host:'camera-host',schedule:'Daily at 09:00 (UTC)',enabled:false,result:'ok',lastRunAt:now(),nextRunAt:null,controllable:true,error:null},
    {id:'disk',name:'Build host disk check',host:'build-host',schedule:'Every 5 minutes',enabled:null,result:'unknown',lastRunAt:null,nextRunAt:null,controllable:true,error:'Host is unavailable'}];
  const CH='c0ffee00-0000-4000-8000-000000000033';
  window.routineRows=[
    {id:'6227e142-2c01-444e-a186-bca47faf27c5',name:'Morning backups',ownerPubkey:'a'.repeat(64),channelId:CH,channelName:'ops',text:'@Fixture Agent check the backups',cron:'0 20 * * *',interval:null,description:'hive-routine v1 repeat=daily tz=UTC at=20:00',enabled:true,editable:true,revision:'b'.repeat(64),nextRunAt:now(),updatedAt:now(),lastRun:{status:'completed',result:'noReply',startedAt:now(),error:null,messageId:'c'.repeat(64),replies:0}},
    {id:'6ad72669-749c-4388-84c9-989735d68b61',name:'Made elsewhere',ownerPubkey:'a'.repeat(64),channelId:null,channelName:null,text:null,cron:'0 9 * * 1-5',interval:null,description:null,enabled:false,editable:false,revision:null,nextRunAt:null,updatedAt:null,lastRun:null}];
  window.saves=[];window.deletes=[];
  window.confirm=()=>true;
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
    switch(cmd){
      case 'app_info':return {version:'preview',commit:'jobs-fixture'};
      case 'config_get':return 'http://127.0.0.1:19536';
      case 'signing_status':return {saved:true,pubkey:'a'.repeat(64)};
      case 'device_status':return {paired:true,scope:'triage'};
      case 'api_triage':return {revision:1,generatedAt:now(),needsYou:0,counts:{decisions:0,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:CH,channelName:'ops',channelType:'stream',status:'settled',counts:{needs_you:0,in_flight:0,snoozed:0,settled:1},lastAt:now()}],threads:[]};
      case 'api_working':return {generatedAt:now(),entries:[]};
      case 'api_changes':await new Promise(r=>setTimeout(r,500));return {cursor:'1'.repeat(64),dataCursor:'1'.repeat(64),working:{generatedAt:now(),entries:[]}};
      case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
      case 'api_gx10':return {ok:false,stale:true};
      case 'api_version':return {version:'preview',commit:'jobs-fixture'};
      case 'api_chat_config':return {ownerPubkey:'a'.repeat(64),mediaHost:'relay.example'};
      case 'desktop_status':return {status:200,body:{enabled:false}};
      case 'api_jobs':if(window.offline)throw Error('Jobs are unavailable');return {configured:!window.empty,collectedAt:now(),jobs:window.empty?[]:structuredClone(window.jobRows)};
      case 'job_enabled':window.control=args;await new Promise(r=>setTimeout(r,400));if(window.rejectControl)throw Error('Host did not confirm. Refresh before retrying.');window.jobRows.find(j=>j.id===args.id).enabled=args.enabled;return {ok:true,id:args.id,enabled:args.enabled};
      case 'api_routines':return window.noRoutines?null:structuredClone(window.routineRows);
      case 'api_members':return [{pubkey:'a'.repeat(64),role:'owner',label:'Owner',title:'Owner'},{pubkey:'d'.repeat(64),role:'bot',label:'Fixture Agent',title:'Fixture Agent'}];
      case 'routine_save':if(window.rejectRoutine)throw Error('Relay refused the routine change.');window.saves.push(args.draft);{const r=window.routineRows.find(x=>x.id===args.draft.id);if(r)r.enabled=args.draft.enabled}return null;
      case 'routine_delete':window.deletes.push(args.id);window.routineRows=window.routineRows.filter(x=>x.id!==args.id);return null;
      default:throw Error('Unexpected IPC '+cmd);
    }
  }};`
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source})
  for(let n=0;n<50;n++){try{if((await fetch('http://127.0.0.1:19536')).ok)break}catch{}await delay(100)}
  await cdp('Page.navigate',{url:'http://127.0.0.1:19536'})
  await until(`!!document.querySelector('[data-testid="jobs-open"]')`)
  await evaluate(`document.querySelector('[data-testid="jobs-open"]').click()`)
  await until(`document.querySelector('[data-testid="job-health"]')?.textContent.includes('Failed')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="job-toggle-disk"]')`),null)
  assert.equal(await evaluate(`document.querySelector('[data-testid="job-toggle-stills"]').getAttribute('aria-checked')`),'false')
  // Routines: listed above system jobs; foreign workflows are delete-only.
  const MORNING='6227e142-2c01-444e-a186-bca47faf27c5'
  await until(`document.querySelector('[data-testid="routine-${MORNING}"]')?.textContent.includes('No reply')`)
  assert.ok(await evaluate(`document.body.textContent.includes('Made outside Hive · Delete only')`))
  assert.equal(await evaluate(`document.querySelector('[data-testid="routine-toggle-6ad72669-749c-4388-84c9-989735d68b61"]')`),null)
  await evaluate(`document.querySelector('[data-testid="routine-toggle-${MORNING}"]').click()`)
  await until(`window.saves.length===1`)
  const pause=await evaluate('window.saves[0]')
  assert.equal(pause.enabled,false); assert.equal(pause.revision,'b'.repeat(64)); assert.equal(pause.cron,'0 20 * * *')
  assert.equal(pause.text,'@Fixture Agent check the backups')
  await until(`document.querySelector('[data-testid="routine-toggle-${MORNING}"]')?.getAttribute('aria-checked')==='false'`)
  // New routine: project, agent and task are required; the draft carries day names.
  await evaluate(`document.querySelector('[data-testid="routine-new"]').click()`)
  await until(`!!document.querySelector('[data-testid="routine-form"]')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="routine-save"]').disabled`),true)
  const set=(id,value)=>evaluate(`(()=>{const el=document.querySelector('[data-testid="${id}"]');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`)
  await set('routine-project',CH_ID)
  await until(`[...document.querySelectorAll('[data-testid="routine-agent"] option')].some(o=>o.textContent==='Fixture Agent')`)
  assert.ok(!(await evaluate(`[...document.querySelectorAll('[data-testid="routine-agent"] option')].some(o=>o.textContent==='Owner')`)),'The owner is not an agent choice')
  await set('routine-agent','d'.repeat(64))
  await set('routine-task','  summarise overnight alerts  ')
  await set('routine-repeat','days')
  await until(`!document.querySelector('[data-testid="routine-save"]').disabled`)
  const formShot=await cdp('Page.captureScreenshot',{format:'png'})
  mkdirSync('docs/screenshots',{recursive:true})
  writeFileSync('docs/screenshots/routine-form-fixture.png',Buffer.from(formShot.data,'base64'))
  await evaluate(`document.querySelector('[data-testid="routine-save"]').click()`)
  await until(`window.saves.length===2`)
  const created=await evaluate('window.saves[1]')
  assert.match(created.id,/^[0-9a-f-]{36}$/); assert.equal(created.channelId,CH_ID); assert.equal(created.revision,null)
  assert.equal(created.text,'@Fixture Agent summarise overnight alerts'); assert.equal(created.enabled,true)
  assert.match(created.cron,/^\d{1,2} \d{1,2} \* \* [A-Z,]+$/); assert.match(created.description,/^hive-routine v1 repeat=days .* agent=d{64}$/)
  await until(`!document.querySelector('[data-testid="routine-form"]')`)
  // A failed Pause stays on screen after the list refresh that follows it.
  await evaluate(`window.rejectRoutine=true; document.querySelector('[data-testid="routine-toggle-${MORNING}"]').click()`)
  await until(`document.querySelector('[data-testid="routine-action-error"]')?.textContent.includes('Relay refused')`)
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Refresh').click()`)
  await new Promise(r=>setTimeout(r,800))
  assert.ok((await evaluate(`document.querySelector('[data-testid="routine-action-error"]')?.textContent ?? ''`)).includes('Relay refused'),'A failed routine change must stay visible after a refresh')
  await evaluate(`window.rejectRoutine=false`)
  await evaluate(`document.querySelector('[data-testid="routine-delete-${MORNING}"]').click()`)
  await until(`window.deletes.length===1 && !document.querySelector('[data-testid="routine-${MORNING}"]')`)
  mkdirSync('docs/screenshots',{recursive:true})
  const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})
  writeFileSync('docs/screenshots/jobs-fixture.png',Buffer.from(shot.data,'base64'))
  await evaluate(`document.querySelector('[data-testid="job-toggle-health"]').click()`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="job-toggle-health"]').getAttribute('aria-checked')`),'true','Keep last confirmed state while the host is pending')
  await until(`document.querySelector('[data-testid="job-toggle-health"]')?.getAttribute('aria-checked')==='false'`)
  assert.deepEqual(await evaluate('window.control'),{id:'health',enabled:false})
  await evaluate(`window.rejectControl=true; document.querySelector('[data-testid="job-toggle-stills"]').click()`)
  await until(`document.querySelector('[data-testid="jobs-error"]')?.textContent.includes('Host did not confirm')`)
  assert.equal(await evaluate(`document.querySelectorAll('[data-testid^="job-toggle-"]').length`),0,'An unknown outcome must remove actionable stale rows')
  await evaluate(`window.offline=true; [...document.querySelectorAll('button')].find(b=>b.textContent==='Refresh').click()`)
  await until(`document.querySelector('[data-testid="jobs-error"]')?.textContent.includes('unavailable')`)
  await evaluate(`window.offline=false; window.empty=true; [...document.querySelectorAll('button')].find(b=>b.textContent==='Refresh').click()`)
  await until(`document.body.textContent.includes('No agent jobs have been configured yet.')`)
  await evaluate(`window.noRoutines=true; [...document.querySelectorAll('button')].find(b=>b.textContent==='Refresh').click()`)
  await until(`document.body.textContent.includes("This server doesn't support routines yet.")`)
  console.log('Jobs UI passed: entry, failure/paused/unknown, confirmed control, failed control, offline recovery, empty inventory, routines list/pause/create (agent recorded)/failed pause stays/delete/unsupported server; screenshot is synthetic fixture data.')
} finally {
  await cdp('Browser.close',{},null).catch(()=>{})
  vite.kill('SIGTERM');chrome.kill('SIGTERM')
  await delay(300)
  rmSync(profile,{recursive:true,force:true})
}
