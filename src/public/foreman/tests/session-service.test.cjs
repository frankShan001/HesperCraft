'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {TaskStore}=require('../src/tasks');
const {SessionService}=require('../src/session-service');
const {snapshot}=require('../src/client');

function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'foreman-sessions-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const store=new TaskStore(directory);const service=new SessionService({directory,store});
  return {directory,store,service};
}
const request=(op,args={},requestId='req-1',scope={ownerId:'owner',deviceId:'device'})=>({op,args,requestId,...scope});

test('native context role persists across restart and cannot be supplied by a session configuration request',t=>{
 const {directory,store,service}=fixture(t),sid=service.handle(request('sessions.new')).session.sessionId;
 service.bindSelection('owner','device',sid,{toolId:'codebuddy',profileId:'p',model:'m',snapshotSha256:'a'.repeat(64)});
 service.noteNativeSession('owner','device',sid,'codebuddy','coordinator');
 const seq=service.scoped('owner','device',sid).seq;service.noteNativeSession('owner','device',sid,'codebuddy','coordinator');
 assert.equal(service.scoped('owner','device',sid).seq,seq);
 const reopened=new SessionService({directory,store});assert.equal(reopened.scoped('owner','device',sid).nativeContextRole,'coordinator');
 assert.throws(()=>reopened.handle(request('sessions.configure',{sessionId:sid,nativeContextRole:'legacy'})));
 assert.throws(()=>reopened.noteNativeSession('owner','device',sid,'codebuddy','worker'),{code:'E_SESSION_CONTEXT'});
});

test('empty sessions can select a CLI; first accepted message binds it across restart and node defaults',t=>{
  const {directory,store,service}=fixture(t),a={toolId:'codearts',profileId:'account-a',model:'glm',snapshotSha256:'a'.repeat(64)},b={...a,toolId:'codebuddy'};
  const sid=service.handle(request('sessions.new')).session.sessionId;
  service.handle(request('sessions.configure',{sessionId:sid,selection:b}));
  service.handle(request('sessions.configure',{sessionId:sid,selection:a}));
  service.bindSelection('owner','device',sid,a);service.noteMessage('owner','device',sid,'hello');
  const reopened=new SessionService({directory,store});
  assert.equal(reopened.handle(request('sessions.get',{sessionId:sid})).session.boundToolId,'codearts');
  assert.throws(()=>reopened.handle(request('sessions.configure',{sessionId:sid,selection:b})),{code:'E_SESSION_TOOL_BOUND'});
  assert.throws(()=>reopened.bindSelection('owner','device',sid,b),{code:'E_SESSION_TOOL_BOUND'});
  assert.equal(reopened.handle(request('sessions.configure',{sessionId:sid,selection:{...a,model:'glm-next'}})).session.selection.model,'glm-next');
  const fresh=reopened.handle(request('sessions.new',{selection:b,excludeSessionIds:[sid]},'new-cli')).session;
  assert.notEqual(fresh.sessionId,sid);assert.equal(fresh.selection.toolId,'codebuddy');assert.equal(fresh.hasMessages,false);
  assert.equal(reopened.handle(request('sessions.new',{selection:b,excludeSessionIds:[sid]},'new-cli')).session.sessionId,fresh.sessionId);
  assert.deepEqual(reopened.handle(request('sessions.list',{toolId:'codearts'})).items.map(s=>s.sessionId),[sid]);
});

test('legacy binding uses the last executed native CLI rather than a subsequently changed selection',t=>{
  const {directory,store,service}=fixture(t),sid=service.handle(request('sessions.new')).session.sessionId;
  service.handle(request('sessions.configure',{sessionId:sid,selection:{toolId:'codebuddy',profileId:'old',model:'m',snapshotSha256:'a'.repeat(64)}}));
  const key=require('node:crypto').createHash('sha256').update(JSON.stringify(['owner','device',sid])).digest('hex');
  fs.mkdirSync(path.join(directory,'conversations'));const file=path.join(directory,'conversations',key+'.jsonl');
  const raw=JSON.stringify({seq:1,type:'user',text:'hi'})+'\n'+JSON.stringify({seq:2,type:'activity',text:'已接入 codearts 原生会话，工作区持续保存。'})+'\n';fs.writeFileSync(file,raw);
  const reopened=new SessionService({directory,store}),s=reopened.publicSession(reopened.scoped('owner','device',sid));
  assert.equal(s.boundToolId,'codearts');assert.equal(fs.readFileSync(file,'utf8'),raw);
  assert.throws(()=>reopened.bindSelection('owner','device',sid,{toolId:'codebuddy'}),{code:'E_SESSION_TOOL_BOUND'});
});

test('permission mode persists per session and new-session default without changing other conversations or owners',t=>{
 const {directory,store,service}=fixture(t);
 const a=service.handle(request('sessions.new',{title:'First'},'a')).session;
 const b=service.handle(request('sessions.new',{title:'Second'},'b')).session;
 assert.equal(a.permissionMode,'ask');service.setPermissionMode('owner','device',a.sessionId,'auto');
 const restored=new SessionService({directory,store});assert.equal(restored.publicSession(restored.scoped('owner','device',a.sessionId)).permissionMode,'auto');
 assert.equal(restored.publicSession(restored.scoped('owner','device',b.sessionId)).permissionMode,'ask');
 assert.equal(restored.handle(request('sessions.new',{title:'Third'},'c')).session.permissionMode,'auto');
 assert.throws(()=>restored.setPermissionMode('other','device',a.sessionId,'full'),{code:'E_SESSION_NOT_FOUND'});
 assert.equal(restored.handle(request('sessions.new',{title:'Other'},'d',{ownerId:'other',deviceId:'device'})).session.permissionMode,'ask');
 assert.throws(()=>restored.setPermissionMode('owner','device',a.sessionId,'invalid'),{code:'E_AGENT_PERMISSION_MODE'});
});

test('corrupt permission data cannot silently select automatic authorization',t=>{
 const {directory,store,service}=fixture(t);service.handle(request('sessions.new',{title:'First'}));
 const file=path.join(directory,'sessions.json'),value=JSON.parse(fs.readFileSync(file,'utf8'));value.sessions[0].permissionMode='invalid';
 fs.writeFileSync(file,JSON.stringify(value));assert.throws(()=>new SessionService({directory,store}),{code:'E_SESSION_CORRUPT'});
});

test('session selection persists independently of per-message application reference',t=>{
  const {directory,store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new')).session.sessionId;
  const selection={profileId:'account-codex',toolId:'codex',model:'model-one',snapshotSha256:'a'.repeat(64)};
  const configured=service.handle(request('sessions.configure',{sessionId,selection})).session;
  assert.deepEqual(configured.selection,{profileId:'account-codex',toolId:'codex',model:'model-one'});
  const binding=service.resolveChat({ownerId:'owner',deviceId:'device',sessionId,appId:'app-one'});
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'chosen',text:'hi',kind:'chat',...binding}).task;
  service.handle(request('sessions.configure',{sessionId,selection:{...selection,model:'model-two'}}));
  assert.deepEqual(task.selection,selection);
  const restored=new SessionService({directory,store});
  assert.equal(restored.resolveChat({ownerId:'owner',deviceId:'device',sessionId}).selection.model,'model-two');
  assert.equal(restored.scoped('owner','device',sessionId).appId,undefined);
});

test('history uses stable creation cursors, stays chat-only and loads beyond the phone cache',t=>{
  const {store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new',{title:'长期会话'})).session.sessionId;
  const tasks=[];
  for(let i=0;i<37;i++) {
    const {task}=store.create({ownerId:'owner',deviceId:'device',requestId:'chat-'+i,text:'消息 '+i,kind:'chat',sessionId});
    store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'答复 '+i}});tasks.push(task);
  }
  store.create({ownerId:'owner',deviceId:'device',requestId:'business',text:'独立应用',kind:'create',appId:'app-a'});
  const first=service.handle(request('sessions.history',{sessionId,limit:10}));
  assert.equal(first.sessionId,sessionId);assert.equal(first.historyItems[0].taskId,tasks.at(-1).taskId);
  const old=tasks[0];
  // A later event on an old round must not move it behind a consumed cursor.
  store.transition(old.taskId,{state:'failed',stage:'failed',error:{code:'E_TEST'}});
  const seen=[...first.historyItems];let cursor=first.nextCursor,more=first.hasMore;
  while(more) {
    const page=service.handle(request('sessions.history',{sessionId,limit:10,beforeCursor:cursor}));
    assert(page.nextCursor<cursor);seen.push(...page.historyItems);cursor=page.nextCursor;more=page.hasMore;
  }
  assert.equal(seen.length,37);assert.equal(new Set(seen.map(x=>x.taskId)).size,37);
  assert(seen.every((item,index)=>index===0||item.seq<seen[index-1].seq));
  assert.equal(seen.at(-1).taskId,old.taskId);assert(seen.at(-1).serverSeq>first.historyItems[0].serverSeq);
  assert.throws(()=>service.handle(request('sessions.history',{sessionId,afterSeq:0})),{code:'E_WORKSPACE_PAGE'});
  assert.throws(()=>service.handle(request('sessions.history',{sessionId,beforeCursor:0})),{code:'E_WORKSPACE_PAGE'});
  assert.throws(()=>service.handle(request('sessions.history',{sessionId},'foreign',{ownerId:'other',deviceId:'device'})),{code:'E_SESSION_NOT_FOUND'});
  service.handle(request('sessions.delete',{sessionId}));
  assert.throws(()=>service.handle(request('sessions.history',{sessionId})),{code:'E_SESSION_NOT_FOUND'});
  assert.equal(store.list('owner','device').length,38);store.close();
});

test('legacy success projects verified artifact app id without rewriting history',t=>{
  const {directory,store,service}=fixture(t);
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'legacy',text:'历史创建',kind:'create',appId:'legacy-app'}).task;
  delete store.data.tasks[0].appId;store.save(store.data);
  const identity={appId:'legacy-app',bundleName:'com.example.legacy',versionCode:1000001,
    versionName:'1.0.1',certSha256:'a'.repeat(64)};
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',workspace:'private-workspace',
    artifact:{...identity,sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'b'.repeat(64)}]},
    result:{summary:'已安装',bundleName:identity.bundleName,versionCode:identity.versionCode,
      versionName:identity.versionName}});
  const raw=store.get(task.taskId,'owner','device');
  assert.equal(raw.appId,undefined);assert.equal(store.canImprove(raw),true);
  assert.equal(service.handle(request('tasks.get',{taskId:task.taskId})).task.appId,identity.appId);
  assert.equal(service.handle(request('tasks.list',{appId:identity.appId})).items.length,1);
  assert.equal(store.listForSync('owner','device')[0].appId,identity.appId);
  assert.equal(snapshot(raw,'secret',false,store).appId,identity.appId);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'tasks.json'),'utf8')).tasks[0].appId,undefined);
  const conflicting={...raw,result:{...raw.result,appId:'other-app'}};
  assert.equal(snapshot(conflicting,'secret').appId,undefined);
  const incomplete={...raw,artifact:{...raw.artifact,sourceFiles:[]}};
  assert.equal(snapshot(incomplete,'secret').appId,undefined);
  store.close();
});

test('verified installation cleanup warning survives task detail and list refresh without paths',t=>{
  const {store,service}=fixture(t);
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'cleanup-warning',text:'安装项目',appId:'approved'}).task;
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'已安装，临时文件待清理。',cleanupPending:true,cleanupCode:'E_EXTERNAL_CLEANUP',privatePath:'C:/private/output.hap'}});
  for(const view of [service.handle(request('tasks.get',{taskId:task.taskId})).task,service.handle(request('tasks.list')).items[0]]){
    assert.equal(view.state,'succeeded');assert.equal(view.cleanupPending,true);assert.equal(view.cleanupCode,'E_EXTERNAL_CLEANUP');assert(!JSON.stringify(view).includes('C:/private'));
  }
  store.transition(task.taskId,{result:{cleanupPending:true,cleanupCode:'E_OTHER'}});
  assert.equal(service.handle(request('tasks.get',{taskId:task.taskId})).task.cleanupPending,undefined);
  store.close();
});
test('external task views bind pinned source to verified result and respect actor scope',t=>{
  const {store,service}=fixture(t);
  const sourceRef={id:'project',repository:'https://github.com/example/project.git',commit:'a'.repeat(40),subPath:''};
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'external',text:'安装项目',kind:'external_install',appId:'app-0123456789abcdef',sourceRef}).task;
  const identity={appId:task.appId,bundleName:'com.example.project',versionCode:1000001,versionName:'1.0.1'};
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',artifact:identity,result:{...identity,cleanupPending:true,cleanupCode:'E_EXTERNAL_CLEANUP',privatePath:'C:/private/hap'}});
  for(const view of [service.handle(request('tasks.get',{taskId:task.taskId})).task,
    service.handle(request('tasks.list')).items[0]]) {
    assert.equal(view.origin,'external');assert.deepEqual(view.sourceRef,sourceRef);
    assert.equal(view.canImprove,false);assert.equal(view.cleanupPending,true);
    assert(!JSON.stringify(view).includes('C:/private'));
  }
  assert.throws(()=>service.handle(request('tasks.get',{taskId:task.taskId},'other',{ownerId:'owner',deviceId:'other'})),{code:'E_TASK_NOT_FOUND'});
  const raw=store.data.tasks.find(item=>item.taskId===task.taskId);
  raw.result.versionCode++;
  assert.equal(service.handle(request('tasks.get',{taskId:task.taskId})).task.sourceRef,undefined);
  store.close();
});

test('sessions persist, isolate device scope and preserve new request idempotency',t=>{
  const {directory,store,service}=fixture(t);
  const created=service.handle(request('sessions.new',{title:'工具讨论'})).session;
  assert.equal(service.handle(request('sessions.new',{title:'不同标题'})).session.sessionId,created.sessionId);
  assert.equal(service.handle(request('sessions.list')).items.length,1);
  assert.equal(service.handle(request('sessions.list',{},'other',{ownerId:'owner',deviceId:'other'})).items.length,0);
  assert.throws(()=>service.handle(request('sessions.get',{sessionId:created.sessionId},'other',{ownerId:'owner',deviceId:'other'})),{code:'E_SESSION_NOT_FOUND'});
  assert.equal(service.handle(request('sessions.rename',{sessionId:created.sessionId,title:'新名称'},'rename')).session.title,'新名称');
  assert.equal(service.handle(request('sessions.archive',{sessionId:created.sessionId,archived:true},'archive')).session.archived,true);
  assert.equal(service.handle(request('sessions.list',{archived:false})).items.length,0);
  store.close();const reopenedStore=new TaskStore(directory);const reopened=new SessionService({directory,store:reopenedStore});
  assert.equal(reopened.handle(request('sessions.get',{sessionId:created.sessionId})).session.title,'新名称');
  assert.equal(reopened.handle(request('sessions.list',{archived:true})).items.length,1);
  reopenedStore.close();
});

test('task details and timeline page safe evidence without private paths or tool output',t=>{
  const {store,service}=fixture(t);const sessionId=service.handle(request('sessions.new',{title:'会话'})).session.sessionId;
  const one=store.create({ownerId:'owner',deviceId:'device',requestId:'one',text:'页面加按钮',kind:'create',appId:'tool'}).task;
  store.transition(one.taskId,{state:'running',stage:'building',workspace:'C:/private/workspace'},
    {fileCount:2,attempt:1,secret:'SHOULD_NOT_LEAK',workspace:'C:/private/workspace'});
  store.transition(one.taskId,{state:'failed',stage:'failed',error:{code:'E_BUILD_FAILED',message:'raw stderr private'}},
    {errorCode:'E_BUILD_FAILED',sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)},
      {path:'../../private.txt'}],fileChanges:{added:['entry/src/main/ets/pages/Index.ets','../../private.txt'],modified:[],removed:[]},stderr:'PRIVATE_STDERR'});
  const two=store.create({ownerId:'owner',deviceId:'device',requestId:'two',text:'第二个任务',kind:'chat',sessionId}).task;
  const page1=service.handle(request('tasks.list',{limit:1}));
  assert.equal(page1.items.length,1);assert.equal(page1.hasMore,true);
  const page2=service.handle(request('tasks.list',{limit:1,afterSeq:page1.nextCursor}));
  assert.equal(page2.items.length,1);assert.equal(page2.items[0].taskId,two.taskId);
  const detail=service.handle(request('tasks.get',{taskId:one.taskId}));
  assert.equal(detail.task.appId,'tool');assert.equal(detail.task.sessionId,undefined);
  const timeline1=service.handle(request('tasks.timeline',{taskId:one.taskId,limit:2}));
  const timeline2=service.handle(request('tasks.timeline',{taskId:one.taskId,limit:2,afterSeq:timeline1.nextCursor}));
  assert.equal(timeline1.items.length,2);assert.equal(timeline2.items.length,1);
  assert.deepEqual(timeline2.items[0].detail.files,['entry/src/main/ets/pages/Index.ets']);
  assert.deepEqual(timeline2.items[0].detail.changes.added,['entry/src/main/ets/pages/Index.ets']);
  const output=JSON.stringify({detail,timeline1,timeline2});
  assert(!output.includes('PRIVATE_STDERR'));assert(!output.includes('C:/private'));
  assert(!output.includes('raw stderr'));assert(!output.includes('../../private'));
  assert(Buffer.byteLength(output)<24000);
  assert.throws(()=>service.handle(request('tasks.get',{taskId:one.taskId},'other',{ownerId:'owner',deviceId:'other'})),{code:'E_TASK_NOT_FOUND'});
  store.close();
});

test('queued cancellation is durable while running cancellation is explicitly rejected',t=>{
  const {store,service}=fixture(t);
  const queued=store.create({ownerId:'owner',deviceId:'device',requestId:'queued',text:'任务',appId:'approved'}).task;
  assert.equal(service.handle(request('tasks.cancel',{taskId:queued.taskId})).task.state,'cancelled');
  const running=store.create({ownerId:'owner',deviceId:'device',requestId:'running',text:'任务',appId:'approved'}).task;
  store.transition(running.taskId,{state:'running',stage:'building'});
  assert.throws(()=>service.handle(request('tasks.cancel',{taskId:running.taskId})),{code:'E_CANCEL_RUNNING'});
  assert.equal(store.get(running.taskId,'owner','device').state,'running');
  store.close();
});

test('bounded context includes only same-session successful discussions',t=>{
  const {store,service}=fixture(t);const a=service.handle(request('sessions.new',{title:'A'})).session.sessionId;
  const b=service.handle(request('sessions.new',{title:'B'},'b')).session.sessionId;
  for (const [requestId,sessionId] of [['a1',a],['b1',b],['a2',a]]) {
    const task=store.create({ownerId:'owner',deviceId:'device',requestId,text:'问题 '+requestId,kind:'chat',sessionId}).task;
    store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'回答 '+requestId}});
  }
  const context=service.context('owner','device',a,'new-task');
  assert(context.includes('问题 a1'));assert(context.includes('回答 a2'));assert(!context.includes('问题 b1'));
  assert(context.length<=9000);store.close();
});

test('sessions allow per-message app targets and archived chats are rejected',t=>{
  const {store,service}=fixture(t);
  assert.equal(service.resolveChat({ownerId:'owner',deviceId:'device',sessionId:'default'}).sessionId,'default');
  const session=service.handle(request('sessions.new',{title:'应用讨论'})).session;
  assert.equal(service.resolveChat({ownerId:'owner',deviceId:'device',sessionId:session.sessionId,appId:'app-one'}).appId,'app-one');
  assert.equal(service.resolveChat({ownerId:'owner',deviceId:'device',sessionId:session.sessionId,appId:'app-two'}).appId,'app-two');
  service.handle(request('sessions.archive',{sessionId:session.sessionId,archived:true},'archive'));
  assert.equal(service.handle(request('sessions.list')).items.some(s=>s.sessionId===session.sessionId),false);
  assert.throws(()=>service.resolveChat({ownerId:'owner',deviceId:'device',sessionId:session.sessionId}),{code:'E_SESSION_ARCHIVED'});
  store.close();
});

test('reply pages preserve Unicode and scope, history exposes refs, and search filters tasks',t=>{
  const {store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new',{title:'讨论'})).session.sessionId;
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'long',text:'询问报表',kind:'chat',sessionId}).task;
  const response='你好🙂'.repeat(8000);
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:response}});
  const detail=service.handle(request('tasks.get',{taskId:task.taskId})).task;
  assert.equal(detail.summaryTruncated,true);assert.equal(detail.replyAvailable,true);
  let offset=0,joined='';
  do { const part=service.handle(request('tasks.reply',{taskId:task.taskId,offset,limit:8192}));
    joined+=part.content;offset=part.nextOffset;if(!part.hasMore)break;
  } while(true);
  assert.equal(joined,response);assert.equal(offset,Buffer.byteLength(response));
  assert.throws(()=>service.handle(request('tasks.reply',{taskId:task.taskId,offset:1})),{code:'E_WORKSPACE_PAGE'});
  assert.throws(()=>service.handle(request('tasks.reply',{taskId:task.taskId},'other',{ownerId:'owner',deviceId:'other'})),{code:'E_TASK_NOT_FOUND'});
  const history=service.handle(request('sessions.history',{sessionId}));
  assert.equal(history.historyItems[0].taskId,task.taskId);assert.equal(history.historyItems[0].assistant.replyAvailable,true);
  assert.equal(service.handle(request('tasks.list',{query:'报表'})).items.length,1);
  assert.equal(service.handle(request('tasks.list',{query:'没有'})).items.length,0);
  store.close();
});

test('failed session rename preserves in-memory state and sequence',t=>{
  const {store,service}=fixture(t);
  const session=service.handle(request('sessions.new',{title:'初始'})).session;
  const before=structuredClone(service.data);
  const original=service.save;
  service.save=()=>{throw Object.assign(new Error('test'),{code:'E_SESSION_WRITE'});};
  assert.throws(()=>service.handle(request('sessions.rename',{sessionId:session.sessionId,title:'失败'},'rename')),{code:'E_SESSION_WRITE'});
  assert.deepEqual(service.data,before);
  service.save=original;store.close();
});
test('history pages stay below the wire budget with long Chinese messages',t=>{
  const {store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new',{title:'大历史'})).session.sessionId;
  for(let i=0;i<20;i++) {
    const task=store.create({ownerId:'owner',deviceId:'device',requestId:'history-'+i,text:'汉'.repeat(1000),kind:'chat',sessionId}).task;
    store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'答'.repeat(1000)}});
  }
  const first=service.handle(request('sessions.history',{sessionId,limit:20}));
  assert.equal(first.hasMore,true);
  assert(Buffer.byteLength(JSON.stringify(first))<20000);
  const second=service.handle(request('sessions.history',{sessionId,beforeCursor:first.nextCursor,limit:20}));
  assert(second.historyItems.length>0);assert(second.historyItems[0].seq<first.nextCursor);
  store.close();
});
test('workspace resume reuses scoped delivery gates and public eligibility flags',t=>{
  const {store,service}=fixture(t);
  const artifact={checkpointVersion:1,path:'private-hap',sha256:'a'.repeat(64),bytes:12,
    appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',
    certSha256:'b'.repeat(64),installationPossible:false};
  const old=store.create({ownerId:'owner',deviceId:'device',requestId:'old-checkpoint',text:'创建',kind:'create',appId:'approved'}).task;
  store.transition(old.taskId,{state:'failed',stage:'failed',workspace:'private-workspace',artifact});
  assert.equal(service.handle(request('tasks.get',{taskId:old.taskId})).task.deliveryResumable,true);
  assert.equal(service.handle(request('tasks.list')).items[0].deliveryResumable,true);
  assert.throws(()=>service.handle(request('tasks.resume',{taskId:old.taskId},'other',{ownerId:'owner',deviceId:'other'})),{code:'E_TASK_NOT_FOUND'});
  const queued=service.handle(request('tasks.resume',{taskId:old.taskId})).task;
  assert.equal(queued.stage,'resume_queued');assert.equal(queued.deliveryResumable,false);
  assert.equal(service.handle(request('tasks.resume',{taskId:old.taskId})).task.taskId,old.taskId);
  const uncertain=store.create({ownerId:'owner',deviceId:'device',requestId:'uncertain',text:'创建',kind:'create',appId:'approved'}).task;
  store.transition(uncertain.taskId,{state:'failed',stage:'failed',workspace:'private-workspace',artifact:{...artifact,installationPossible:true}});
  assert.equal(service.handle(request('tasks.get',{taskId:uncertain.taskId})).task.deliveryResumable,false);
  assert.throws(()=>service.handle(request('tasks.resume',{taskId:uncertain.taskId})),{code:'E_RESUME_UNCERTAIN'});
  const older=store.create({ownerId:'owner',deviceId:'device',requestId:'older',text:'创建',kind:'create',appId:'approved'}).task;
  store.transition(older.taskId,{state:'failed',stage:'failed',workspace:'private-workspace',artifact});
  const newer=store.create({ownerId:'owner',deviceId:'device',requestId:'newer',text:'创建',kind:'create',appId:'approved'}).task;
  store.transition(newer.taskId,{state:'succeeded',stage:'succeeded',result:{bundleName:artifact.bundleName,versionCode:2,versionName:'1.0.2'}});
  assert.equal(service.handle(request('tasks.get',{taskId:older.taskId})).task.deliveryResumable,false);
  assert.throws(()=>service.handle(request('tasks.resume',{taskId:older.taskId})),{code:'E_RESUME_SUPERSEDED'});
  store.close();
});
test('long conversation context retains the newest same-app turn and Unicode previews stay intact',t=>{
  const {store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new',{title:'长会话'})).session.sessionId;
  for(let i=0;i<6;i++){
    const task=store.create({ownerId:'owner',deviceId:'device',requestId:'long-'+i,
      text:'问题'+i+'🙂'.repeat(800),kind:'chat',sessionId,appId:'tool'}).task;
    store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'答复'+i+'🙂'.repeat(1200)}});
  }
  const context=service.context('owner','device',sessionId,'current','tool');
  assert(context.includes('答复5'));assert(context.length<=9000);
  assert(!/^[\uDC00-\uDFFF]/.test(context));
  const history=service.handle(request('sessions.history',{sessionId,limit:1}));
  assert(!history.historyItems[0].assistant.preview.endsWith('\ud83d'));
  store.close();
});
test('unbound chat session validates requested app against registry scope',t=>{
  const {store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new',{title:'未绑定'})).session.sessionId;
  service.appRegistry={get(appId,scope){if(appId!=='own'||scope.deviceId!=='device')
    throw Object.assign(new Error(),{code:'E_APP_NOT_FOUND'});}};
  assert.equal(service.resolveChat({ownerId:'owner',deviceId:'device',sessionId,appId:'own'}).appId,'own');
  assert.throws(()=>service.resolveChat({ownerId:'owner',deviceId:'device',sessionId,appId:'foreign'}),{code:'E_APP_NOT_FOUND'});
  store.close();
});
test('original user request pages by UTF-8 bytes across emoji and rejects other device',t=>{
  const {store,service}=fixture(t);
  const content=('中文🙂\n').repeat(750);
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'original',text:content,kind:'chat',sessionId:'default'}).task;
  assert.equal(service.handle(request('tasks.get',{taskId:task.taskId})).task.requestAvailable,true);
  assert.equal(service.handle(request('tasks.list')).items[0].requestAvailable,true);
  let offset=0,joined='';
  do {const part=service.handle(request('tasks.request',{taskId:task.taskId,offset,limit:4096}));
    joined+=part.content;offset=part.nextOffset;
    assert(Buffer.byteLength(JSON.stringify(part),'utf8')<=16000);
    if(!part.hasMore)break;
  }while(true);
  assert.equal(joined,content);assert.equal(offset,Buffer.byteLength(content));
  assert.throws(()=>service.handle(request('tasks.request',{taskId:task.taskId,offset:1})),{code:'E_WORKSPACE_PAGE'});
  assert.throws(()=>service.handle(request('tasks.request',{taskId:task.taskId},'foreign',{ownerId:'owner',deviceId:'other'})),{code:'E_TASK_NOT_FOUND'});
  store.close();
});
test('reply pagination reduces page size when JSON escaping expands control characters',t=>{
  const {store,service}=fixture(t);
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'escaped',text:'问题',kind:'chat',sessionId:'default'}).task;
  const content='\u0000'.repeat(12000);
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:content}});
  let offset=0,joined='';
  do {const part=service.handle(request('tasks.reply',{taskId:task.taskId,offset,limit:8192}));
    joined+=part.content;offset=part.nextOffset;
    assert(Buffer.byteLength(JSON.stringify(part),'utf8')<=16000);
    if(!part.hasMore)break;
  }while(true);
  assert.equal(joined,content);store.close();
});

test('descending task pages use creation sequence and scoped assistant receipts',t=>{
  const {store,service}=fixture(t);
  const sessionId=service.handle(request('sessions.new')).session.sessionId;
  const first=store.create({ownerId:'owner',deviceId:'device',requestId:'first',text:'token=secret C:/private/file',kind:'create',appId:'first-app'}).task;
  const parent=store.create({ownerId:'owner',deviceId:'device',requestId:'parent',text:'chat',kind:'chat',sessionId}).task;
  store.transition(parent.taskId,{state:'running',stage:'running'});
  const child=store.create({ownerId:'owner',deviceId:'device',requestId:'child',text:'build',kind:'create',appId:'child-app'},parent.taskId).task;
  const foreign=store.create({ownerId:'owner',deviceId:'other',requestId:'foreign',text:'foreign',kind:'chat',sessionId:'other'}).task;
  store.transition(foreign.taskId,{result:{operations:[{taskId:first.taskId}]}});
  const page1=service.handle(request('tasks.list',{order:'desc',limit:1}));
  assert.equal(page1.items[0].taskId,child.taskId);assert.equal(page1.items[0].trigger,'assistant');assert.equal(page1.items[0].parentTaskId,parent.taskId);
  assert.equal(page1.nextCursor,child.events[0].seq);assert.equal(page1.hasMore,true);
  store.transition(first.taskId,{state:'running',stage:'running'});
  const page2=service.handle(request('tasks.list',{order:'desc',beforeSeq:page1.nextCursor,limit:20}));
  assert.deepEqual(page2.items.map(x=>x.taskId),[parent.taskId,first.taskId]);
  assert.equal(page2.items[1].trigger,'manual');assert.equal(page2.items[1].parentTaskId,undefined);
  assert.equal(page2.nextCursor,first.events[0].seq);assert.equal(page2.hasMore,false);
  assert.throws(()=>service.handle(request('tasks.list',{beforeSeq:1})),{code:'E_WORKSPACE_PAGE'});
  assert.throws(()=>service.handle(request('tasks.list',{order:'desc',afterSeq:0})),{code:'E_WORKSPACE_PAGE'});
  assert.throws(()=>service.handle(request('tasks.get',{taskId:child.taskId},'other',{ownerId:'owner',deviceId:'other'})),{code:'E_TASK_NOT_FOUND'});
  const content=service.handle(request('tasks.request',{taskId:first.taskId})).content;
  assert(!content.includes('secret'));assert(!content.includes('C:/private'));
  service.handle(request('sessions.delete',{sessionId}));
  const result=service.handle(request('tasks.get',{taskId:child.taskId})).task;
  assert.equal(result.trigger,'assistant');assert.equal(result.parentTaskId,undefined);assert.equal(result.sessionId,undefined);
  assert(!service.handle(request('tasks.list',{order:'desc'})).items.some(x=>x.taskId===parent.taskId));
  store.close();
});



test('timeline descending pages newest events without changing ascending defaults',t=>{
  const {store,service}=fixture(t);
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'timeline-desc',text:'task',kind:'create',appId:'app'}).task;
  for(let i=0;i<24;i++) store.transition(task.taskId,{state:'running',stage:'running'});
  assert.equal(service.handle(request('tasks.get',{taskId:task.taskId})).task.createdSeq,task.events[0].seq);
  const first=service.handle(request('tasks.timeline',{taskId:task.taskId,order:'desc',limit:20}));
  const second=service.handle(request('tasks.timeline',{taskId:task.taskId,order:'desc',beforeSeq:first.nextCursor,limit:20}));
  const all=[...first.items,...second.items];
  assert.equal(all.length,25);assert.equal(new Set(all.map(x=>x.seq)).size,25);
  assert(all.every((x,i)=>i===0||x.seq<all[i-1].seq));assert.equal(first.hasMore,true);assert.equal(second.hasMore,false);
  assert.equal(service.handle(request('tasks.timeline',{taskId:task.taskId,limit:1})).items[0].seq,task.events[0].seq);
  assert.throws(()=>service.handle(request('tasks.timeline',{taskId:task.taskId,beforeSeq:1})),{code:'E_WORKSPACE_PAGE'});
  store.close();
});
