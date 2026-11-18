'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ConversationService}=require('../src/conversation-service');
const devices=require('../src/device-context');
function fixture(t,options={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'native-chat-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const session={sessionId:'one',archived:false};let deleted=false,callback;const commands=[];
  const sessions={scoped:(o,d,s)=>{if(deleted||o!=='owner'||d!=='phone'||s!=='one')throw Object.assign(Error(),{code:'E_SESSION_NOT_FOUND'});return session;},isDeleted:()=>deleted,touch:()=>{},setPermissionMode:(o,d,s,m)=>{sessions.scoped(o,d,s);session.permissionMode=m;return session;}};
  const factory=(input,onEvent)=>{callback=onEvent;return {send:value=>commands.push(value),close:()=>commands.push({type:'closed'})};};
  const service=new ConversationService({directory,sessions,runnerFactory:factory,...options});
  const request=(op,args={})=>({op,ownerId:'owner',deviceId:'phone',args:{sessionId:'one',...args}});
  return {directory,session,sessions,service,request,commands,emit:v=>callback(v),remove:()=>{deleted=true;}};
}

test('tool events retain concrete studio operations across updates without guessing from output',async t=>{
 const f=fixture(t);t.after(()=>f.service.close());
 await f.service.handle(f.request('conversation.send',{requestId:'m',text:'prepare'}));f.emit({type:'ready'});
 f.emit({type:'tool',toolCallId:'one',title:'DeferExecuteTool',status:'in_progress',rawInput:{name:'mcp__personal-factory__harmony_project_prepare'}});
 f.emit({type:'tool',toolCallId:'one',title:'DeferExecuteTool',status:'completed',rawOutput:{ok:true}});
 f.emit({type:'tool',toolCallId:'two',title:'DeferExecuteTool',status:'completed',rawOutput:{name:'harmony_project_install'}});
 const page=await f.service.handle(f.request('conversation.events'));
 const calls=page.events.filter(e=>e.type==='tool');
 assert.deepEqual(calls.map(e=>e.title),['准备鸿蒙工程','准备鸿蒙工程','调用工作室工具']);
});
test('shared native conversation retains each turn device for tools and isolates duplicate client request IDs',async t=>{
 const seen=[],f=fixture(t,{toolHandler:async()=>{seen.push(devices.current());return {ok:true};}});t.after(()=>f.service.close());
 await devices.run('phone',()=>f.service.handle(f.request('conversation.send',{requestId:'same',text:'from A'})));f.emit({type:'ready'});
 await devices.run('second',()=>f.service.handle(f.request('conversation.send',{requestId:'same',text:'from B'})));
 f.emit({type:'capability',id:'tool-a',name:'factory_applications',args:{}});await new Promise(r=>setImmediate(r));
 assert.equal(seen.at(-1),'phone');f.emit({type:'complete',requestId:'same'});assert.equal(f.commands.findLast(x=>x.type==='prompt').text,'from B');
 f.emit({type:'capability',id:'tool-b',name:'factory_applications',args:{}});await new Promise(r=>setImmediate(r));assert.equal(seen.at(-1),'second');
 const a=await devices.run('phone',()=>f.service.handle(f.request('conversation.events'))),b=await devices.run('second',()=>f.service.handle(f.request('conversation.events')));
 assert.equal(a.events.filter(x=>x.type==='user').length,2);assert.equal(b.events.filter(x=>x.type==='user').length,2);
 assert.equal(b.events.find(x=>x.type==='user'&&x.text==='from B').requestId,'same');assert(b.events.find(x=>x.type==='user'&&x.text==='from A').requestId.startsWith('shared-'));
 await devices.run('second',()=>f.service.handle(f.request('conversation.send',{requestId:'same',text:'from B'})));assert.equal(f.commands.filter(x=>x.type==='prompt').length,2);
});
test('chat is persisted separately, idempotent, streamed and survives service restart without replaying tools',async t=>{
  const f=fixture(t);await f.service.handle(f.request('conversation.send',{requestId:'msg1',text:'Create HTML'}));
  assert.equal(fs.existsSync(path.join(f.directory,'tasks.json')),false);
  f.emit({type:'ready',toolId:'codebuddy'});assert.equal(f.commands.length,1);assert.equal(f.commands[0].text,'Create HTML');
  f.emit({type:'message',requestId:'msg1',text:'Writing now'});
  let page=await f.service.handle(f.request('conversation.events',{afterSeq:0}));assert(page.events.some(x=>x.text==='Writing now'));assert.equal(page.running,true);
  await f.service.handle(f.request('conversation.send',{requestId:'msg1',text:'Create HTML'}));assert.equal(f.commands.length,1);
  await assert.rejects(f.service.handle(f.request('conversation.send',{requestId:'msg1',text:'different'})),{code:'E_CONVERSATION_CONFLICT'});
  const restored=new ConversationService({directory:f.directory,sessions:f.sessions,runnerFactory:()=>{throw Error('should not run');}});
  page=await restored.handle(f.request('conversation.events',{afterSeq:0}));assert(page.events.some(x=>x.type==='interrupted'));assert.equal(page.running,false);
});

test('automatic approval resolves current and later permissions once; ask mode restores confirmation',async t=>{
 const f=fixture(t);t.after(()=>f.service.close());
 await f.service.handle(f.request('conversation.send',{requestId:'m',text:'read workspace'}));f.emit({type:'ready'});
 const options=[{optionId:'once',name:'Once',kind:'allow_once'},{optionId:'always',name:'Always',kind:'allow_always'}];
 f.emit({type:'permission',permissionId:'p1',options});assert.equal(f.commands.at(-1).type,'prompt');
 await f.service.handle(f.request('conversation.configure',{permissionMode:'auto'}));
 assert.deepEqual(f.commands.at(-1),{type:'permission',permissionId:'p1',optionId:'once'});
 f.emit({type:'permission',permissionId:'p2',options});assert.deepEqual(f.commands.at(-1),{type:'permission',permissionId:'p2',optionId:'once'});
 await f.service.handle(f.request('conversation.configure',{permissionMode:'ask'}));const n=f.commands.length;
 f.emit({type:'permission',permissionId:'p3',options});assert.equal(f.commands.length,n);
 const page=await f.service.handle(f.request('conversation.events'));assert.equal(page.permissionMode,'ask');assert(page.events.some(e=>e.type==='permission'&&e.permissionId==='p3'));
});

test('full access boundary changes require idle execution and reopen the existing workspace with explicit scope',async t=>{
 const inputs=[];const f=fixture(t,{runnerFactory:(input,onEvent)=>{inputs.push(input);return {send:()=>{},close:()=>{}};}});t.after(()=>f.service.close());
 await f.service.handle(f.request('conversation.configure',{permissionMode:'full'}));
 await f.service.handle(f.request('conversation.send',{requestId:'m',text:'read node file'}));assert.equal(inputs[0].permissionMode,'full');
 await assert.rejects(f.service.handle(f.request('conversation.configure',{permissionMode:'ask'})),{code:'E_AGENT_MODE_BUSY'});
 assert.equal(f.session.permissionMode,'full');
 await assert.rejects(f.service.handle(f.request('conversation.configure',{permissionMode:'invented'})),{code:'E_CONVERSATION_INPUT'});
});
test('permission options are bound to this session; deletion rejects late output and access',async t=>{
  const f=fixture(t);await f.service.handle(f.request('conversation.send',{requestId:'msg1',text:'write a file'}));f.emit({type:'ready'});
  f.emit({type:'permission',requestId:'msg1',permissionId:'7',toolCallId:'call-write',title:'Write',options:[{optionId:'yes',name:'Allow once',kind:'allow_once'}]});
  await assert.rejects(f.service.handle(f.request('conversation.permission',{permissionId:'7',optionId:'bogus'})),{code:'E_AGENT_PERMISSION'});
  await f.service.handle(f.request('conversation.permission',{permissionId:'7',optionId:'yes'}));assert.equal(f.commands.at(-1).type,'permission');
  const events=(await f.service.handle(f.request('conversation.events'))).events;
  assert.equal(events.find(e=>e.type==='permission').toolCallId,'call-write');
  const resolution=events.find(e=>e.type==='permissionResolved');assert.equal(resolution.toolCallId,'call-write');
  assert.equal(resolution.selectedOptionKind,'allow_once');assert.equal(resolution.selectedOptionName,'Allow once');
  f.remove();f.emit({type:'message',text:'late'});await assert.rejects(f.service.handle(f.request('conversation.events')),{code:'E_SESSION_NOT_FOUND'});
});
test('two messages use the same native process in order and queued messages can be cancelled',async t=>{
  const f=fixture(t);await f.service.handle(f.request('conversation.send',{requestId:'a',text:'first'}));f.emit({type:'ready'});
  await f.service.handle(f.request('conversation.send',{requestId:'b',text:'next'}));assert.equal(f.commands.length,1);
  f.emit({type:'complete',requestId:'a'});assert.equal(f.commands[1].text,'next');
  await f.service.handle(f.request('conversation.stop'));assert.equal(f.commands.at(-1).type,'cancel');
});

test('changing a model waits until the existing native turn has ended',async t=>{
  const f=fixture(t);t.after(()=>f.service.close());
  await f.service.handle(f.request('conversation.send',{requestId:'m',text:'hello'}));
  assert.throws(()=>f.service.assertSelectionChange({ownerId:'owner',deviceId:'phone'},'one'),{code:'E_AGENT_MODEL_BUSY'});
  f.emit({type:'ready'});f.emit({type:'complete',requestId:'m'});
  assert.doesNotThrow(()=>f.service.assertSelectionChange({ownerId:'owner',deviceId:'phone'},'one'));
});

test('first message uses an explicit CLI saved while default discovery was in flight',async t=>{
  let release,input;const discovery=new Promise(resolve=>release=resolve);
  const f=fixture(t,{provider:{capabilities:()=>discovery},runnerFactory:(value)=>{input=value;return {send:()=>{},close:()=>{}};}});t.after(()=>f.service.close());
  const pending=f.service.handle(f.request('conversation.send',{requestId:'m',text:'hello'}));
  f.session.selection={toolId:'codearts',model:'glm',profileId:'p',snapshotSha256:'a'.repeat(64)};
  release({defaultSelection:{toolId:'codebuddy',model:'default'}});await pending;
  assert.equal(input.selection.toolId,'codearts');
});
test('native startup failure resolves pending messages instead of leaving them running',async t=>{
  const f=fixture(t);await f.service.handle(f.request('conversation.send',{requestId:'a',text:'hello'}));
  f.emit({type:'failure',code:'E_AGENT_PROTOCOL_UNSUPPORTED'});
  const page=await f.service.handle(f.request('conversation.events',{afterSeq:0}));
  assert.equal(page.running,false);assert(page.events.some(e=>e.type==='failure'&&e.requestId==='a'&&e.code==='E_AGENT_PROTOCOL_UNSUPPORTED'));
});

test('long legacy Chinese replies migrate within the same event and wire bounds',async t=>{
  const f=fixture(t),summary='鸿蒙'.repeat(3000);
  f.service.store={list:()=>[{kind:'chat',sessionId:'one',requestId:'old',text:'original',result:{summary}}]};
  let cursor=0,answer='';
  do{
    const page=await f.service.handle(f.request('conversation.events',{afterSeq:cursor,limit:50}));
    const {encode}=require('../src/wire');assert.doesNotThrow(()=>encode('WORKSPACE_RESULT',{version:1,data:page}));
    answer+=page.events.filter(e=>e.type==='message').map(e=>e.text).join('');cursor=page.nextSeq;
    if(!page.hasMore)break;
  }while(true);
  assert.equal(answer,summary);
});

test('long tool logs retain the final error and redact secrets instead of showing duplicate JSON wrappers',async t=>{
  const f=fixture(t);await f.service.handle(f.request('conversation.send',{requestId:'build',text:'build'}));f.emit({type:'ready'});
  const text='Stdout: build started\n'+'step '.repeat(1000)+'\nAPI_KEY=private-test-value\nE_ARKTS_COMPILE: final diagnostic';
  f.emit({type:'tool',toolCallId:'compile',status:'completed',content:[{type:'content',content:{type:'text',text:JSON.stringify({type:'text',text})}}],rawOutput:[{type:'text',text}]});
  const page=await f.service.handle(f.request('conversation.events'));
  const tool=page.events.find(e=>e.type==='tool');assert.match(tool.text,/build started/);assert.match(tool.text,/E_ARKTS_COMPILE/);
  assert.doesNotMatch(tool.text,/private-test-value/);assert(tool.text.length<=2300);assert.doesNotMatch(tool.text,/\{"type":"text"/);
});

test('idle agents release memory while active turns stay alive and subsequent messages reuse the conversation',async t=>{
  const f=fixture(t,{idleMs:10});t.after(()=>f.service.close());
  await f.service.handle(f.request('conversation.send',{requestId:'first',text:'write'}));f.emit({type:'ready'});
  await new Promise(r=>setTimeout(r,25));assert(!f.commands.some(c=>c.type==='closed'));
  f.emit({type:'complete',requestId:'first'});await new Promise(r=>setTimeout(r,25));assert.equal(f.commands.at(-1).type,'closed');
  await f.service.handle(f.request('conversation.send',{requestId:'second',text:'continue'}));f.emit({type:'ready'});
  assert.equal(f.commands.at(-1).text,'continue');
  const page=await f.service.handle(f.request('conversation.events'));assert.equal(page.events.filter(e=>e.type==='user').length,2);
});

test('archiving records interrupted turns but preserves exact accepted retry acknowledgements',async t=>{
  const f=fixture(t);await f.service.handle(f.request('conversation.send',{requestId:'first',text:'original'}));f.emit({type:'ready'});
  f.session.archived=true;f.service.closeSession({ownerId:'owner',deviceId:'phone'},'one');
  assert.equal((await f.service.handle(f.request('conversation.send',{requestId:'first',text:'original'}))).accepted,true);
  await assert.rejects(f.service.handle(f.request('conversation.send',{requestId:'new',text:'other'})),{code:'E_SESSION_ARCHIVED'});
  const page=await f.service.handle(f.request('conversation.events'));assert.equal(page.running,false);assert(page.events.some(e=>e.type==='interrupted'&&e.requestId==='first'));
});

test('unavailable CLI rejects new admission without altering messages; accepted retries and recovery remain valid',async t=>{
 let ready=true;const availability={one:async()=>({state:ready?'ready':'not_installed',canSend:ready,label:'CLI',reason:'',action:'manage_tool'})};
 const f=fixture(t,{availability});t.after(()=>f.service.close());
 await f.service.handle(f.request('conversation.send',{requestId:'first',text:'keep'}));f.emit({type:'ready'});f.emit({type:'complete',requestId:'first'});
 const count=(await f.service.handle(f.request('conversation.events'))).events.length;ready=false;
 assert.equal((await f.service.handle(f.request('conversation.send',{requestId:'first',text:'keep'}))).accepted,true);
 await assert.rejects(f.service.handle(f.request('conversation.send',{requestId:'second',text:'draft'})),{code:'E_SESSION_CLI_UNAVAILABLE'});
 let page=await f.service.handle(f.request('conversation.events'));assert.equal(page.availability.canSend,false);assert.equal(page.events.length,count);
 ready=true;assert.equal((await f.service.handle(f.request('conversation.send',{requestId:'second',text:'draft'}))).accepted,true);assert.equal(f.commands.at(-1).text,'draft');
});


test('native history pages backwards without deleting events or accepting a foreign scope',async t=>{
 const f=fixture(t);t.after(()=>f.service.close());const scope={ownerId:'owner',deviceId:'phone'};const r=f.service.get(scope,'one');
 for(let i=0;i<300;i++)f.service.append(r,{type:'user',requestId:'r'+i,text:'message '+i});
 const latest=await f.service.handle(f.request('conversation.history',{limit:50}));
 assert.equal(latest.firstSeq,251);assert.equal(latest.nextSeq,300);assert.equal(latest.hasEarlier,true);
 const older=await f.service.handle(f.request('conversation.history',{beforeSeq:latest.firstSeq,limit:50}));
 assert.equal(older.firstSeq,201);assert.equal(older.nextSeq,250);assert.equal(r.events.length,300);
 await assert.rejects(f.service.handle({...f.request('conversation.history'),ownerId:'other'}),{code:'E_SESSION_NOT_FOUND'});
 await assert.rejects(f.service.handle(f.request('conversation.history',{beforeSeq:302})),{code:'E_CONVERSATION_CURSOR'});
 r.permissions.set('pending',{requestId:'r1',options:[]});
 const replay=await f.service.handle(f.request('conversation.history',{limit:50}));assert.equal(replay.firstSeq,1);assert.equal(replay.hasMore,true);
});
