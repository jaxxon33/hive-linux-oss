// Routines from chat (2026-11-23): real built Svelte UI; public synthetic IPC,
// no signing keys or live writes. An agent's routine proposal shows the plain
// schedule and Create routine; the tap saves the Jobs-form draft before the
// Approved reply, and a retry after a failed reply doesn't save it twice.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'hive-routine-proposal-'))
const chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-pipe',`--user-data-dir=${profile}`], {stdio:['ignore','ignore','ignore','pipe','pipe']})
const vite = spawn('node',['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','19537'],{stdio:'ignore'})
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
  for(let n=0;n<80;n++){if(await evaluate(expression))return;await delay(100)}
  throw Error('UI condition failed: '+expression)
}
const CH='c0ffee00-0000-4000-8000-000000000033'
const ROOT='1'.repeat(64), ASK='2'.repeat(64), CARD='e'.repeat(64)
const OWNER='a'.repeat(64), AGENT='d'.repeat(64)
const ROUTINE_ID='eeeeeeee-eeee-8eee-aeee-eeeeeeeeeeee'
try {
  await cdp('Browser.getVersion',{},null)
  const target=await cdp('Target.createTarget',{url:'about:blank'},null)
  session=(await cdp('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false})
  const source=`
  const now=()=>new Date().toISOString();
  const CH='${CH}';
  window.events=[
    {id:'${ROOT}',pubkey:'${OWNER}',label:'Owner',createdAt:now(),content:'@Fixture Agent check the backups every Monday at 7',mentionsOwner:false},
    {id:'${CARD}',pubkey:'${AGENT}',label:'Fixture Agent',replyTo:'${ROOT}',createdAt:now(),mentionsOwner:true,
     content:'I can do that every Monday.\\n\\nRoutine: Check backups\\nEvery: hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON agent=${AGENT}\\nTask: check the backups and tell me if any failed\\nApprove: create routine "Check backups"\\nStatus: review'}];
  window.lookup={};window.saves=[];window.sends=[];window.calls=[];window.failSend=1;
  const thread={rootId:'${ROOT}',channelId:CH,channelName:'ops',channelType:'stream',rootAt:now(),rootSnippet:'Backups routine',lastId:'${CARD}',lastAt:now(),lastLabel:'Fixture Agent',lastSnippet:'Routine',status:'needs_you',reportKind:'review',mentionLastId:'${CARD}',mentionLastAt:now(),count:2};
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
    switch(cmd){
      case 'app_info':return {version:'preview',commit:'routine-proposal'};
      case 'config_get':return 'http://127.0.0.1:19537';
      case 'signing_status':return {saved:true,pubkey:'${OWNER}'};
      case 'device_status':return {paired:true,scope:'triage',label:'test'};
      case 'api_triage':return {revision:1,generatedAt:now(),needsYou:1,counts:{decisions:1,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:CH,channelName:'ops',channelType:'stream',status:'needs_you',counts:{needs_you:1,in_flight:0,snoozed:0,settled:0},lastAt:now()}],threads:[thread]};
      case 'api_working':return {generatedAt:now(),entries:[]};
      case 'api_changes':await new Promise(r=>setTimeout(r,500));return {cursor:'1'.repeat(64),dataCursor:'1'.repeat(64),working:{generatedAt:now(),entries:[]}};
      case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
      case 'api_gx10':return {ok:false,stale:true};
      case 'api_version':return {version:'preview',commit:'routine-proposal'};
      case 'api_chat_config':return {ownerPubkey:'${OWNER}',mediaHost:'relay.example'};
      case 'api_thread':{
        const evs=structuredClone(window.events);
        const ownerReplies=evs.slice(2).filter(e=>e.pubkey==='${OWNER}'&&e.replyTo==='${CARD}');
        const approved=ownerReplies.some(e=>/approved:/i.test(e.content));
        const created=ownerReplies.some(e=>/approved:/i.test(e.content)&&e.content.trim().endsWith(' — routine ${ROUTINE_ID}'));
        const items=[
          {kind:'message',eventId:'${ROOT}'},
          {kind:'card',card:{agent:'Fixture Agent',replyIds:['${CARD}'],state:'review',approval:{
            action:'create routine "Check backups"',decision:approved?'approved':null,superseded:false,
            routine:{name:'Check backups',schedule:{repeat:'days',hour:7,minute:0,days:[1],everyHours:6,timeZone:'Australia/Melbourne'},
              agentPubkey:'${AGENT}',task:'check the backups and tell me if any failed',routineId:'${ROUTINE_ID}',problem:null,created}
          }}},
          ...evs.slice(2).map(e=>({kind:'message',eventId:e.id}))
        ];
        return {ownerPubkey:'${OWNER}',events:evs,items,total:evs.length,truncated:false};
      }
      case 'api_reactions':return {items:[],truncated:false};
      case 'api_members':return [{pubkey:'${OWNER}',role:'owner',label:'Owner',title:'Owner'},{pubkey:'${AGENT}',role:'bot',label:'Fixture Agent',title:'Fixture Agent'}];
      case 'api_agents':return [];
      // Mirrors Rust routine_from_card: exact lookup, create only when none, then the reply.
      case 'routine_from_card':
        window.calls.push(args);
        if(args.expectedServer!=='http://127.0.0.1:19537')throw Error('The server changed. Open the thread again.');
        {const state=window.lookup[args.draft.id]??'none';
         if(state==='deleted')throw Error('This routine was deleted. Ask the agent again or make it in Jobs.');
         if(state==='none'){window.saves.push(args.draft);window.lookup[args.draft.id]='live'}}
        if(window.failSend>0){window.failSend--;throw Error('Relay did not confirm the reply.')}
        window.sends.push(args);
        window.events.push({id:'3'.repeat(64),pubkey:'${OWNER}',label:'Owner',replyTo:args.requestId,createdAt:now(),content:args.content,mentionsOwner:false});
        return {status:'sent',eventId:'3'.repeat(64)};
      case 'draft_get':return {text:'',recipients:[],attachments:[]};
      default:return null;
    }
  }};`
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source})
  for(let n=0;n<50;n++){try{if((await fetch('http://127.0.0.1:19537')).ok)break}catch{}await delay(100)}
  await cdp('Page.navigate',{url:'http://127.0.0.1:19537'})
  await until(`!!document.querySelector('.project .head')`)
  await evaluate(`document.querySelector('.project .head').click()`)
  await until(`!!document.querySelector('[data-testid="thread-${ROOT}"]')`)
  await evaluate(`document.querySelector('[data-testid="thread-${ROOT}"]').click()`)
  await until(`!!document.querySelector('[data-testid="routine-proposal"]')`)
  const summary=await evaluate(`document.querySelector('[data-testid="routine-proposal"]').textContent`)
  assert.match(summary,/^Mon at .+ → Fixture Agent: check the backups and tell me if any failed$/)
  assert.equal(await evaluate(`document.querySelector('[data-testid="approve"]').textContent.trim()`),'Create routine')
  assert.equal(await evaluate(`document.querySelector('[data-testid="routine-problem"]')`),null)
  const shot=await cdp('Page.captureScreenshot',{format:'png'})
  mkdirSync('docs/screenshots',{recursive:true})
  writeFileSync('docs/screenshots/routine-proposal-fixture.png',Buffer.from(shot.data,'base64'))
  // First tap: routine saved, reply fails, error shown.
  await evaluate(`document.querySelector('[data-testid="approve"]').click()`)
  await until(`document.querySelector('.approval .error')?.textContent.includes('Relay did not confirm')`)
  assert.equal(await evaluate('window.saves.length'),1)
  const draft=await evaluate('window.saves[0]')
  assert.equal(draft.id,ROUTINE_ID); assert.equal(draft.channelId,CH); assert.equal(draft.revision,null); assert.equal(draft.enabled,true)
  assert.equal(draft.name,'Check backups'); assert.equal(draft.text,'@Fixture Agent check the backups and tell me if any failed')
  assert.equal(draft.interval,null); assert.match(draft.cron,/^0 2[01] \* \* SUN$/)
  assert.equal(draft.description,'hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON agent='+AGENT)
  assert.equal(await evaluate('window.sends.length'),0,'No Approved reply before the routine exists')
  // Retry: the routine is already listed, so only the reply goes out.
  await evaluate(`document.querySelector('[data-testid="approve"]').click()`)
  await until(`window.sends.length===1`)
  assert.equal(await evaluate('window.saves.length'),1,'A retry must not save the routine twice')
  const send=await evaluate('window.sends[0]')
  assert.equal(send.content,'@Fixture Agent Approved: create routine "Check backups" — routine '+ROUTINE_ID); assert.equal(send.requestId,CARD)
  assert.equal(send.expectedServer,'http://127.0.0.1:19537'); assert.equal(send.rootId,ROOT); assert.equal(send.channelId,CH)
  assert.deepEqual(send.recipients,[AGENT])
  await until(`document.querySelector('[data-testid="approval-approved"]')?.textContent==='Routine created'`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="approve"]')`),null)
  // An older client's plain Approved is not a receipt: no "Routine created", Create routine stays.
  await evaluate(`window.events.splice(2);window.events.push({id:'4'.repeat(64),pubkey:'${OWNER}',label:'Owner',replyTo:'${CARD}',createdAt:new Date().toISOString(),content:'@Fixture Agent Approved: create routine "Check backups"',mentionsOwner:false});window.lookup={};document.querySelector('[data-testid="thread-search"]')`)
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Back')).click()`)
  await until(`!!document.querySelector('[data-testid="thread-${ROOT}"]')`)
  await evaluate(`document.querySelector('[data-testid="thread-${ROOT}"]').click()`)
  await until(`!!document.querySelector('[data-testid="routine-not-made"]')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="approval-approved"]')`),null)
  assert.equal(await evaluate(`document.querySelector('[data-testid="approve"]').textContent.trim()`),'Create routine')
  // A routine deleted since: refused, nothing written or sent.
  await evaluate(`window.lookup['${ROUTINE_ID}']='deleted'`)
  await evaluate(`document.querySelector('[data-testid="approve"]').click()`)
  await until(`document.querySelector('.approval .error')?.textContent.includes('was deleted')`)
  assert.equal(await evaluate('window.saves.length'),1); assert.equal(await evaluate('window.sends.length'),1)
  console.log('Routine proposal UI passed: plain schedule + Create routine, Jobs-form draft with derived id saved before the reply, retry after failed reply saves once, card reads back Routine created only with the receipt, plain Approved leaves Create routine, deleted routine refused; screenshot is synthetic fixture data.')
} finally {
  await cdp('Browser.close',{},null).catch(()=>{})
  vite.kill('SIGTERM');chrome.kill('SIGTERM')
  await delay(300)
  rmSync(profile,{recursive:true,force:true})
}
