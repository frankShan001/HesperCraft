'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {TaskStore}=require('../src/tasks');
const {SessionService}=require('../src/session-service');
const {parseAssistant,promptFor,executeAction,developApp}=require('../src/assistant-actions');
const {snapshot}=require('../src/client');
const {ForemanClient}=require('../src/client');
const crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {parseRequest}=require('../src/wire');
const {AppRegistry}=require('../src/app-registry');
const {createWorkspaceApi}=require('../src/workspace-api');
const {Pipeline}=require('../src/pipeline');
const {ApiProvider}=require('../src/providers');
const http=require('node:http');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'assistant-actions-'));
  const store=new TaskStore(dir),service=new SessionService({directory:dir,store});
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,store,service};
}
const scope={ownerId:'owner',deviceId:'device'};
const chat=(requestId,sessionId='default',appId)=>({...scope,requestId,text:'请制作一个计时器',kind:'chat',sessionId,...(appId?{appId}:{})});
const req=(op,args={},requestId='r')=>({...scope,requestId,op,args});

test('wire admits only scoped v2 chat and forbids hidden legacy actions',()=>{
  const value={version:2,...chat('a')};
  assert.deepEqual(parseRequest(JSON.stringify(value)),value);
  for (const bad of [{...value,version:1},{...value,kind:'create'},{...value,baseTaskId:'x'},
    {...value,sessionId:undefined},{...value,appId:'bad/id'}])
    assert.throws(()=>parseRequest(JSON.stringify(bad)),{code:'E_REQUEST_FORMAT'});
});

test('strict output never infers action from text, malformed JSON or low confidence',()=>{
  assert.equal(parseAssistant('请帮我创建应用').action,undefined);
  assert.deepEqual(parseAssistant('{"reply":"可以讨论","action":null}'),{reply:'可以讨论'});
  assert.equal(parseAssistant('```json\n{"reply":"好","action":{"type":"app.create","name":"a","requirements":"b","confidence":1}}\n```').action,undefined);
  assert.equal(parseAssistant('{"reply":"好","action":{"type":"shell","command":"anything"}}').action,undefined);
  assert.equal(parseAssistant('说明：{"reply":"好","action":{"type":"app.create","name":"a","requirements":"b","confidence":1}}').action,undefined);
  assert.equal(parseAssistant('{"reply":"好","action":{"type":"shell"}}').action,undefined);
  assert.equal(parseAssistant(JSON.stringify({reply:'好',action:{type:'app.create',name:'a',requirements:'b',confidence:.5}})).action,undefined);
  assert.equal(parseAssistant(JSON.stringify({reply:'好',action:{type:'app.create',name:'a',requirements:'b',confidence:1,extra:1}})).action,undefined);
  const valid={type:'app.create',name:'计时器',requirements:'可以暂停',confidence:.95};
  assert.deepEqual(parseAssistant(JSON.stringify({reply:'明白',action:valid})).action,valid);
  const prompt=promptFor(chat('c'),'',{appId:'a',name:'名称',versionName:'1.0',sourceAvailable:true,password:'DO_NOT_EXPOSE'});
  assert(!prompt.includes('DO_NOT_EXPOSE'));
});

test('API provider carries the structured action contract through a local HTTP fixture',async t=>{
  let requestBody='';
  const server=http.createServer((req,res)=>{req.setEncoding('utf8');req.on('data',chunk=>{requestBody+=chunk;});
    req.on('end',()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:
      JSON.stringify({reply:'好的',action:{type:'app.create',name:'计时器',requirements:'可暂停',confidence:0.9}})}}]}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const provider=new ApiProvider({llmBaseUrl:`http://127.0.0.1:${server.address().port}`,llmApiKey:'fixture',llmModel:'fixture'});
  const result=await new Promise((resolve,reject)=>provider.call(promptFor(chat('local'),'',null),
    (error,value)=>error?reject(error):resolve(value)));
  assert.equal(parseAssistant(result).action.type,'app.create');
  assert.match(JSON.parse(requestBody).messages[1].content,/只输出 JSON 对象/);
});

test('action task and chat receipt commit together, replay is idempotent and cannot cross app scope',async t=>{
  const {store}=fixture(t);const parent=store.create(chat('chat')).task;
  store.transition(parent.taskId,{state:'running',stage:'discussing'});
  let creations=0;
  const registry={async create(v){creations++;assert.equal(v.requestId,'assistant-app-'+parent.taskId);return {appId:'app-1',status:'draft'};},
    get(id){return {appId:id,status:'draft'};}};
  const action={type:'app.create',name:'计时器',requirements:'可以暂停',confidence:1};
  const one=await executeAction({action,task:parent,registry,store});
  assert.equal(one.task.sessionId,undefined);assert.equal(one.task.appId,'app-1');
  const stored=store.get(parent.taskId,'owner','device');
  assert.deepEqual(stored.result.operations,[one.operation]);
  assert.deepEqual(snapshot(stored,'secret',false,store).operations,[{...one.operation,state:'queued',stage:'queued',seq:one.task.seq}]);
  store.transition(one.task.taskId,{state:'failed',stage:'failed',error:{code:'E_TEST_FAILURE',message:'private'}});
  const projected=snapshot(stored,'secret',false,store).operations[0];
  assert.equal(projected.state,'failed');assert.equal(projected.errorCode,'E_TEST_FAILURE');assert(!JSON.stringify(projected).includes('private'));
  const again=await executeAction({action,task:parent,registry,store});
  assert.equal(again.task.taskId,one.task.taskId);assert.equal(creations,2);
  assert.equal(store.list('owner','device').length,2);
  await assert.rejects(()=>executeAction({action:{type:'app.improve',appId:'other',requirements:'变大',confidence:1},
    task:{...parent,appId:'app-1'},registry,store}),{code:'E_APP_TARGET'});
  assert.throws(()=>store.create({...chat('bad'),kind:'create'}),{code:'E_TASK_INPUT'});
  assert.throws(()=>store.create({...chat('chat'),text:'different'}),{code:'E_TASK_REQUEST_CONFLICT'});
});

test('failed atomic persistence leaves neither operation nor receipt',async t=>{
  const {store}=fixture(t),parent=store.create(chat('write-failure')).task;
  store.transition(parent.taskId,{state:'running',stage:'discussing'});
  const original=store.save;store.save=()=>{throw Object.assign(new Error(),{code:'E_TASK_WRITE'});};
  const registry={async create(){return {appId:'app-1',status:'draft'};},get(){return {appId:'app-1'};}};
  await assert.rejects(()=>executeAction({task:parent,registry,store,action:{type:'app.create',name:'计时器',requirements:'计时',confidence:1}}),{code:'E_TASK_WRITE'});
  store.save=original;
  assert.equal(store.list('owner','device').length,1);
  assert.equal(store.get(parent.taskId,'owner','device').result,undefined);
});

test('production default preserves unsigned draft and refuses legacy signing preparation',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'assistant-signing-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const registry=new AppRegistry({directory:path.join(root,'state'),workspaceRoot:path.join(root,'workspace'),devEcoHome:root});
  const app=await registry.create({...scope,name:'待签名',requestId:'draft'});
  assert.equal(registry.isSigningReady(),false);
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_APP_SIGNING_NOT_READY'});
  const saved=registry.get(app.appId,scope);
  assert.equal(saved.status,'draft');assert.equal(saved.errorCode,'E_APP_SIGNING_NOT_READY');
  assert.equal(saved.bundleName,app.bundleName);
});

test('pipeline preserves signing-not-ready error instead of reporting a generic identity failure',async()=>{
  const pipeline=new Pipeline({workspaceRoot:os.tmpdir(),identityResolver:async()=>{
    throw Object.assign(new Error('private'),{code:'E_APP_SIGNING_NOT_READY'});
  }});
  await assert.rejects(pipeline.run({kind:'create',appId:'app-1',taskId:'task-1',text:'计时'},
    {emit:async()=>{},provider:{}}),{code:'E_APP_SIGNING_NOT_READY'});
});

test('new signing and device preconditions retain actionable codes without private diagnostics',async()=>{
  for(const code of ['E_AGC_PROJECT_NOT_FOUND','E_AGC_UNCERTAIN','E_DEVICE_OFFLINE','E_SIGNING_MATERIAL']) {
    const pipeline=new Pipeline({workspaceRoot:os.tmpdir(),identityResolver:async()=>{
      throw Object.assign(new Error('private signing response'),{code});
    }});
    await assert.rejects(pipeline.run({kind:'create',appId:'app-1',taskId:'task-1',text:'计时'},
      {emit:async()=>{},provider:{}}),error=>error.code===code&&!error.message.includes('private'));
  }
});

test('pipeline never falls back to a configured default application',async()=>{
  let calls=0;
  const pipeline=new Pipeline({workspaceRoot:os.tmpdir(),defaultAppId:'legacy-default',identityResolver:async()=>{calls++;}});
  await assert.rejects(pipeline.run({kind:'create',taskId:'task',text:'需求'},
    {emit:async()=>{},provider:{}}),{code:'E_IDENTITY_UNAVAILABLE'});
  assert.equal(calls,0);
});

test('legacy session binding is removed without changing historic tasks or identities',t=>{
  const {dir,store,service}=fixture(t),session=service.handle(req('sessions.new',{title:'旧会话'})).session;
  const file=path.join(dir,'sessions.json'),data=JSON.parse(fs.readFileSync(file));
  data.sessions[0].appId='old-app';fs.writeFileSync(file,JSON.stringify(data));
  const restored=new SessionService({directory:dir,store,appRegistry:{get(appId){return {appId};}}});
  assert.equal(restored.resolveChat({...chat('new',session.sessionId,'different-app')}).appId,'different-app');
  assert(!Object.hasOwn(JSON.parse(fs.readFileSync(file)).sessions[0],'appId'));
});

test('legacy application task session identifiers are not exposed or included in chat history',t=>{
  const {store,service}=fixture(t),session=service.handle(req('sessions.new',{title:'旧会话'})).session;
  const task=store.create({...scope,requestId:'old-business',text:'旧应用任务',kind:'create',appId:'old-app'}).task;
  store.data.tasks.find(item=>item.taskId===task.taskId).sessionId=session.sessionId;store.save(store.data);
  const stored=store.get(task.taskId,'owner','device');
  assert.equal(snapshot(stored,'secret',false,store).sessionId,undefined);
  assert.equal(service.handle(req('tasks.get',{taskId:task.taskId})).task.sessionId,undefined);
  assert.equal(service.handle(req('tasks.list',{sessionId:session.sessionId})).items.length,0);
  assert.equal(service.handle(req('sessions.history',{sessionId:session.sessionId})).historyItems.length,0);
  assert.equal(store.get(task.taskId,'owner','device').sessionId,session.sessionId);
});

test('conversation context survives per-message target changes while identifying each reference',t=>{
  const {store,service}=fixture(t);
  const a=store.create({...chat('first','default','app-a'),text:'甲应用的要求'}).task;
  const b=store.create({...chat('second','default','app-b'),text:'乙应用的要求'}).task;
  for(const item of [a,b]) store.transition(item.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'已讨论'}});
  const context=service.context('owner','device','default','new','app-b');
  assert.match(context,/甲应用的要求/);assert.match(context,/乙应用的要求/);
  assert.match(context,/app-a/);assert.match(context,/app-b/);
});

test('deleted default remains tombstoned across restart and chat cannot reappear in sync or task APIs',async t=>{
  const {dir,store,service}=fixture(t);
  service.ensureDefault('owner','device');
  const deleted=store.create({...chat('deleted-chat'),text:'已删除的对话内容'}).task;
  const business=store.create({...scope,requestId:'separate',text:'独立应用任务',kind:'create',appId:'app-1'}).task;
  service.handle(req('sessions.delete',{sessionId:'default'},'delete'));
  const restored=new SessionService({directory:dir,store});
  assert.throws(()=>restored.resolveChat(chat('again')),{code:'E_SESSION_NOT_FOUND'});
  assert.throws(()=>restored.handle(req('tasks.get',{taskId:deleted.taskId})),{code:'E_TASK_NOT_FOUND'});
  assert.deepEqual(restored.handle(req('tasks.list')).items.map(item=>item.taskId),[business.taskId]);
  const fresh=restored.handle(req('sessions.new',{title:'新会话'},'fresh')).session;
  assert.notEqual(fresh.sessionId,'default');
  const cert=Buffer.from('test-certificate'),profile={version:2,host:'localhost',port:1234,serverName:'localhost',
    ca:'-----BEGIN CERTIFICATE-----\ntest',serverCertSha256:crypto.createHash('sha256').update(cert).digest('hex'),
    credentialId:'cred',token:'test-secret-never-log',...scope,role:'foreman'};
  const client=new ForemanClient({profile,store,sessionService:restored,provider:{name:'api'}});
  const lines=[];client.socket={destroyed:false,write(line){lines.push(line);return true;}};client.authenticated=true;
  client.sendTask(deleted);client.startSync({...scope,afterSeq:0});
  for(let i=0;i<10&&!lines.some(line=>line.startsWith('SYNC_DONE '));i++) await new Promise(resolve=>setImmediate(resolve));
  assert(!lines.some(line=>line.includes('已删除的对话内容')));
  assert(lines.some(line=>line.includes(business.taskId)));
  client.stopped=true;client.cancelSync();
});

test('session search, pin, pagination, deletion and message targets remain independent',t=>{
  const {dir,store,service}=fixture(t);
  const a=service.handle(req('sessions.new',{title:'甲'},'a')).session;
  const b=service.handle(req('sessions.new',{title:'乙'},'b')).session;
  const one=store.create({...chat('msg-a',a.sessionId,'app-a'),text:'查找这句话'}).task;
  store.transition(one.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'这是正式回复'}});
  assert.equal(service.resolveChat({...chat('next',a.sessionId,'app-b')}).appId,'app-b');
  assert.equal(service.handle(req('sessions.list',{query:'正式回复'})).items[0].sessionId,a.sessionId);
  service.handle(req('sessions.pin',{sessionId:a.sessionId,pinned:true}));
  assert.deepEqual(service.handle(req('sessions.list',{pinned:true})).items.map(s=>s.sessionId),[a.sessionId]);
  const first=service.handle(req('sessions.list',{limit:1}));
  const second=service.handle(req('sessions.list',{limit:1,beforeCursor:first.nextCursor}));
  assert.notEqual(first.items[0].sessionId,second.items[0].sessionId);
  service.handle(req('sessions.delete',{sessionId:a.sessionId}));
  assert.equal(service.handle(req('sessions.list',{query:'正式回复'})).items.length,0);
  assert.equal(store.get(one.taskId,'owner','device').text,'查找这句话');
  assert.equal(service.handle(req('sessions.list')).items[0].sessionId,b.sessionId);
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'sessions.json')));
  assert(saved.sessions.every(s=>!Object.hasOwn(s,'appId')));
});

test('provider response queues a scoped app task and syncs a truthful pending-signing receipt',async t=>{
  const {store,service}=fixture(t), cert=Buffer.from('test-certificate');
  const profile={version:2,host:'localhost',port:1234,serverName:'localhost',ca:'-----BEGIN CERTIFICATE-----\ntest',
    serverCertSha256:crypto.createHash('sha256').update(cert).digest('hex'),credentialId:'cred',token:'test-secret-never-log',...scope,role:'foreman'};
  class Socket extends EventEmitter {constructor(){super();this.authorized=true;this.destroyed=false;this.lines=[];}
    getPeerCertificate(){return {raw:cert};} write(value){this.lines.push(value.trim());}
    destroy(){this.destroyed=true;this.emit('close');} receive(type,data){this.emit('data',Buffer.from(type+' '+JSON.stringify(data)+'\n'));}}
  const socket=new Socket();let prompt;
  const provider={name:'api',call(text,done){prompt=text;done(null,JSON.stringify({reply:'已安装成功',
    action:{type:'app.create',name:'计时器',requirements:'支持暂停',confidence:.98}}));}};
  const registry={get(){return {appId:'app-created',name:'计时器',status:'draft'};},isSigningReady(){return false;},
    async create(){return {appId:'app-created',name:'计时器',status:'draft'};}};
  const client=new ForemanClient({profile,store,sessionService:service,provider,connect:()=>socket,
    workspaceApi:{getRegistry:()=>registry,assertTaskAdmission(){}}});
  t.after(async()=>client.stop());
  client.start();socket.emit('secureConnect');socket.receive('AUTH_OK',{version:2,role:'foreman',...scope});
  // Hold the business queue while allowing the real chat/provider path to run.
  client.pipeline={async run(){throw Object.assign(new Error(),{code:'E_APP_SIGNING_NOT_READY',configurationWait:true});}};
  socket.receive('CHAT',{version:2,...chat('integrated')});
  for(let i=0;i<20 && store.list('owner','device').length<2;i++) await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<20 && store.list('owner','device').some(item=>item.state==='running'||item.state==='queued');i++) await new Promise(resolve=>setImmediate(resolve));
  const records=store.list('owner','device'),conversation=records.find(item=>item.kind==='chat'),business=records.find(item=>item.kind==='create');
  assert(prompt.includes('只输出 JSON 对象'));
  assert.equal(conversation.state,'succeeded');assert.equal(business.appId,'app-created');assert.equal(business.sessionId,undefined);
  assert.deepEqual(conversation.result.operations,[{taskId:business.taskId,appId:'app-created',kind:'create'}]);
  assert.match(conversation.result.summary,/独立签名尚未就绪/);
  assert(!conversation.result.summary.includes('已安装成功'));
  assert.equal(business.state,'waiting_configuration');assert.equal(business.error.code,'E_APP_SIGNING_NOT_READY');
  assert.equal(service.handle(req('tasks.get',{taskId:business.taskId})).task.state,'waiting_configuration');
  assert.throws(()=>developApp({scope,appId:business.appId,text:'另一个需求',requestId:'other',registry,store}),{code:'E_APP_BUSY'});
  const original=business.taskId; let calls=0;
  client.pipeline={async run(task){calls++;assert.equal(task.taskId,original);throw Object.assign(new Error(),{code:'E_APP_SIGNING_NOT_READY',configurationWait:true});}};
  store.requestResume(original,'owner','device');client.pump();
  for(let i=0;i<20 && store.get(original,'owner','device').state!=='waiting_configuration';i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);assert.equal(store.get(original,'owner','device').state,'waiting_configuration');
  client.pipeline={async run(task){calls++;assert.equal(task.taskId,original);assert.equal(task.appId,'app-created');
    return {bundleName:'com.example.app',versionCode:1,versionName:'1.0.0'};}};
  store.requestResume(original,'owner','device');client.pump();
  for(let i=0;i<20 && store.get(original,'owner','device').state!=='succeeded';i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);assert.equal(store.get(original,'owner','device').state,'succeeded');
  assert.equal(store.list('owner','device').filter(item=>item.kind==='create').length,1);
  assert(socket.lines.some(line=>line.includes('"operations"')));
});

test('apps.develop creates independent scoped task with idempotency and per-app admission',async t=>{
  const {store,service}=fixture(t);
  const registry={get(appId,actor){if(appId!=='app-1'||actor.ownerId!=='owner'||actor.deviceId!=='device')
    throw Object.assign(new Error(),{code:'E_APP_NOT_FOUND'});return {appId,status:'draft'};}};
  const api=createWorkspaceApi({store,profile:scope,sessionService:service,
    env:{COURIER_UPDATE_MANIFEST:'local/absent-develop-test-manifest.json',COURIER_UPDATE_RECEIPT:'local/absent-develop-test-receipt.json'},
    configLoader:()=>({devEcoHome:'fixture',identities:{}}),registryFactory:()=>registry});
  const request=req('apps.develop',{appId:'app-1',text:'制作计时器'},'develop-1');
  const result=await api.handle(request),again=await api.handle(request);
  assert.deepEqual(result,again);const task=store.get(result.taskId,'owner','device');
  assert.equal(task.kind,'create');assert.equal(task.appId,'app-1');assert.equal(task.sessionId,undefined);
  await assert.rejects(api.handle({...request,args:{...request.args,text:'不同需求'}}),{code:'E_TASK_REQUEST_CONFLICT'});
  await assert.rejects(api.handle({...request,requestId:'different'}),{code:'E_APP_BUSY'});
  await assert.rejects(api.handle({...request,requestId:'bad',args:{appId:'other',text:'需求'}}),{code:'E_APP_NOT_FOUND'});
  store.transition(task.taskId,{state:'failed',stage:'failed',artifact:{installationPossible:true}});
  await assert.rejects(api.handle({...request,requestId:'uncertain'}),{code:'E_APP_INSTALL_UNCERTAIN'});
});

test('apps.develop chooses only a verified current baseline for modifications',async t=>{
  const {store,service}=fixture(t);
  const first=store.create({...scope,requestId:'first',text:'制作',kind:'create',appId:'app-1'}).task;
  store.transition(first.taskId,{state:'succeeded',stage:'succeeded',workspace:'private',artifact:{
    appId:'app-1',bundleName:'com.example.app',versionCode:1,versionName:'1.0.0',certSha256:'a'.repeat(64),
    sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'b'.repeat(64)}]},
    result:{bundleName:'com.example.app',versionCode:1,versionName:'1.0.0'}});
  const registry={get(){return {appId:'app-1',sourceAvailable:true,lastTaskId:first.taskId};}};
  const api=createWorkspaceApi({store,profile:scope,sessionService:service,
    env:{COURIER_UPDATE_MANIFEST:'local/absent-develop-test-manifest.json',COURIER_UPDATE_RECEIPT:'local/absent-develop-test-receipt.json'},
    configLoader:()=>({devEcoHome:'fixture',identities:{}}),registryFactory:()=>registry});
  const result=await api.handle(req('apps.develop',{appId:'app-1',text:'修改颜色'},'improve'));
  const task=store.get(result.taskId,'owner','device');
  assert.equal(task.kind,'improve');assert.equal(task.baseTaskId,first.taskId);assert.equal(task.sessionId,undefined);
});

test('legacy installed app without a verifiable baseline cannot be recreated',async t=>{
  const {store}=fixture(t);
  const {developApp}=require('../src/assistant-actions');
  const registry={get(){return {appId:'legacy',sourceAvailable:false};},scoped(){return {legacy:true};}};
  assert.throws(()=>developApp({scope,appId:'legacy',text:'修改',requestId:'r',registry,store}),{code:'E_IMPROVE_BASE'});
  assert.equal(store.list('owner','device').length,0);
});
