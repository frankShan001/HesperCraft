'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {StudioStore}=require('../../control-plane/src/studio-store.cjs'),{StudioScheduler}=require('../src/studio-scheduler');
const scope={ownerId:'owner',deviceId:'canonical'},flush=()=>new Promise(r=>setTimeout(r,15));
function fixture(t,{capacity=2,exit=true}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-scheduler-'));const store=new StudioStore(dir),runners=[],events=[];
 const scheduler=new StudioScheduler({store,capacity,onEvent:(scope,v)=>events.push(v),runnerFactory:(input,event)=>{
  const runner={input,event,commands:[],send:v=>runner.commands.push(v),close(){},async closeAndWait(){return exit;}};runners.push(runner);queueMicrotask(()=>event({type:'ready'}));return runner;
 }});t.after(async()=>{await scheduler.close();fs.rmSync(dir,{recursive:true,force:true});});
 const a=store.create(scope,{name:'A',requestId:'a'}),b=store.create(scope,{name:'B',requestId:'b'});
 const submit=(p,key,extra={})=>scheduler.submit(scope,{sessionId:'chat',projectId:p.projectId,requestId:key,text:'edit '+p.name,toolId:'codebuddy',originDeviceId:'phone',...extra});
 return {store,scheduler,runners,events,a,b,submit};
}
test('one conversation sequences two independent apps by default and resumes separate native contexts',async t=>{
 const f=fixture(t);f.submit(f.a,'a');f.submit(f.b,'b');await flush();assert.equal(f.runners.length,1);assert.equal(f.runners[0].input.studio.projectId,f.a.projectId);
 f.runners[0].event({type:'complete'});await flush();assert.equal(f.runners.length,2);assert.equal(f.runners[1].input.studio.projectId,f.b.projectId);assert.notEqual(f.runners[0].input.studio.contextId,f.runners[1].input.studio.contextId);
 f.runners[1].event({type:'complete'});await flush();f.submit(f.a,'again');await flush();assert.equal(f.runners[2].input.resumeRequired,true);assert.equal(f.runners[2].input.studio.contextId,f.runners[0].input.studio.contextId);
});
test('external source or phone blockers stop native rebuild loops and preserve the context for an explicit retry',async t=>{
 for(const code of ['E_SOURCE_TASK','E_DEVICE_OFFLINE']){
  const f=fixture(t);f.scheduler.toolHandler=async()=>{throw Object.assign(Error('private /root/secret-token'),{code});};
  const first=f.submit(f.a,'blocked-'+code);await flush();const runner=f.runners[0];
  runner.event({type:'capability',id:'install',name:'harmony_project_install',args:{directory:'project',buildId:'build-fixture'}});await flush();
  const reply=runner.commands.find(c=>c.type==='toolResult').result;
  assert.equal(reply.code,code);assert.equal(reply.retryable,false);assert(!JSON.stringify(reply).includes('/root/'));
  assert.equal(f.store.executions(scope).find(e=>e.executionId===first.executionId).state,'failed');
  assert.equal(f.store.read().locks[f.a.workspaceId],undefined);
  runner.event({type:'capability',id:'late-build',name:'harmony_project_build',args:{}});await flush();assert.equal(f.runners.length,1);
  assert.equal(runner.commands.filter(c=>c.type==='toolResult').length,1);
  f.submit(f.a,'explicit-retry-'+code);await flush();assert.equal(f.runners.length,2);
  assert.equal(f.runners[1].input.resumeRequired,true);assert.equal(f.runners[1].input.studio.contextId,runner.input.studio.contextId);
 }
});
test('a nonretryable capability failure retains quarantine when helper exit cannot be confirmed',async t=>{
 const f=fixture(t,{exit:false});f.scheduler.toolHandler=async()=>{throw Object.assign(Error('offline'),{code:'E_DEVICE_OFFLINE'});};
 const first=f.submit(f.a,'blocked');await flush();f.runners[0].event({type:'capability',id:'prepare',name:'harmony_project_prepare',args:{directory:'project'}});await flush();
 const value=f.store.executions(scope).find(e=>e.executionId===first.executionId);assert.equal(value.state,'quarantined');
 assert(f.store.read().locks[f.a.workspaceId]);f.submit(f.a,'waiting');await flush();assert.equal(f.runners.length,1);
});
test('unknown capability diagnostics cannot select prototype entries or expose raw messages',async t=>{
 const f=fixture(t);f.scheduler.toolHandler=async()=>{throw Object.assign(Error('private diagnostic'),{code:'constructor'});};
 const first=f.submit(f.a,'unknown');await flush();f.runners[0].event({type:'capability',id:'prepare',name:'harmony_project_prepare',args:{directory:'project'}});await flush();
 const reply=f.runners[0].commands.find(c=>c.type==='toolResult').result;assert.deepEqual(reply,{ok:false,code:'E_STUDIO_TOOL'});
 assert.equal(f.store.executions(scope).find(e=>e.executionId===first.executionId).state,'running');
});
test('cold restart counts an unknown executor against capacity until trusted reconciliation',async t=>{
 const f=fixture(t,{capacity:1}),one=f.submit(f.a,'before');await flush();f.scheduler.closed=true;
 const after=new StudioScheduler({store:f.store,capacity:1,runnerFactory:()=>{throw Error('must remain blocked');}});t.after(()=>after.close());
 after.submit(scope,{sessionId:'chat',projectId:f.b.projectId,requestId:'after',text:'edit',toolId:'codebuddy',originDeviceId:'phone'});await flush();assert.equal(after.active.size,0);
 assert.equal(f.store.executions(scope).find(e=>e.executionId===one.executionId).state,'quarantined');
});

test('each selected target receives its own assignment and repeated native activity is bounded',async t=>{
 const f=fixture(t);f.scheduler.configure(scope,'chat',true);f.submit(f.a,'a',{text:'check both selected apps'});f.submit(f.b,'b',{text:'check both selected apps'});await flush();
 for(let i=0;i<2;i++){
  const prompt=f.runners[i].commands.find(c=>c.type==='prompt');assert(prompt.text.includes('只负责工程 '+JSON.stringify(i===0?'A':'B')));assert(prompt.text.includes('其他目标由各自的独立执行器处理'));assert(prompt.text.endsWith('check both selected apps'));
  for(let n=0;n<100;n++)f.runners[i].event({type:'activity',text:'thinking'});
 }
 await flush();assert.equal(f.events.filter(e=>e.type==='activity').length,2);assert.equal(f.store.executions(scope)[0].text,'check both selected apps');
});
test('permission choices must be offered by the current worker and result events retain the selected meaning',async t=>{
 const f=fixture(t),one=f.submit(f.a,'one');await flush();f.runners[0].event({type:'permission',permissionId:'p',toolCallId:'native-write',options:[{optionId:'yes',kind:'allow_once',name:'Allow once'}]});await flush();
 assert.throws(()=>f.scheduler.permission(scope,{executionId:one.executionId,permissionId:'p',optionId:'invented'}),{code:'E_AGENT_PERMISSION'});
 f.scheduler.permission(scope,{executionId:one.executionId,permissionId:'p',optionId:'yes'});const resolved=f.events.find(e=>e.type==='permissionResolved');assert.equal(resolved.selectedOptionKind,'allow_once');assert.equal(resolved.toolCallId,'native-write');
});
test('explicit parallel execution isolates app contexts; failure or targeted stop does not stop the other app',async t=>{
 const f=fixture(t);f.scheduler.configure(scope,'chat',true);const a=f.submit(f.a,'a'),b=f.submit(f.b,'b');await flush();assert.equal(f.runners.length,2);
 await f.scheduler.cancel(scope,{sessionId:'chat',executionId:a.executionId});assert.equal(f.store.executions(scope).find(e=>e.executionId===a.executionId).state,'cancelled');assert.equal(f.store.executions(scope).find(e=>e.executionId===b.executionId).state,'running');
 assert(f.events.filter(e=>e.type==='execution').every(e=>e.projectId&&e.contextId));
});
test('parallel requests for the same workspace queue and dependency failure blocks dependent work',async t=>{
 const f=fixture(t);f.scheduler.configure(scope,'chat',true);const a=f.submit(f.a,'a');f.submit(f.a,'again');f.submit(f.b,'dependent',{dependencies:[a.executionId]});await flush();assert.equal(f.runners.length,1);
 f.runners[0].event({type:'failure',code:'E_BUILD'});await flush();assert.equal(f.runners.length,2);assert.equal(f.store.executions(scope).find(e=>e.requestId==='dependent').state,'failed');
});
test('unknown process exit keeps the writer fence and resource slot quarantined',async t=>{
 const f=fixture(t,{capacity:1,exit:false});const a=f.submit(f.a,'a');f.submit(f.b,'b');await flush();f.runners[0].event({type:'complete'});await flush();assert.equal(f.runners.length,1);assert.equal(f.store.executions(scope).find(e=>e.executionId===a.executionId).state,'quarantined');
});
test('accepted retries do not launch another native turn and stopping all clears pending work',async t=>{
 const f=fixture(t);const one=f.submit(f.a,'same'),retry=f.submit(f.a,'same');assert.equal(one.executionId,retry.executionId);f.submit(f.b,'queued');await flush();assert.equal(f.runners.length,1);
 await f.scheduler.cancel(scope,{sessionId:'chat'});assert(f.store.executions(scope).every(e=>e.state==='cancelled'));
});
