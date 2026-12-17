// Real Svelte UI, with a public-data IPC fixture. No signing/keychain operations.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const children=[]
const run=(cmd,args)=>{const p=spawn(cmd,args,{stdio:'ignore'});children.push(p);return p}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const root='1'.repeat(64), other='2'.repeat(64), channel='11111111-1111-4111-8111-111111111111'
const alpha='0d3bf16295d06910bf3f5fb85967f532f3ab3cc2d0b698d5c7e41ba4ea5ee874',beta='78c8d5f08b79affd2b49c12a4b0062983475eb46c5296f62e338d74ff1fe4f7f'
let sid
const driver='http://127.0.0.1:19525'
async function wd(method,path,body) {
 const r=await fetch(driver+path,{method,headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined})
 const v=await r.json();if(v.value?.error)throw Error(v.value.message);return v.value
}
const exec=(script,args=[])=>wd('POST',`/session/${sid}/execute/sync`,{script,args})
async function until(script) {for(let n=0;n<80;n++){if(await exec(script))return;await wait(200)}throw Error(script)}
try {
 run(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver',['--port=19525','--allowed-ips=127.0.0.1'])
 run('node',['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','19526'])
 for(let n=0;n<50;n++){try{if((await fetch(driver+'/status')).ok && (await fetch('http://127.0.0.1:19526')).ok)break}catch{}await wait(100)}
 const session=await wd('POST','/session',{capabilities:{alwaysMatch:{browserName:'chrome','goog:chromeOptions':{binary:process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',args:['--headless=new','--no-sandbox','--disable-dev-shm-usage','--window-size=1256,900',`--user-data-dir=/tmp/sol-working-chrome-${process.pid}`]}}}})
 sid=session.sessionId
 const source=`
 window.activityEntries=[{channelId:'${channel}',rootId:'${root}',pubkey:'${alpha}',expiresAt:new Date(Date.now()+3600000).toISOString()}, {channelId:'${channel}',rootId:'${other}',pubkey:'${beta}',expiresAt:new Date(Date.now()+3600000).toISOString()}];
 const now=()=>new Date().toISOString();
 const t=(id,title)=>({rootId:id,channelId:'${channel}',channelName:'Hive',channelType:'stream',rootAt:now(),rootSnippet:title,lastId:id,lastAt:now(),lastLabel:'Owner',lastSnippet:title,status:'in_flight',count:1});
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 switch(cmd){
 case 'app_info':return {version:'test',commit:'working-preview'};
 case 'config_get':return 'http://127.0.0.1:19526';
 case 'signing_status':return {saved:false,pubkey:null};
 case 'device_status':return {paired:false};
 case 'api_changes':await new Promise(r=>setTimeout(r,500));return {cursor:JSON.stringify(window.activityEntries),dataCursor:String(window.dataVersion??0),working:{generatedAt:now(),entries:window.activityEntries}};
 case 'api_working':return {generatedAt:now(),entries:window.activityEntries};
 case 'api_triage':window.triageReads=(window.triageReads??0)+1;return {revision:1,generatedAt:now(),needsYou:0,counts:{decisions:0,done:0,unclassified:0,waiting:0,seedsDue:0},channels:[{channelId:'${channel}',channelName:'Hive',channelType:'stream',status:'in_flight',counts:{needs_you:0,in_flight:2,snoozed:0,settled:0},lastAt:now()}],threads:[t('${root}','Implement live working indicators'),t('${other}','Another agent in a different thread'),...(window.newThreads??[])]};
 case 'api_agent_tiles':return {agents:[{pubkey:'${alpha}',pool:'sample',poolTitle:'Sample',free:false,left:72,blocked:false,resetsAt:new Date(Date.now()+7200000).toISOString(),windowSeconds:18000,small:false}],uses:{}};
 case 'api_usage':return {refreshedAt:now(),cacheSeconds:300,providers:[]};
 case 'api_gx10':return {ok:false,stale:true};
 case 'api_version':return {version:'test',commit:'working-fixture'};
 case 'api_chat_config':return {ownerPubkey:'${'c'.repeat(64)}',mediaHost:'relay.example'};
 case 'api_members':return [{pubkey:'${alpha}',title:'Alpha Bee',role:'bot'},{pubkey:'${beta}',title:'Beta Bee',role:'bot'}];
 case 'api_thread':return {events:[{id:args.root,label:'Owner',createdAt:now(),content:'Please implement the live activity indicators.',mentionsOwner:false}],total:1,truncated:false};
 default:throw Error('Unexpected IPC '+cmd);
 }
 }};`
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Page.addScriptToEvaluateOnNewDocument',params:{source}})
 await wd('POST',`/session/${sid}/url`,{url:'http://127.0.0.1:19526'})
 await until('return !!document.querySelector("button.hex[data-working=true]")')
 const ringStyle=await exec('const ring=document.querySelector(".working-dash");const s=getComputedStyle(ring);return {stroke:s.stroke,width:s.strokeWidth,transform:s.transform,animation:s.animationName}')
 assert.notEqual(ringStyle.stroke,'rgba(0, 0, 0, 0)','Working ring must be visible without hover')
 assert.notEqual(ringStyle.stroke,'transparent','Working ring must be visible without hover')
 assert.equal(ringStyle.width,'7px','Working ring must keep its own stroke width')
 assert.notEqual(ringStyle.animation,'none','Working ring must animate without hover')
 const firstHex=await wd('POST',`/session/${sid}/element`,{using:'css selector',value:'button.hex[data-working=true]'})
 await wd('POST',`/session/${sid}/actions`,{actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',duration:0,origin:firstHex,x:0,y:0}]}]})
 await wait(200)
 const hoveredStyle=await exec('const s=getComputedStyle(document.querySelector(".working-dash"));return {stroke:s.stroke,width:s.strokeWidth,transform:s.transform}')
 assert.equal(hoveredStyle.stroke,ringStyle.stroke,'Hover must not recolour the working ring')
 assert.equal(hoveredStyle.width,ringStyle.width,'Hover must not resize the working ring')
 assert.equal(hoveredStyle.transform,ringStyle.transform,'Hover must not move the working ring')

 await exec('document.querySelector("button.hex").click()')
 await until(`return !!document.querySelector('[data-testid="hex-${root}"][data-working=true]')`)
 await exec(`document.querySelector('[data-testid="hex-${root}"]').click()`)
 await until(`return document.querySelector('[data-testid="recipient-${alpha}"]')?.classList.contains('agent-working')`)
 const subject=await exec(`const s=document.querySelector('[data-testid="thread-subject"]');const r=s.getBoundingClientRect();return {text:s.textContent,top:r.top,inActions:!!s.closest('.actions')}`)
 assert.equal(subject.text,'Implement live working indicators','Thread subject leads the side column')
 assert.ok(subject.inActions&&subject.top<200,'Subject sits at the top of the side column')
 assert.equal(await exec(`return document.querySelector('[data-testid="recipient-${beta}"]').classList.contains('agent-working')`),false)
 const readTile=()=>exec(`
   const tile=document.querySelector('[data-testid="recipient-${alpha}"]')
   const edge=getComputedStyle(tile,'::before')
   const glow=getComputedStyle(tile.querySelector('.badge'),'::before')
   return {animation:glow.animationName,background:glow.backgroundImage,label:tile.getAttribute('aria-label'),
     halo:edge.boxShadow, border:edge.borderColor, edgeWidth:edge.borderWidth, edgeAnimation:edge.animationName,
     edgeOpacity:Number(edge.opacity), badgeOpacity:Number(glow.opacity),
     fill:getComputedStyle(tile).backgroundColor, working:tile.querySelector('.working')?.textContent,
     arc:tile.querySelector('.arc')?.getAttribute('stroke-dasharray'), tick:!!tile.querySelector('.pace')}
 `)
 await until(`return !!document.querySelector('[data-testid="recipient-${alpha}"] .pace')`)
 const glow=await readTile()
 assert.notEqual(glow.fill,await exec(`return getComputedStyle(document.querySelector('[data-testid="recipient-${beta}"]')).backgroundColor`))
 assert.equal(glow.edgeWidth,'2px')
 assert.match(glow.halo,/inset/)
 assert.ok(glow.halo.includes(glow.border))
 assert.equal(await exec(`return getComputedStyle(document.querySelector('[data-testid="recipient-${beta}"]'),'::before').boxShadow`),'none')
 assert.ok(glow.arc && glow.tick)
 assert.notEqual(glow.animation,'none')
 assert.equal(glow.edgeAnimation,glow.animation)
 // Watch a real cycle in the narrow scrolling row. A static bright edge must fail.
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Emulation.setDeviceMetricsOverride',params:{width:360,height:800,deviceScaleFactor:1,mobile:true}})
 assert.equal(await exec('return innerWidth'),360)
 const samples=[]
 for(let i=0;i<30;i++) {
   const frame=await readTile()
   samples.push(frame.edgeOpacity)
   assert.ok(Math.abs(frame.edgeOpacity-frame.badgeOpacity)<0.02)
   assert.equal(frame.fill,glow.fill)
   assert.equal(frame.arc,glow.arc)
   assert.ok(frame.tick)
   if(Math.min(...samples)<0.42 && Math.max(...samples)>0.93)break
   await wait(100)
 }
 assert.ok(Math.max(...samples)-Math.min(...samples)>0.5,'The whole border must pulse')
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Emulation.clearDeviceMetricsOverride',params:{}})
 assert.match(glow.background,/radial-gradient/)
 assert.match(glow.label,/Working, Sample: 28% used/)
 assert.equal(glow.working,'working')
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Emulation.setEmulatedMedia',params:{features:[{name:'prefers-reduced-motion',value:'reduce'}]}})
 const steady=await readTile()
 assert.equal(steady.animation,'none')
 assert.equal(steady.edgeAnimation,'none')
 assert.equal(steady.edgeOpacity,1)
 assert.equal(steady.halo,glow.halo)
 assert.equal(steady.background,glow.background)
 assert.equal(steady.arc,glow.arc)
 assert.ok(steady.tick)
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Emulation.setEmulatedMedia',params:{features:[{name:'prefers-reduced-motion',value:'no-preference'}]}})
 mkdirSync('/tmp/sol-working-shots',{recursive:true})
 const shot=await wd('GET',`/session/${sid}/screenshot`)
 writeFileSync('/tmp/sol-working-shots/thread-working.png',Buffer.from(shot,'base64'))
 const beforeRemoval=await exec('return window.triageReads');
 await exec('window.activityEntries=[]')
 await until('return !document.querySelector(".agent-working")');
 const idle=await readTile()
 assert.equal(idle.background,'none')
 assert.equal(idle.halo,'none')
 assert.equal(idle.edgeAnimation,'none')
 assert.equal(idle.fill,glow.fill)
 assert.equal(idle.arc,glow.arc)
 assert.ok(idle.tick)
 assert.doesNotMatch(idle.label,/Working/)
 assert.equal(await exec('return window.triageReads'),beforeRemoval,'Activity-only changes must not fetch full triage')
 await exec('document.querySelector("button.btn").click()')
 await until('return !!document.querySelector("button.hex")')
 assert.equal(await exec('return !!document.querySelector(".working-ring")'),false)
 await exec(`window.newThreads=[{rootId:'${'3'.repeat(64)}',channelId:'${channel}',rootAt:new Date().toISOString(),lastAt:new Date().toISOString(),lastId:'${'3'.repeat(64)}',rootSnippet:'A new thread from another device',lastSnippet:'A new thread from another device',status:'in_flight',count:1}];window.dataVersion=1`);
 await until(`return !!document.querySelector('[data-testid="hex-${'3'.repeat(64)}"]')`);
 // Turn both agents back on, then display the project cells for visual inspection.
 await exec(`window.activityEntries=[{channelId:'${channel}',rootId:'${root}',pubkey:'${alpha}',expiresAt:new Date(Date.now()+3600000).toISOString()}]`)
 await until('return !!document.querySelector(".working-ring")')
 const cells=await wd('GET',`/session/${sid}/screenshot`)
 writeFileSync('/tmp/sol-working-shots/cells-working.png',Buffer.from(cells,'base64'))
 await wd('POST',`/session/${sid}/goog/cdp/execute`,{cmd:'Emulation.setEmulatedMedia',params:{features:[{name:'prefers-reduced-motion',value:'reduce'}]}})
 assert.equal(await exec('return getComputedStyle(document.querySelector(".working-dash")).display'),'none')
 console.log('PASS: project/thread rings; phone border pulses with badge; exact agent; unrelated agent idle; removal clears rings/buttons; Reduce Motion static; new thread arrives from notification; activity changes avoid full triage reads')
} finally {
 if(sid)await wd('DELETE',`/session/${sid}`).catch(()=>{})
 for(const child of children)child.kill()
}
