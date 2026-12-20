// Real Svelte UI with an IPC fixture: Settle shows an Undo toast that reverses
// it, and a settle suggestion is not offered while an agent waits on the owner.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const children=[]
const run=(cmd,args)=>{const p=spawn(cmd,args,{stdio:'ignore'});children.push(p);return p}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const root='1'.repeat(64), asking='2'.repeat(64), channel='11111111-1111-4111-8111-111111111111'
const other='6'.repeat(64)
const choice='3'.repeat(64), ordinary='4'.repeat(64), multi='5'.repeat(64), owner='c'.repeat(64), agent='a'.repeat(64)
let sid
const driver='http://127.0.0.1:19535'
async function wd(method,path,body) {
 const r=await fetch(driver+path,{method,headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined})
 const v=await r.json();if(v.value?.error)throw Error(v.value.message);return v.value
}
const exec=(script,args=[])=>wd('POST',`/session/${sid}/execute/sync`,{script,args})
async function until(script) {for(let n=0;n<80;n++){if(await exec(script))return;await wait(200)}throw Error(script+'\n'+await exec('return [...document.querySelectorAll("[data-testid]")].map(e=>e.dataset.testid).join(" ")+" | "+document.body.innerText.slice(0,500)'))}
const shots=process.env.SHOTS ?? '/tmp/undo-shots'
try {
 run(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver',['--port=19535','--allowed-ips=127.0.0.1'])
 run('node',['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','19536'])
 for(let n=0;n<50;n++){try{if((await fetch(driver+'/status')).ok)break}catch{}await wait(100)}
 await wait(500)
 const session=await wd('POST','/session',{capabilities:{alwaysMatch:{browserName:'chrome','goog:chromeOptions':{binary:process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',args:['--headless=new','--no-sandbox','--disable-dev-shm-usage','--window-size=1256,900',`--user-data-dir=/tmp/undo-chrome-${process.pid}`]}}}})
 sid=session.sessionId
 const source=`
 window.calls=[];window.replyCalls=[];window.st={'${root}':'needs_you','${asking}':'needs_you'};
 const now=()=>new Date().toISOString();
 const t=(id,title,extra)=>({rootId:id,channelId:'${channel}',channelName:'Hive',channelType:'stream',rootAt:now(),rootSnippet:title,lastId:id,lastAt:now(),lastLabel:'Codex',lastSnippet:title,status:window.st[id],reportKind:'question',mentionLastId:id,mentionLastAt:now(),count:1,...extra});
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 switch(cmd){
 case 'app_info':return {version:'test',commit:'undo-preview'};
 case 'config_get':return 'http://127.0.0.1:19536';
 case 'signing_status':return {saved:true,pubkey:'${owner}'};
 case 'device_status':return {paired:true,scope:'triage',label:'test'};
 case 'api_changes':await new Promise(r=>setTimeout(r,500));return {cursor:'0',dataCursor:'0',working:{generatedAt:now(),entries:[]}};
 case 'api_working':return {generatedAt:now(),entries:[]};
 case 'api_triage':{
   const snapshot = {revision:1,generatedAt:now(),needsYou:2,counts:{decisions:2,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:'${channel}',channelName:'Hive',channelType:'stream',status:'needs_you',counts:{needs_you:2,in_flight:0,snoozed:0,settled:0},lastAt:now()},
     {channelId:'other',channelName:'Other',channelType:'stream',status:'needs_you',counts:{needs_you:1,in_flight:0,snoozed:0,settled:0},lastAt:now()}],
     threads:[t('${root}','Finished work to settle'),t('${asking}','Agent still asking',{proposal:{id:'p1',verdict:'settle',reason:'PR merged',stale:false,blocked:true},openAsk:{id:'${asking}',at:now(),kind:'question'}}),
       t('${other}','My new choice',{channelId:'other',channelName:'Other',status:'needs_you'})]};
   if (window.hold && window.calls.length) {
     window.hold=false;
     await new Promise(resolve=>window.release=resolve);
   }
   return snapshot;
 }
 case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
 case 'api_gx10':return {ok:false,stale:true};
 case 'api_version':return {version:'test',commit:'undo-fixture'};
 case 'api_chat_config':return {ownerPubkey:'${'c'.repeat(64)}',mediaHost:'relay.example'};
 case 'api_members':return [{pubkey:'${agent}',role:'bot',title:'Codex'}];
 case 'api_reactions':return {items:[],truncated:false};
 case 'api_thread':{
   const event=(id,content,choices)=>({id,label:'Codex',pubkey:'${agent}',createdAt:now(),content,mentionsOwner:true,...(choices?{choices}:{})});
   const events=args.root==='${asking}' ? [
     event('${asking}','Continue?\\nChoices: Yes / No\\nStatus: question',{questions:[{prompt:'Continue?',options:['Yes','No'],multiple:false}],answered:false}),
     event('${ordinary}','Which build?\\nStatus: question'),
     event('${choice}','Run checks?\\nChoices: Yes / No\\nStatus: review',{questions:[{prompt:'Run checks?',options:['Yes','No'],multiple:false}],answered:false}),
     event('${multi}','Two quick ones.\\n\\n**Which build?**\\nChoices: Beta / Release\\n\\nWhich devices?\\nChoices (all that apply): iPhone / iPad / Mac\\nStatus: question',{questions:[{prompt:'Which build?',options:['Beta','Release'],multiple:false},{prompt:'Which devices?',options:['iPhone','iPad','Mac'],multiple:true}],answered:false})
   ] : [event(args.root,'Done.')];
   return {ownerPubkey:'${owner}',events,items:events.map(e=>({kind:'message',eventId:e.id})),total:events.length,truncated:false};
 }
 case 'send_message':window.replyCalls.push(args);return {status:'sent',eventId:'test-reply'};
 case 'triage_action':{
   const b=args.body;window.calls.push(b.action+':'+(b.items?.[0]?.rootId??b.rootIds?.[0]));
   if(b.action==='snooze')window.st[b.rootIds[0]]='snoozed';
   if(b.action==='settle')window.st[b.items[0].rootId]='settled';
   if(b.action==='undo'){window.st[b.rootIds[0]]='needs_you';return {refused:[]}}
   return {}
 }
 default:return null;
 }
 }};`
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Page.addScriptToEvaluateOnNewDocument',params:{source}})
 await wd('POST',`/session/${sid}/url`,{url:'http://127.0.0.1:19536'})
 await until('return !!document.querySelector(".project .head")')
 await exec('document.querySelector(".project .head").click()')
 // Blocked suggestion: explained, no accept button.
 await until(`return !!document.querySelector('[data-testid="thread-${asking}"]')`)
 await exec(`document.querySelector('[data-testid="thread-${asking}"]').click()`)
 await until('return document.body.innerText.includes("Not offered: an agent is still waiting on your answer.")')
 assert.equal(await exec('return [...document.querySelectorAll("button")].some(b=>b.textContent.includes("Accept suggested settlement"))'),false)
 const actions = '[data-testid="quick-replies-' + choice + '"]'
 await until(`return !!document.querySelector('${actions}')`)
 assert.equal(await exec(`return !!document.querySelector('[data-testid="quick-replies-${ordinary}"]')`),false)
 await exec(`document.querySelector('${actions} button:last-child').click()`)
 await exec('document.querySelector("[data-testid=quick-reply-pending] button").click()')
 await wait(2200)
 assert.equal(await exec('return window.replyCalls.length'),0)
 // Right-click keeps the browser's own menu (Copy); no quick-reply menu.
 assert.equal(await exec(`return !document.querySelector('[data-event="${choice}"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`),false)
 assert.equal(await exec(`return !!document.querySelector('[aria-label="Quick replies"]')`),false)
 await exec(`document.querySelector('${actions} button:first-child').click()`)
 await until(`return !!document.querySelector('[data-testid="quick-reply-answered-${choice}"]')`)
 assert.deepEqual(await exec('return window.replyCalls'), [{
   channelId:channel,rootId:asking,content:'@Codex Yes',recipients:[agent],requestId:choice
 }])
 assert.equal(await exec(`return !!document.querySelector('[data-testid="quick-replies-${asking}"] button:not(:disabled)')`),true)
 // Multiple choice: pick one + all that apply, then Send.
 const multiSel = '[data-testid="quick-replies-' + multi + '"]'
 const send = `document.querySelector('[data-testid="quick-reply-send-${multi}"]')`
 const tap = label => exec(`[...document.querySelectorAll('${multiSel} button')].find(b=>b.textContent.trim().replace(/^✓ /,'')===arguments[0]).click()`,[label])
 await until(`return !!${send}`)
 assert.equal(await exec(`return ${send}.disabled`),true)
 await tap('iPad'); await tap('Mac'); await tap('iPad'); await tap('iPhone')
 assert.equal(await exec(`return ${send}.disabled`),true, 'pick-one question still unanswered')
 await tap('Release'); await tap('Beta')
 assert.deepEqual(await exec(`return [...document.querySelectorAll('${multiSel} button[aria-pressed="true"]')].map(b=>b.textContent.trim())`),['Beta','✓ iPhone','✓ Mac'])
 mkdirSync(shots,{recursive:true})
 await exec(`document.querySelector('${multiSel}').scrollIntoView()`)
 writeFileSync(`${shots}/multi-choice.png`,Buffer.from(await wd('GET',`/session/${sid}/screenshot`),'base64'))
 await exec(`${send}.click()`)
 await until(`return !!document.querySelector('[data-testid="quick-reply-answered-${multi}"]')`)
 assert.deepEqual(await exec('return window.replyCalls[1]'), {
   channelId:channel,rootId:asking,content:'@Codex\n1. Which build? → Beta\n2. Which devices? → iPhone, Mac',recipients:[agent],requestId:multi
 })
 mkdirSync(shots,{recursive:true})
 writeFileSync(`${shots}/blocked-suggestion.png`,Buffer.from(await wd('GET',`/session/${sid}/screenshot`),'base64'))
 // Settle, then Undo.
 await exec('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Back")).click()')
 await until(`return !document.querySelector('[data-testid="thread-subject"]') && !!document.querySelector('[data-testid="thread-${root}"]')`)
 await exec(`document.querySelector('[data-testid="thread-${root}"]').click()`)
 await until('const b=document.querySelector("[data-testid=settle]");return b && !b.disabled && document.querySelector("[data-testid=thread-subject]").textContent==="Finished work to settle"')
 await exec('document.querySelector("[data-testid=settle]").click()')
 await until('return !!document.querySelector("[data-testid=undo-triage]")')
 await until('return document.querySelector("[data-testid=thread-subject]")?.textContent==="Agent still asking"')
 writeFileSync(`${shots}/undo-toast.png`,Buffer.from(await wd('GET',`/session/${sid}/screenshot`),'base64'))
 await exec('document.querySelector("[data-testid=undo-triage]").click()')
 await until('return !document.querySelector("[data-testid=undo-triage]")')
 await until(`return window.st['${root}']==='needs_you' && window.calls.join()===\`settle:${root},undo:${root}\``)
 // Delay the refresh, not the write. Undo is already visible at this point.
 const title = 'document.querySelector("[data-testid=thread-subject]")?.textContent'
 const openCard = async id => {
   await until(`return !!document.querySelector('[data-testid="thread-${id}"]')`)
   await exec(`document.querySelector('[data-testid="thread-${id}"]').click()`)
   await until('return !!' + title)
 }
 for (const action of ['settle', 'snooze']) {
   await wd('POST',`/session/${sid}/url`,{url:'http://127.0.0.1:19536'})
   await openCard(root)
   await until('const b=document.querySelector("[data-testid=settle]"); return b && !b.disabled')
   await exec('window.hold=true; localStorage.removeItem("hive.thread-trace.v1")')
   if (action === 'settle') {
     await exec('document.querySelector("[data-testid=settle]").click()')
   } else {
     await exec('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Snooze…")).click()')
     await until('return !!document.querySelector(".snooze-menu button")')
     await exec('document.querySelector(".snooze-menu button").click()')
   }
   await until('return !!window.release && !!document.querySelector("[data-testid=undo-triage]")')
   if (action === 'settle') {
     await exec('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Back")).click()')
     await openCard(other)
   } else {
     await exec('document.querySelector("[data-testid=undo-triage]").click()')
     await until('return window.calls.length===2')
     assert.deepEqual(await exec('return window.calls'), [`snooze:${root}`, `undo:${root}`])
   }
   const expected = action === 'settle' ? 'My new choice' : 'Finished work to settle'
   assert.equal(await exec('return '+title), expected)
   await exec('window.release()')
   await until('return JSON.parse(localStorage.getItem("hive.thread-trace.v1") || "[]").some(e=>e.step==="superseded")')
   assert.equal(await exec('return '+title), expected)
   if (action === 'snooze') await until('const b=document.querySelector("[data-testid=settle]"); return b && !b.disabled && !document.querySelector("[data-testid=wake]")')
   assert.equal(await exec('return window.replyCalls.length'), 0)
 }
 console.log('PASS: quick replies, normal Settle and Undo, newer project tap during Settle, Undo during Snooze')
} finally {
 if(sid)await wd('DELETE',`/session/${sid}`).catch(()=>{})
 for(const child of children)child.kill()
}
