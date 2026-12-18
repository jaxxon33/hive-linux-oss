// Real built Svelte UI; public synthetic IPC, no signing keys or live job writes.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'hive-tools-browser-'))
const chrome = spawn(process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium', ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-pipe',`--user-data-dir=${profile}`], {stdio:['ignore','ignore','ignore','pipe','pipe']})
const vite = spawn('node',['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','19538'],{stdio:'ignore'})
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
  await cdp('Browser.getVersion',{},null)
  const target=await cdp('Target.createTarget',{url:'about:blank'},null)
  session=(await cdp('Target.attachToTarget',{targetId:target.targetId,flatten:true},null)).sessionId
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false})
  const source=String.raw`
  const now=()=>new Date().toISOString(),owner='a'.repeat(64),agent='b'.repeat(64),human='c'.repeat(64),root='1'.repeat(64),channel='11111111-1111-4111-8111-111111111111';
  const members=[{pubkey:owner,role:'owner',label:'Owner',title:'Owner'},{pubkey:agent,role:'bot',label:'Fixture agent',title:'Fixture agent'}];
  window.toolCalls=[];window.reactionItems=[];
  const payload=()=>({revision:1,generatedAt:now(),needsYou:1,counts:{decisions:1,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:channel,channelName:'Fixture project',channelType:'stream',status:'needs_you',counts:{needs_you:1,in_flight:0,snoozed:0,settled:0},lastAt:now()}],threads:[{rootId:root,channelId:channel,channelName:'Fixture project',channelType:'stream',rootAt:now(),rootSnippet:'Review the proposed plan',title:'Review the proposed plan',lastId:root,lastAt:now(),lastLabel:'Fixture agent',lastSnippet:'Please review',status:'needs_you',reportKind:'question',count:1}]});
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
    switch(cmd){
      case 'app_info':return {version:'preview',commit:'tools-fixture'};
      case 'config_get':return 'http://127.0.0.1:19538';
      case 'signing_status':return {saved:true,pubkey:owner};
      case 'device_status':return {paired:true,scope:'triage'};
      case 'api_triage':return payload();
      case 'api_working':return {generatedAt:now(),entries:[]};
      case 'api_changes':await new Promise(r=>setTimeout(r,500));return {cursor:'1'.repeat(64),dataCursor:'1'.repeat(64),working:{generatedAt:now(),entries:[]}};
      case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
      case 'api_gx10':return {ok:false,stale:true};
      case 'api_version':return {version:'preview',commit:'tools-fixture'};
      case 'api_chat_config':return {ownerPubkey:owner,mediaHost:'relay.example',nip98EventsUrl:'https://relay.example/events'};
      case 'desktop_status':return {status:200,body:{enabled:false}};
      case 'api_canvas':if(window.offline)throw Error('Canvas temporarily unavailable');return {content:'Shared decision context\n\n<em>This stays literal text.</em>',updatedAt:'2026-11-03T00:00:00Z'};
      case 'api_members':return structuredClone(members);
      case 'api_people':return {members:[{pubkey:agent,role:'member',label:'Fixture agent',isAgent:true},{pubkey:human,role:'member',label:'Fixture human',isAgent:false}]};
      case 'api_agents':return [{pubkey:agent,name:'fixture',title:'Fixture agent',restartable:true,unit:'buzz-acp@fixture.service'},{pubkey:human,name:'disabled',title:'Disabled agent',restartable:false}];
      case 'agent_restart':window.toolCalls.push({cmd,args});await new Promise(r=>setTimeout(r,250));return {restarted:true,name:args.name,unit:'buzz-acp@fixture.service'};
      case 'dm_open':window.toolCalls.push({cmd,args});return channel;
      case 'member_change':window.toolCalls.push({cmd,args});if(args.add)members.push({pubkey:human,role:'member',label:'Fixture human',title:'Fixture human'});else members.splice(members.findIndex(m=>m.pubkey===args.pubkey),1);return structuredClone(members);
      case 'api_thread':return {events:[{id:root,pubkey:agent,label:'Fixture agent',createdAt:now(),content:'Please review this plan.',mentionsOwner:true}],total:1,truncated:false};
      case 'api_reactions':return {items:structuredClone(window.reactionItems),truncated:false};
      case 'reaction_add':window.toolCalls.push({cmd,args});window.reactionItems.push({eventId:args.eventId,pubkey:owner,emoji:args.emoji});return {items:structuredClone(window.reactionItems),truncated:false};
      case 'draft_get':return {text:'',recipients:[],attachments:[],pending:null};
      case 'draft_save':return null;
      case 'attachment_upload':{const b=Uint8Array.from(args.bytes);const h=[...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(x=>x.toString(16).padStart(2,'0')).join('');window.toolCalls.push({cmd,args:{name:args.name}});return {text:'',recipients:[],attachments:[{name:args.name,url:'https://relay.example/media/'+h+'.png',sha256:h,size:b.length,type:'image/png'}],pending:null}}
      default:throw Error('Unexpected IPC '+cmd);
    }
  }};`
  new Function(source) // Fail clearly if the injected fixture is not valid JavaScript.
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source})
  for(let n=0;n<50;n++){try{if((await fetch('http://127.0.0.1:19538')).ok)break}catch{}await delay(100)}
  await cdp('Page.navigate',{url:'http://127.0.0.1:19538'})
  await until(`document.body.textContent.includes('Fixture project')`)
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.matches(".project .head")&&b.getAttribute("aria-label")?.includes("#Fixture project")).click()`)
  await until(`!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Canvas')`)
  await clickText('Canvas')
  await until(`!!document.querySelector('[data-testid="project-canvas"]')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="project-canvas"] em')`),null,'Canvas text must not become arbitrary HTML')
  await shot('tools-canvas-fixture')
  await evaluate(`window.offline=true`);await clickText('Refresh')
  await until(`document.querySelector('[role="alert"]')?.textContent.includes('temporarily unavailable')`)
  assert.equal(await evaluate(`document.querySelector('[data-testid="project-canvas"]')`),null,'Never show a stale canvas as current after an error')
  await evaluate(`window.offline=false`);await clickText('Refresh');await until(`!!document.querySelector('[data-testid="project-canvas"]')`);await clickText('Close')
  await clickText('Members');await until(`document.querySelector('select[aria-label="Person to add"]')?.options.length===2`)
  assert.equal(await evaluate(`[...document.querySelectorAll('.person')].find(p=>p.textContent.includes('Owner')).querySelector('button')`),null,'Protect the owner')
  await evaluate(`(()=>{const s=document.querySelector('select');s.value='c'.repeat(64);s.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  await clickText('Add member');await until(`window.toolCalls.some(c=>c.cmd==='member_change')&&[...document.querySelectorAll('.person')].some(p=>p.textContent.includes('Fixture human'))`)
  await shot('tools-members-fixture')
  await evaluate(`[...document.querySelectorAll('.person')].find(p=>p.textContent.includes('Fixture human')).querySelector('button').click()`)
  assert.equal(await evaluate(`window.toolCalls.filter(c=>c.cmd==='member_change').length`),1,'Removal requires confirmation')
  await clickText('Cancel');assert.equal(await evaluate(`window.toolCalls.filter(c=>c.cmd==='member_change').length`),1)
  await clickText('Close');await clickText('← Back');await clickText('New Thread');await clickText('New DM')
  await until(`document.querySelectorAll('input[type="checkbox"]').length===2`)
  await evaluate(`document.querySelector('input[value="'+'c'.repeat(64)+'"]').click()`)
  await clickText('Open DM');await until(`!!document.querySelector('textarea')`)
  assert.deepEqual(await evaluate(`window.toolCalls.find(c=>c.cmd==='dm_open').args.participants`),['c'.repeat(64)])
  // An attached photo shows a thumbnail before Send (2026-11-22).
  await evaluate(`(async()=>{const c=document.createElement('canvas');c.width=120;c.height=80;const g=c.getContext('2d');g.fillStyle='#e0a030';g.fillRect(0,0,120,80);g.fillStyle='#3060c0';g.fillRect(30,20,60,40);const blob=await new Promise(r=>c.toBlob(r,'image/png'));const t=new DataTransfer();t.items.add(new File([blob],'photo.png',{type:'image/png'}));const i=document.querySelector('input[type="file"]');i.files=t.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  await until(`document.querySelector('[data-testid="composer-thumb"]')?.complete&&document.querySelector('[data-testid="composer-thumb"]').naturalWidth===120`)
  await shot('tools-attachment-thumbnail-fixture')
  await clickText('Close');await evaluate(`document.querySelector('[aria-label="Settings"]').click()`)
  await clickText('Restart an agent…');await until(`document.body.textContent.includes('Fixture agent')`)
  assert.equal(await evaluate(`document.body.textContent.includes('Disabled agent')`),false)
  await clickText('Restart…');assert.equal(await evaluate(`window.toolCalls.filter(c=>c.cmd==='agent_restart').length`),0)
  await clickText('Cancel');await clickText('Restart…');await shot('tools-restart-confirm-fixture');await clickText('Restart agent')
  await until(`document.body.textContent.includes('Restarted Fixture agent.')`)
  assert.equal(await evaluate(`window.toolCalls.filter(c=>c.cmd==='agent_restart').length`),1)
  await clickText('Close');await clickText('← Back')
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.matches(".project .head")&&b.getAttribute("aria-label")?.includes("#Fixture project")).click()`)
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')?.includes('Review the proposed plan')).click()`)
  await until(`document.querySelector('[data-testid="messages"]')?.textContent.includes('Please review this plan.')`)
  assert.equal(await evaluate(`document.querySelector('.reaction-row')`),null,'Messages without reactions have no empty emoji row')
  await evaluate(`window.reactionItems=[{eventId:'1'.repeat(64),pubkey:'a'.repeat(64),emoji:'👍'},{eventId:'1'.repeat(64),pubkey:'a'.repeat(64),emoji:'👍'},{eventId:'1'.repeat(64),pubkey:'b'.repeat(64),emoji:'👍'},{eventId:'1'.repeat(64),pubkey:'b'.repeat(64),emoji:'💬'},{eventId:'2'.repeat(64),pubkey:'b'.repeat(64),emoji:'❤️'}]`)
  // Reopening performs the same reaction read as opening any live thread.
  await clickText('← Back')
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')?.includes('Review the proposed plan')).click()`)
  await until(`document.querySelector('.reaction')?.textContent==='👍 2'`)
  assert.equal(await evaluate(`document.querySelectorAll('.reaction').length`),1,'Show only received reactions for this message')
  assert.equal(await evaluate(`document.querySelector('.reaction').tagName`),'SPAN','Received reactions are read-only badges')
  assert.equal(await evaluate(`document.querySelectorAll('.reaction-row button').length`),0,'No quick-reaction buttons')
  assert.equal(await evaluate(`window.toolCalls.filter(c=>c.cmd==='reaction_add').length`),0)
  await shot('tools-reactions-fixture')
  console.log('PASS: canvas read/error/retry, protected members/add/remove confirmation, new DM with photo thumbnail, restart confirmation/disabled agents, received reactions without quick-reaction buttons')
} catch(e) { console.error('Tools UI failure:',e);throw e
} finally {
  await cdp('Browser.close',{},null).catch(()=>{});
  vite.kill(); const exited=new Promise(r=>chrome.once('exit',r)); chrome.kill(); await Promise.race([exited,delay(1500)]);try {rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100})}catch{console.warn('Temporary browser profile retained:',profile)}
}
