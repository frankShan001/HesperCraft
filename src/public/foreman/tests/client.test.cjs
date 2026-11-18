'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ForemanClient } = require('../src/client');
const { TaskStore } = require('../src/tasks');
const cert = Buffer.from('local test certificate');
const profile = {version:2,host:'localhost',port:1234,serverName:'localhost',ca:'-----BEGIN CERTIFICATE-----\ntest',serverCertSha256:crypto.createHash('sha256').update(cert).digest('hex'),credentialId:'cred',token:'test-secret-never-log',ownerId:'owner',deviceId:'device',role:'foreman'};
class FakeSocket extends EventEmitter { constructor() { super(); this.authorized=true; this.destroyed=false; this.lines=[]; } getPeerCertificate() { return {raw:cert}; } write(value) { this.lines.push(value.trim()); } destroy() { this.destroyed=true; this.emit('close'); } receive(type,data) { this.emit('data',Buffer.from(type+' '+JSON.stringify(data)+'\n')); } }
function appTask(value) { const {version,sessionId,...task}=value;return {...task,appId:value.appId||'approved'}; }
function setup(t, extra={}) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'foreman-client-')); const store=new TaskStore(dir); const socket=new FakeSocket(); const codes=[]; let options; const client=new ForemanClient({profile,store,provider:{name:'cli',call:(text,cb)=>cb(null,'回复')},connect:o=>{ options=o; return socket; },onFatal:c=>codes.push(c),log:c=>codes.push(c),...extra});
  socket.enqueueBusiness=value=>{const {task,created}=store.create(appTask(value));client.sendTask(task);if(created)client.pump();};
  t.after(()=>{client.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});}); client.start(); return {client,store,socket,codes,options}; }
function auth(socket) { socket.emit('secureConnect'); socket.receive('AUTH_OK',{version:2,role:'foreman',ownerId:'owner',deviceId:'device'}); }
const req = {version:2,requestId:'req-1',text:'test',kind:'chat',sessionId:'default',ownerId:'owner',deviceId:'device'};
const flush = () => new Promise(resolve=>setImmediate(resolve));
test('workspace installation retains matching app identity and refuses cancellation once running',async t=>{
 let release,entered;const running=new Promise(resolve=>entered=resolve),waiting=new Promise(resolve=>release=resolve);
 const pipeline={run:async(task)=>{entered();await waiting;return {appId:task.appId,bundleName:'com.example.copied',versionCode:1,versionName:'1.0.1'};}};
 const {client,store,socket}=setup(t,{provider:null,workspaceApi:{getInstallPipeline:()=>pipeline}});
 const base=store.create({ownerId:'owner',deviceId:'device',requestId:'original',kind:'create',appId:'approved',text:'original'}).task;
 store.transition(base.taskId,{state:'succeeded',stage:'succeeded',artifact:{appId:'approved'}});
 const {task}=store.create({ownerId:'owner',deviceId:'device',requestId:'install-copy',kind:'workspace_install',appId:'approved',baseTaskId:base.taskId,text:'install'});auth(socket);
 client.pump();await running;assert.equal(client.cancelRunning(task),false);release();await flush();await flush();
 const done=store.get(task.taskId,'owner','device');assert.equal(done.state,'succeeded');assert.equal(done.result.appId,'approved');assert.equal(done.result.summary,'应用安装与实际版本核验完成。');
});
test('pre-upgrade queued installation keeps the original target under multi-device authorization',async t=>{
 const {client,store,socket}=setup(t);store.create({ownerId:'owner',deviceId:'device',requestId:'legacy-job',kind:'create',appId:'approved',text:'queued before upgrade'});
 let target;client.executeTask=async()=>{target=require('../src/device-context').current();};socket.emit('secureConnect');socket.receive('AUTH_OK',{version:2,role:'foreman',ownerId:'owner',deviceId:'device',deviceAccess:true});await flush();assert.equal(target,'device');
});

test('account tasks share history while identical request IDs on separate devices stay independent',async t=>{
  const {socket,store}=setup(t);auth(socket);
  socket.receive('CHAT',{...req,requestId:'same-id',text:'来自 A'});await flush();await flush();
  socket.receive('CHAT',{...req,clientDeviceId:'second-phone',requestId:'same-id',text:'来自 B'});await flush();await flush();
  const tasks=store.list('owner','device');assert.equal(tasks.length,2);assert(tasks.every(x=>x.state==='succeeded'));
  const b=tasks.find(x=>x.originDeviceId==='second-phone');assert.equal(b.clientRequestId,'same-id');assert.notEqual(b.requestId,'same-id');
  assert(tasks.every(x=>x.deviceId==='device'&&x.sessionId===req.sessionId));
  socket.receive('CHAT',{...req,clientDeviceId:'second-phone',requestId:'same-id',text:'来自 B'});await flush();assert.equal(store.list('owner','device').length,2);
});

test('concurrent device synchronization uses independent cursors and ACK windows',async t=>{
  const {socket,store}=setup(t);store.listForSync=(_o,_d,after)=>fakeHistory(33).filter(x=>x.seq>after);auth(socket);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device',clientDeviceId:'phone-a'});await flush();
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device',clientDeviceId:'phone-b'});await flush();
  const count=id=>taskFrames(socket).filter(x=>x.clientDeviceId===id).length;
  assert.equal(count('phone-a'),16);assert.equal(count('phone-b'),16);
  ack(socket,16,{ownerId:'owner',deviceId:'device',clientDeviceId:'phone-a'});await flush();
  assert.equal(count('phone-a'),32);assert.equal(count('phone-b'),16);
  ack(socket,32,{ownerId:'owner',deviceId:'device',clientDeviceId:'phone-a'});await flush();assert.equal(count('phone-a'),33);
  assert(syncDone(socket).some(x=>x.clientDeviceId==='phone-a'));assert(!syncDone(socket).some(x=>x.clientDeviceId==='phone-b'));
  ack(socket,16,{ownerId:'owner',deviceId:'device',clientDeviceId:'phone-b'});await flush();ack(socket,32,{ownerId:'owner',deviceId:'device',clientDeviceId:'phone-b'});await flush();
  assert.equal(count('phone-b'),33);assert(syncDone(socket).some(x=>x.clientDeviceId==='phone-b'));
});

test('workspace replies retain the originating device routing context',async t=>{
  const {socket}=setup(t,{workspaceApi:{handle:async value=>({requestId:value.requestId})}});auth(socket);
  socket.receive('WORKSPACE',{version:1,op:'sessions.list',args:{},requestId:'same-rpc',ownerId:'owner',deviceId:'device',clientDeviceId:'phone-a'});
  socket.receive('WORKSPACE',{version:1,op:'sessions.list',args:{},requestId:'same-rpc',ownerId:'owner',deviceId:'device',clientDeviceId:'phone-b'});await flush();
  const replies=socket.lines.filter(x=>x.startsWith('WORKSPACE_RESULT ')).map(x=>JSON.parse(x.slice(17)));
  assert.deepEqual(replies.map(x=>x.clientDeviceId).sort(),['phone-a','phone-b']);assert(replies.every(x=>x.requestId==='same-rpc'&&x.ok));
});

test('image CHAT wire references reach the provider and remain idempotent',async t=>{
  let received,calls=0;
  const {client,store,socket}=setup(t,{provider:{name:'cli',call:(_text,done,options)=>{received=options.images;calls++;done(null,'看到了图片');}}});
  client.workspaceApi=require('../src/workspace-api').createWorkspaceApi({store,profile,sessionService:client.sessionService,env:{}});
  auth(socket);
  const bytes=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(20,1)]);
  const sha256=crypto.createHash('sha256').update(bytes).digest('hex');
  const call=(op,args)=>client.workspaceApi.handle({...req,requestId:'upload',op,args});
  const {uploadId}=await call('attachments.begin',{mimeType:'image/png',bytes:bytes.length,sha256});
  await call('attachments.put',{uploadId,offset:0,contentBase64:bytes.toString('base64')});
  const {attachment}=await call('attachments.commit',{uploadId});
  const message={...req,requestId:'image-chat',attachments:[attachment]};
  socket.receive('CHAT',message);await flush();await flush();
  const task=store.findRequest('owner','device','image-chat');
  assert.equal(task.state,'succeeded');assert.equal(received[0].sha256,sha256);
  assert.deepEqual(fs.readFileSync(received[0].path),bytes);
  socket.receive('CHAT',message);await flush();assert.equal(calls,1);
  socket.receive('CHAT',{...message,requestId:'forged-image',attachments:[{...attachment,sha256:'0'.repeat(64)}]});
  await flush();assert.equal(store.findRequest('owner','device','forged-image'),null);
  assert(socket.lines.some(line=>line.startsWith('ACTION_ERROR ')&&JSON.parse(line.slice(13)).error.code==='E_ATTACHMENT'));
});

test('default chat freezes the trusted active profile before durable acceptance',async t=>{
  const selected={profileId:'account-one',toolId:'codex',model:'default',snapshotSha256:'a'.repeat(64)};
  let resolveCapabilities,used;
  const {socket,store}=setup(t,{provider:{name:'cli',managedProfiles:true,capabilities:()=>new Promise(resolve=>{resolveCapabilities=resolve;}),
    call:(_text,done,options)=>{used=options.selection;done(null,'ok');}}});
  auth(socket);socket.receive('CHAT',{...req,requestId:'freeze-default'});
  assert.equal(store.list('owner','device').length,0);
  resolveCapabilities({tools:[],defaultSelection:selected});await flush();await flush();
  const task=store.list('owner','device')[0];assert.deepEqual(task.selection,selected);assert.deepEqual(used,selected);
});

test('pending default admission respects deleted sessions and duplicate requests',async t=>{
  const selected={profileId:'account-one',toolId:'codex',model:'default',snapshotSha256:'a'.repeat(64)};
  const resolvers=[];let calls=0;
  const {client,socket,store}=setup(t,{provider:{name:'cli',managedProfiles:true,
    capabilities:()=>new Promise(resolve=>resolvers.push(resolve)),call:(_text,done)=>{calls++;done(null,'ok');}}});
  auth(socket);const message={...req,requestId:'pending-duplicate'};
  socket.receive('CHAT',message);socket.receive('CHAT',message);
  for(const resolve of resolvers.splice(0))resolve({tools:[],defaultSelection:selected});
  await flush();await flush();assert.equal(store.list('owner','device').length,1);assert.equal(calls,1);
  const session=client.sessionService.handle({ownerId:'owner',deviceId:'device',requestId:'create',op:'sessions.new',args:{}}).session;
  socket.receive('CHAT',{...req,requestId:'pending-delete',sessionId:session.sessionId});
  client.sessionService.handle({ownerId:'owner',deviceId:'device',requestId:'delete',op:'sessions.delete',args:{sessionId:session.sessionId}});
  resolvers.pop()({tools:[],defaultSelection:selected});await flush();
  assert.equal(store.list('owner','device').length,1);
  assert(socket.lines.some(line=>line.startsWith('ACTION_ERROR ')&&JSON.parse(line.slice(13)).error.code==='E_SESSION_NOT_FOUND'));
});

test('notification failure cannot block durable terminal receipts or reveal private task inputs', async t => {
  const queued=[];
  const {socket,store,codes}=setup(t,{notifications:{async queueTask(task) {
    assert.equal(store.get(task.taskId,'owner','device').state,task.state);
    assert.equal(task.workspace,undefined);assert.equal(task.artifact,undefined);
    queued.push(task);throw new Error('private push credential');
  }}});
  auth(socket);socket.receive('CHAT',{...req,requestId:'notify-independent'});
  await flush();await flush();
  assert.equal(queued.length,1);assert.equal(queued[0].state,'succeeded');
  assert.equal(store.list('owner','device')[0].state,'succeeded');
  assert(socket.lines.some(line=>line.startsWith('TASK ') && JSON.parse(line.slice(5)).state==='succeeded'));
  assert(codes.includes('E_PUSH_QUEUE'));assert(!codes.some(code=>code.includes('credential')));
});

test('deleted conversation terminal events are neither sent nor pushed', async t => {
  let calls=0;const {client,store,socket}=setup(t,{notifications:{async queueTask(){calls++;}},
    sessionService:{isHiddenTask:()=>true}});
  auth(socket);const {task}=store.create({...req,requestId:'hidden',kind:'chat'});
  const done=store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'hidden'}});
  client.sendTask(done);await flush();
  assert.equal(calls,0);assert(!socket.lines.some(line=>line.startsWith('TASK ')));
});
test('TLS pin verified before auth, then durable before task receipt and duplicate does not rerun', async t => {
  let calls=0; const ctx=setup(t,{provider:{name:'cli',call:(text,cb)=>{calls++;cb(null,'ok');}}}); const {socket,store,options}=ctx;
  assert.equal(options.rejectUnauthorized,true); assert.equal(options.minVersion,'TLSv1.2'); assert.equal(socket.lines.length,0); auth(socket);
  assert(socket.lines[0].startsWith('AUTH ')); socket.receive('CHAT',req); await flush();
  const frames=socket.lines.filter(x=>x.startsWith('TASK ')).map(x=>JSON.parse(x.slice(5)));
  assert.equal(frames[0].state,'queued'); assert.equal(store.get(frames[0].taskId,'owner','device').state,'succeeded'); assert.equal(calls,1);
  socket.receive('CHAT',req); await flush(); assert.equal(calls,1);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'}); await flush(); assert(socket.lines.some(x=>x.startsWith('SYNC_DONE ')));
  assert(!socket.lines.filter(x=>x.startsWith('TASK ')).some(x=>x.includes(profile.token)));
});

test('accepted chat replay survives archive while new, conflicting and deleted requests stay rejected', async t => {
  let calls = 0;
  const { client, socket, store } = setup(t, { provider: { name: 'cli',
    call: (_text, done) => { calls++; done(null, 'ok'); } } });
  auth(socket);
  const sessionId = client.sessionService.handle({ ownerId: 'owner', deviceId: 'device',
    requestId: 'new-session', op: 'sessions.new', args: { title: 'fixture' } }).session.sessionId;
  const message = { ...req, requestId: 'lost-ack', sessionId };
  socket.receive('CHAT', message); await flush();
  const accepted = store.list('owner', 'device').find(task => task.requestId === 'lost-ack');
  assert(accepted); assert.equal(calls, 1);
  assert.equal(store.findRequest('other-owner', 'device', message.requestId), null);
  client.sessionService.handle({ ownerId: 'owner', deviceId: 'device', requestId: 'archive',
    op: 'sessions.archive', args: { sessionId, archived: true } });
  socket.lines.length = 0; // The first TASK frame was durably sent but lost before the client saw it.
  socket.receive('CHAT', message); await flush();
  const replay = socket.lines.filter(line => line.startsWith('TASK ')).map(line => JSON.parse(line.slice(5)));
  assert.equal(replay.at(-1)?.taskId, accepted.taskId);
  assert.equal(calls, 1);
  assert(!socket.lines.some(line => line.startsWith('ACTION_ERROR ')));
  socket.receive('CHAT', { ...message, requestId: 'new-after-archive' });
  assert.equal(JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)).error.code,
    'E_SESSION_ARCHIVED');
  socket.receive('CHAT', { ...message, text: 'different payload' });
  assert.equal(JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)).error.code,
    'E_TASK_REQUEST_CONFLICT');
  client.sessionService.handle({ ownerId: 'owner', deviceId: 'device', requestId: 'delete',
    op: 'sessions.delete', args: { sessionId } });
  socket.lines.length = 0;
  socket.receive('CHAT', message);
  assert(!socket.lines.some(line => line.startsWith('TASK ')));
  assert.equal(JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)).error.code,
    'E_SESSION_NOT_FOUND');
  assert.equal(client.sessionService.isDeleted('owner', 'device', sessionId), true);
  assert.equal(calls, 1);
});

test('accepted chat replay bypasses changed app availability but new app references remain checked', async t => {
  let calls = 0, available = true;
  const { client, socket, store } = setup(t, { provider: { name: 'cli',
    call: (_text, done) => { calls++; done(null, 'ok'); } } });
  client.sessionService.appRegistry = { get: () => {
    if (!available) throw Object.assign(new Error('E_APP_NOT_FOUND'), { code: 'E_APP_NOT_FOUND' });
    return {};
  } };
  auth(socket);
  const message = { ...req, requestId: 'app-ack-lost', appId: 'app-one' };
  socket.receive('CHAT', message); await flush();
  const accepted = store.findRequest('owner', 'device', message.requestId);
  assert(accepted); assert.equal(calls, 1);
  available = false;
  socket.lines.length = 0;
  socket.receive('CHAT', message); await flush();
  assert.equal(JSON.parse(socket.lines.at(-1).slice('TASK '.length)).taskId, accepted.taskId);
  assert.equal(calls, 1);
  socket.receive('CHAT', { ...message, requestId: 'new-app-request' });
  assert.equal(JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)).error.code,
    'E_APP_NOT_FOUND');
  socket.receive('CHAT', { ...message, appId: 'app-two' });
  assert.equal(JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)).error.code,
    'E_TASK_REQUEST_CONFLICT');
});
test('wrong pin or auth identity never begins work', t => {
  const one=setup(t); one.socket.getPeerCertificate=()=>({raw:Buffer.from('wrong')}); one.socket.emit('secureConnect');
  assert.equal(one.socket.lines.length,0); assert(one.codes.includes('E_TLS_PIN'));
  const two=setup(t); two.socket.emit('secureConnect'); two.socket.receive('AUTH_OK',{version:2,ownerId:'other',deviceId:'device',role:'foreman'}); assert(two.codes.includes('E_AUTH_IDENTITY'));
});
test('echo cannot claim a create task succeeded and scope is enforced', async t => {
  const {socket,store,codes}=setup(t,{provider:{name:'echo'}}); auth(socket); socket.enqueueBusiness({...req,kind:'create'}); await flush();
  const task=store.list('owner','device')[0]; assert.equal(task.state,'failed'); assert.equal(task.error.code,'E_CONFIG_PIPELINE');
  socket.receive('CHAT',{...req,requestId:'other',ownerId:'other'}); assert(codes.includes('E_AUTH_IDENTITY'));
});
test('pipeline progress is durable before emitted snapshots, and errors do not expose raw details', async t => {
  let called=0; const {socket,store}=setup(t,{provider:{name:'cli'},pipeline:{async run(task,{emit}) { called++; await emit({stage:'building'}); throw Object.assign(new Error('private token'),{code:'E_BUILD_FAILED'}); }}});
  auth(socket); socket.enqueueBusiness({...req,kind:'create'}); await flush();
  const task=store.list('owner','device')[0]; assert.equal(called,1); assert.equal(task.state,'failed'); assert.equal(task.error.code,'E_BUILD_FAILED');
  assert(task.events.some(e=>e.stage==='building')); assert(!socket.lines.some(x=>x.includes('private token')));
});
test('production startup defers pipeline config until a create request', async t => {
  const { start } = require('../src/index');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'foreman-entry-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const pair=path.join(dir,'pair.json'); fs.writeFileSync(pair,JSON.stringify(profile));
  let options; let stopped=false;
  const service=start({env:{FACTORY_PAIRING_FILE:pair,FACTORY_TASK_DIR:path.join(dir,'jobs'),PIPELINE_CONFIG_FILE:path.join(dir,'missing.json')},providerFactory:()=>({name:'cli'}),clientFactory:o=>{options=o;return {start(){},stop(){stopped=true;}};}});
  await assert.rejects(async()=>options.pipeline.run({kind:'create'},{}), {code:'E_CONFIG_PIPELINE'});
  service.close(); assert(stopped);
});
test('heartbeat is answered and sync completion carries scoped identity', t => {
  const {socket}=setup(t); auth(socket);
  socket.emit('data',Buffer.from('PING\n')); assert.equal(socket.lines.at(-1),'PONG');
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});
  const done=JSON.parse(socket.lines.at(-1).slice('SYNC_DONE '.length));
  assert.deepEqual(done,{cursor:0,ownerId:'owner',deviceId:'device'});
});
test('RESUME is scoped, durable and idempotent while running, with safe error responses', async t => {
  let resumes=0, finish; const gate=new Promise(resolve=>finish=resolve);
  const pipeline={async run(task,{emit}) {
    await emit({stage:'preparing',evidence:{workspace:'private-workspace'}});
    await emit({stage:'transferring',evidence:{artifactPath:'private-artifact',sha256:'a'.repeat(64),artifactBytes:12,
      checkpointVersion:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.0',certSha256:'a'.repeat(64),installationPossible:false}});
    throw Object.assign(new Error('secret debug'),{code:'E_DEVICE_CHANNEL'});
  },async resume(task,{emit}) { resumes++; await gate; await emit({stage:'installing'}); return {bundleName:'com.example.app',versionCode:1,versionName:'1.0.0'}; }};
  const {socket,store}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  socket.enqueueBusiness({...req,kind:'create'});await flush(); const failed=store.list('owner','device')[0]; assert.equal(failed.state,'failed');
  socket.receive('RESUME',{version:1,taskId:failed.taskId,ownerId:'owner',deviceId:'other'});
  let last=JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)); assert.equal(last.error.code,'E_TASK_NOT_FOUND');
  socket.receive('RESUME',{version:1,taskId:'nonexistent',ownerId:'owner',deviceId:'device'});
  last=JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)); assert.equal(last.error.code,'E_TASK_NOT_FOUND');
  socket.receive('RESUME',{version:1,taskId:failed.taskId,ownerId:'owner',deviceId:'device'});await flush();
  assert.equal(resumes,1);assert.equal(store.get(failed.taskId,'owner','device').state,'running');
  socket.receive('RESUME',{version:1,taskId:failed.taskId,ownerId:'owner',deviceId:'device'});await flush();assert.equal(resumes,1);
  finish();await flush(); assert.equal(store.get(failed.taskId,'owner','device').state,'succeeded');
  assert(!socket.lines.some(line=>line.includes('private-workspace')||line.includes('private-artifact')||line.includes('secret debug')));
});
test('installation-started checkpoint rejects resume with ACTION_ERROR', async t => {
  const {socket,store}=setup(t);auth(socket);const task=store.create(appTask({...req,kind:'create'})).task;
  store.transition(task.taskId,{state:'failed',stage:'failed',workspace:'private',artifact:{checkpointVersion:1,path:'private',sha256:'a'.repeat(64),bytes:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.0',certSha256:'a'.repeat(64),installationPossible:true}});
  socket.receive('RESUME',{version:1,taskId:task.taskId,ownerId:'owner',deviceId:'device'});
  const value=JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length));assert.equal(value.error.code,'E_RESUME_UNCERTAIN');assert.equal(value.action,'resume');
});
test('WORKSPACE tasks.resume emits TASK and pumps once through the existing resume path',async t=>{
  let resumed=0,release;const hold=new Promise(resolve=>{release=resolve;});
  const pipeline={async resume(_task,{emit}){resumed++;await hold;await emit({stage:'installing'});
    return {bundleName:'com.example.app',versionCode:1,versionName:'1.0.1'};}};
  const {socket,store}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  const task=store.create(appTask({...req,kind:'create',requestId:'workspace-resume-task'})).task;
  store.transition(task.taskId,{state:'failed',stage:'failed',workspace:'private-workspace',artifact:{
    checkpointVersion:1,path:'private-hap',sha256:'a'.repeat(64),bytes:12,appId:'approved',
    bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',certSha256:'b'.repeat(64),installationPossible:false}});
  const workspace=(requestId,taskId)=>socket.receive('WORKSPACE',{version:1,requestId,op:'tasks.resume',args:{taskId},ownerId:'owner',deviceId:'device'});
  workspace('resume-workspace',task.taskId);await flush();
  const result=JSON.parse(socket.lines.filter(line=>line.startsWith('WORKSPACE_RESULT ')).at(-1).slice(17));
  assert.equal(result.ok,true);assert.equal(result.data.task.taskId,task.taskId);assert.equal(resumed,1);
  assert(taskFrames(socket).some(frame=>frame.taskId===task.taskId&&frame.stage==='resume_queued'));
  workspace('resume-duplicate',task.taskId);await flush();assert.equal(resumed,1);
  release();await flush();assert.equal(store.get(task.taskId,'owner','device').state,'succeeded');
});
test('delayed WORKSPACE response from a closed connection is not sent to a new connection',async t=>{
  let resolve;const gate=new Promise(done=>{resolve=done;});
  const {client,socket}=setup(t,{workspaceApi:{handle:()=>gate}});auth(socket);
  socket.receive('WORKSPACE',{version:1,requestId:'old-socket',op:'sessions.list',args:{},ownerId:'owner',deviceId:'device'});
  await flush();socket.destroy();
  const next=new FakeSocket();client.socket=next;client.authenticated=true;
  resolve({items:[],nextCursor:0,hasMore:false});await flush();
  assert(!next.lines.some(line=>line.includes('old-socket')));
});
test('TASK deliveryResumable only indicates an eligible retained checkpoint', () => {
  const { snapshot }=require('../src/client');
  const base={ownerId:'owner',deviceId:'device',taskId:'task',requestId:'req',text:'text',kind:'create',seq:1,state:'failed',stage:'failed',workspace:'never-export',artifact:{checkpointVersion:1,path:'never-export',sha256:'a'.repeat(64),bytes:1,appId:'a',bundleName:'com.example.app',versionCode:1,versionName:'1.0',certSha256:'a'.repeat(64),installationPossible:false}};
  assert.equal(snapshot(base,'secret').deliveryResumable,true);
  assert.equal(snapshot({...base,state:'interrupted'},'secret').deliveryResumable,true);
  for (const value of [{...base,state:'running'}, {...base,kind:'chat'}, {...base,artifact:{...base.artifact,installationPossible:true}}, {...base,artifact:undefined}]) assert.equal(snapshot(value,'secret').deliveryResumable,false);
  assert(!JSON.stringify(snapshot(base,'secret')).includes('never-export'));
});
test('internal improve processing passes only the same-device successful base task', async t => {
  let observed;const pipeline={async run(task,{baseTask}){observed={task,baseTask};return {bundleName:'com.example.app',versionCode:2,versionName:'1.0.2'};}};
  const {client,store,socket}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  const base=store.create(appTask({...req,requestId:'base',kind:'create'})).task;
  store.transition(base.taskId,{state:'succeeded',stage:'succeeded',workspace:'private-workspace',artifact:{appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}],certSha256:'b'.repeat(64)}});
  const update=store.create(appTask({...req,requestId:'change',kind:'improve',baseTaskId:base.taskId})).task;
  client.pump();await flush();assert.equal(observed.task.taskId,update.taskId);assert.equal(observed.baseTask.taskId,base.taskId);assert.equal(store.get(update.taskId,'owner','device').state,'succeeded');
});
test('wire rejects old improve operations and internal tasks retain scoped base and idempotency', async t => {
  let calls=0;const pipeline={async run(_task,{baseTask}){calls++;assert.equal(baseTask.state,'succeeded');return {bundleName:'com.example.app',versionCode:2,versionName:'1.0.2'};}};
  const {store,socket}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  socket.receive('CHAT',{...req,kind:'improve',requestId:'bad'});
  let value=JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length));assert.equal(value.action,'improve');assert.equal(value.requestId,'bad');assert.equal(value.error.code,'E_REQUEST_FORMAT');
  socket.receive('CHAT',{...req,kind:'improve',requestId:'bad2',baseTaskId:'unknown'});
  value=JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length));assert.equal(value.error.code,'E_REQUEST_FORMAT');
  const base=store.create(appTask({...req,requestId:'base',kind:'create'})).task;
  store.transition(base.taskId,{state:'succeeded',stage:'succeeded',workspace:'private-workspace',artifact:{appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}],certSha256:'b'.repeat(64)}});
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});
  const before=socket.lines.filter(line=>line.startsWith('TASK ')).map(line=>JSON.parse(line.slice(5))).find(item=>item.taskId===base.taskId);
  assert.equal(before.canImprove,true);assert(!JSON.stringify(before).includes('private-workspace'));
  socket.enqueueBusiness({...req,kind:'improve',requestId:'valid',baseTaskId:base.taskId});await flush();assert.equal(calls,1);
  socket.enqueueBusiness({...req,kind:'improve',requestId:'valid',baseTaskId:base.taskId});await flush();assert.equal(calls,1);
});
test('stale improve and superseded delivery are rejected before pipeline actions', async t => {
  let runs=0,resumes=0;
  const {client,store,socket}=setup(t,{provider:{name:'cli'},pipeline:{async run(){runs++;},async resume(){resumes++;}}});auth(socket);
  const artifact=(versionCode)=>({appId:'approved',bundleName:'com.example.app',versionCode,versionName:`1.0.${versionCode}`,
    certSha256:'b'.repeat(64),sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}]});
  const old=store.create(appTask({...req,requestId:'old',kind:'create'})).task;
  store.transition(old.taskId,{state:'succeeded',stage:'succeeded',workspace:'old-workspace',artifact:artifact(1)});
  const queued=store.create(appTask({...req,requestId:'queued',kind:'improve',baseTaskId:old.taskId})).task;
  const failed=store.create(appTask({...req,requestId:'failed',kind:'create'})).task;
  store.transition(failed.taskId,{state:'failed',stage:'failed',workspace:'failed-workspace',artifact:{...artifact(1),
    checkpointVersion:1,path:'private-hap',sha256:'a'.repeat(64),bytes:1,installationPossible:false}});
  const queuedResume=store.requestResume(failed.taskId,'owner','device');
  const lateFailed=store.create(appTask({...req,requestId:'late-failed',kind:'create'})).task;
  store.transition(lateFailed.taskId,{state:'failed',stage:'failed',workspace:'late-workspace',artifact:{...artifact(1),
    checkpointVersion:1,path:'private-hap',sha256:'a'.repeat(64),bytes:1,installationPossible:false}});
  const newer=store.create(appTask({...req,requestId:'newer',kind:'create'})).task;
  store.transition(newer.taskId,{state:'succeeded',stage:'succeeded',workspace:'new-workspace',artifact:artifact(2)});
  assert.throws(()=>store.create(appTask({...req,kind:'improve',requestId:'late',baseTaskId:old.taskId})),{code:'E_IMPROVE_BASE_STALE'});
  socket.receive('RESUME',{version:1,taskId:lateFailed.taskId,ownerId:'owner',deviceId:'device'});
  assert.equal(JSON.parse(socket.lines.at(-1).slice('ACTION_ERROR '.length)).error.code,'E_RESUME_SUPERSEDED');
  client.pump();await flush();await flush();
  assert.equal(store.get(queued.taskId,'owner','device').error.code,'E_IMPROVE_BASE_STALE');
  assert.equal(store.get(queuedResume.taskId,'owner','device').error.code,'E_RESUME_SUPERSEDED');
  assert.equal(runs,0);assert.equal(resumes,0);
  client.sendTask(store.get(old.taskId,'owner','device'));
  assert.equal(taskFrames(socket).at(-1).canImprove,false);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();
  assert.equal(taskFrames(socket).findLast(item=>item.taskId===old.taskId).canImprove,false);
});
test('task snapshots expose consistent public bundle identity without private checkpoint data', t => {
  const {snapshot}=require('../src/client');
  const checkpoint={checkpointVersion:1,path:'private-hap',sha256:'a'.repeat(64),bytes:1,
    appId:'private-app-id',bundleName:'com.example.app',versionCode:2,versionName:'1.0.2',
    certSha256:'b'.repeat(64),installationPossible:false};
  const task={ownerId:'owner',deviceId:'device',taskId:'task',requestId:'req',text:'text',kind:'create',seq:1,
    state:'failed',stage:'failed',workspace:'private-workspace',artifact:checkpoint};
  const live=snapshot(task,'secret');
  assert.equal(live.bundleName,'com.example.app');assert.equal(live.versionCode,2);assert.equal(live.versionName,'1.0.2');
  assert(!JSON.stringify(live).includes('private-hap'));assert(!JSON.stringify(live).includes('private-app-id'));
  const conflict=snapshot({...task,state:'succeeded',result:{bundleName:'com.example.other',versionCode:3,versionName:'1.0.3'}},'secret');
  assert.equal(conflict.bundleName,undefined);assert.equal(conflict.versionCode,undefined);
});
test('WORKSPACE session operations and real discussion provider preserve scoped conversation', async t => {
  const prompts=[];
  const {socket,store}=setup(t,{provider:{name:'cli',call:(prompt,done)=>{prompts.push(prompt);done(null,'讨论回复 '+prompts.length);}}});auth(socket);
  const workspace=(requestId,op,args={},scope={ownerId:'owner',deviceId:'device'})=>
    socket.receive('WORKSPACE',{version:1,requestId,op,args,...scope});
  const result=()=>JSON.parse(socket.lines.filter(line=>line.startsWith('WORKSPACE_RESULT ')).at(-1).slice(17));
  workspace('new-session','sessions.new',{title:'计时器讨论'});await flush();
  assert.equal(result().ok,true);const sessionId=result().data.session.sessionId;
  socket.receive('CHAT',{...req,kind:'chat',requestId:'chat-one',sessionId,appId:'timer',text:'先讨论计时器'});await flush();
  socket.receive('CHAT',{...req,kind:'chat',requestId:'chat-two',sessionId,appId:'timer',text:'再讨论暂停'});await flush();
  assert.equal(prompts.length,2);assert(prompts[1].includes('先讨论计时器'));
  assert(prompts[1].includes('讨论回复 1'));
  const tasks=store.list('owner','device');assert(tasks.every(task=>task.sessionId===sessionId&&task.appId==='timer'));
  assert(taskFrames(socket).some(frame=>frame.sessionId===sessionId&&frame.appId==='timer'));
  workspace('task-list','tasks.list',{sessionId});await flush();
  assert.equal(result().data.items.length,2);
  workspace('wrong-scope','tasks.list',{}, {ownerId:'owner',deviceId:'other'});
  assert.equal(socket.destroyed,true);
});
test('WORKSPACE queued cancellation sends durable TASK update and running request rejects safely',async t=>{
  const {socket,store}=setup(t);auth(socket);
  const queued=store.create(appTask({...req,requestId:'queued-work',kind:'create'})).task;
  socket.receive('WORKSPACE',{version:1,requestId:'cancel-one',op:'tasks.cancel',args:{taskId:queued.taskId},ownerId:'owner',deviceId:'device'});
  await flush();
  assert.equal(store.get(queued.taskId,'owner','device').state,'cancelled');
  assert(taskFrames(socket).some(frame=>frame.taskId===queued.taskId&&frame.state==='cancelled'));
  const running=store.create(appTask({...req,requestId:'running-work',kind:'create'})).task;
  store.transition(running.taskId,{state:'running',stage:'building'});
  socket.receive('WORKSPACE',{version:1,requestId:'cancel-two',op:'tasks.cancel',args:{taskId:running.taskId},ownerId:'owner',deviceId:'device'});
  await flush();
  const reply=JSON.parse(socket.lines.filter(line=>line.startsWith('WORKSPACE_RESULT ')).at(-1).slice(17));
  assert.equal(reply.ok,false);assert.equal(reply.error.code,'E_CANCEL_RUNNING');
});
test('chat keeps a full bounded reply while TASK carries only a marked preview',async t=>{
  const answer='完整回复🙂'.repeat(2500)+' token='+profile.token;
  const {socket,store}=setup(t,{provider:{name:'api',call:(_prompt,done)=>done(null,answer)}});
  auth(socket);socket.receive('CHAT',{...req,requestId:'long-answer'});await flush();
  const task=store.list('owner','device')[0];
  assert.equal(task.state,'succeeded');
  assert(task.result.summary.length>2000);
  assert(!task.result.summary.includes(profile.token));
  const frame=taskFrames(socket).at(-1);
  assert.equal(frame.summaryTruncated,true);assert(frame.summary.length<=2000);
  socket.receive('WORKSPACE',{version:1,requestId:'reply',op:'tasks.reply',args:{taskId:task.taskId,limit:8192},ownerId:'owner',deviceId:'device'});
  await flush();
  const result=JSON.parse(socket.lines.filter(line=>line.startsWith('WORKSPACE_RESULT ')).at(-1).slice(17));
  assert.equal(result.ok,true);assert.equal(result.data.hasMore,true);
  assert(Buffer.byteLength(result.data.content)<=8192);
});
test('application tasks never include conversation history in provider prompts',async t=>{
  const prompts=[];
  const provider={name:'cli',inputMode:'stdin',call(prompt,done){prompts.push(prompt);done(null,'{"files":[]}');}};
  const pipeline={async run(task,{provider:used,baseTask}){
    assert.equal(used.name,'cli');assert.equal(used.inputMode,'stdin');
    await new Promise((resolve,reject)=>used.call('受控生成或回修提示',(error)=>error?reject(error):resolve()));
    if(task.kind==='improve')assert(baseTask);
    return {bundleName:'com.example.scoped',versionCode:task.kind==='improve'?3:1,versionName:task.kind==='improve'?'1.0.3':'1.0.1'};
  }};
  const {client,socket,store}=setup(t,{provider,pipeline});
  const session=client.sessionService.handle({ownerId:'owner',deviceId:'device',requestId:'s1',op:'sessions.new',args:{title:'项目'}}).session.sessionId;
  const other=client.sessionService.handle({ownerId:'owner',deviceId:'device',requestId:'s2',op:'sessions.new',args:{title:'别的会话'}}).session.sessionId;
  const chat=(requestId,text,scope={ownerId:'owner',deviceId:'device'},sessionId=session,appId='app-main')=>{
    const item=store.create({...scope,requestId,text,kind:'chat',sessionId,appId}).task;
    store.transition(item.taskId,{state:'succeeded',stage:'succeeded',result:{summary:'答复：'+text}});
  };
  chat('relevant','同应用方案');chat('other-app','另一应用机密',undefined,session,'app-other');
  chat('other-session','其他会话机密',undefined,other);chat('other-owner','其他用户机密',{ownerId:'other',deviceId:'device'});
  auth(socket);
  socket.enqueueBusiness({...req,kind:'create',requestId:'build-one',appId:'app-main',text:'按刚才方案做'});
  await flush();
  const created=store.list('owner','device').find(t=>t.requestId==='build-one');
  assert.equal(created.text,'按刚才方案做');assert.equal(created.state,'succeeded');
  const base=store.create(appTask({...req,requestId:'base-for-improve',kind:'create',appId:'app-main'})).task;
  store.transition(base.taskId,{state:'succeeded',stage:'succeeded',workspace:'trusted-workspace',artifact:{
    appId:'app-main',bundleName:'com.example.scoped',versionCode:2,versionName:'1.0.2',certSha256:'b'.repeat(64),
    sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}]}});
  socket.enqueueBusiness({...req,kind:'improve',requestId:'build-two',appId:'app-main',baseTaskId:base.taskId,text:'照讨论修改'});
  await flush();
  assert.equal(prompts.length,2);
  for(const prompt of prompts){assert(!prompt.includes('同应用方案'));assert(!prompt.includes('另一应用机密'));
    assert(!prompt.includes('其他会话机密'));assert(!prompt.includes('其他用户机密'));}
  assert.equal(store.list('owner','device').find(t=>t.requestId==='build-two').text,'照讨论修改');
});
test('running generation cancellation waits for stop, persists cancelled, and pumps next task',async t=>{
  let runs=0;let abortObserved=false;
  const pipeline={async run(_task,{emit,signal}){
    runs++;if(runs===1){await emit({stage:'generating'});await new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>{abortObserved=true;reject(Object.assign(new Error(),{code:'E_TASK_CANCELLED'}));},{once:true});
    });}
    return {bundleName:'com.example.cancel',versionCode:runs,versionName:'1.0.'+runs};
  }};
  const {socket,store}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  socket.enqueueBusiness({...req,kind:'create',requestId:'cancel-running'});await flush();
  const first=store.list('owner','device').find(t=>t.requestId==='cancel-running');
  assert.equal(first.stage,'generating');
  socket.enqueueBusiness({...req,kind:'create',requestId:'after-cancel'});await flush();
  socket.receive('WORKSPACE',{version:1,requestId:'cancel-request',op:'tasks.cancel',args:{taskId:first.taskId},ownerId:'owner',deviceId:'device'});
  await flush();await flush();
  const reply=JSON.parse(socket.lines.filter(line=>line.startsWith('WORKSPACE_RESULT ')).at(-1).slice(17));
  assert.equal(reply.ok,true);assert.equal(reply.data.cancelRequested,true);assert.equal(abortObserved,true);
  assert.equal(store.get(first.taskId,'owner','device').state,'cancelled');
  assert.equal(store.list('owner','device').find(t=>t.requestId==='after-cancel').state,'succeeded');
  const directory=store.directory;store.close();
  const reopened=new TaskStore(directory);
  assert.equal(reopened.get(first.taskId,'owner','device').state,'cancelled');
  reopened.close();
});
test('cancellation is refused after transfer begins and does not abort installation',async t=>{
  let complete;let signal;
  const pipeline={async run(_task,options){signal=options.signal;await options.emit({stage:'transferring'});
    return await new Promise(resolve=>{complete=()=>resolve({bundleName:'com.example.cancel',versionCode:1,versionName:'1.0.1'});});}};
  const {socket,store}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  socket.enqueueBusiness({...req,kind:'create',requestId:'install-started'});await flush();
  const task=store.list('owner','device').find(t=>t.requestId==='install-started');
  socket.receive('WORKSPACE',{version:1,requestId:'too-late',op:'tasks.cancel',args:{taskId:task.taskId},ownerId:'owner',deviceId:'device'});
  await flush();
  const reply=JSON.parse(socket.lines.filter(line=>line.startsWith('WORKSPACE_RESULT ')).at(-1).slice(17));
  assert.equal(reply.ok,false);assert.equal(reply.error.code,'E_CANCEL_RUNNING');assert.equal(signal.aborted,false);
  complete();await flush();assert.equal(store.get(task.taskId,'owner','device').state,'succeeded');
});
test('shutdown waits for an active safe stage to stop before task storage can close',async t=>{
  let release;const hold=new Promise(resolve=>{release=resolve;});let observedAbort=false;
  const pipeline={async run(_task,{emit,signal}){await emit({stage:'building'});
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    observedAbort=true;await hold;throw Object.assign(new Error(),{code:'E_TASK_CANCELLED'});}};
  const {client,socket,store}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  socket.enqueueBusiness({...req,kind:'create',requestId:'shutdown-task'});await flush();
  const task=store.list('owner','device').find(item=>item.requestId==='shutdown-task');
  const stopped=client.stop();let settled=false;stopped.then(()=>{settled=true;});
  await flush();assert.equal(observedAbort,true);assert.equal(settled,false);
  assert.equal(store.get(task.taskId,'owner','device').state,'running');
  release();await stopped;
  assert.equal(store.get(task.taskId,'owner','device').state,'cancelled');
});
test('abort request does not turn an unrelated provider failure into confirmed cancellation',async t=>{
  let callback;
  const provider={name:'api',call(_prompt,done){callback=done;}};
  const {client,socket,store}=setup(t,{provider});auth(socket);
  socket.receive('CHAT',{...req,requestId:'abort-error'});await flush();
  const task=store.list('owner','device').find(item=>item.requestId==='abort-error');
  assert.equal(task.stage,'discussing');
  assert.equal(client.cancelRunning(task),true);
  callback(Object.assign(new Error(),{code:'E_AI_NETWORK'}));await flush();
  assert.equal(store.get(task.taskId,'owner','device').state,'failed');
});
function fakeHistory(count) { return Array.from({length:count},(_,i)=>({taskId:'task-'+(i+1),requestId:'req-'+(i+1),ownerId:'owner',deviceId:'device',text:'fixture',kind:'create',seq:i+1,state:'succeeded',stage:'succeeded'})); }
function taskFrames(socket) { return socket.lines.filter(x=>x.startsWith('TASK ')).map(x=>JSON.parse(x.slice(5))); }
function syncDone(socket) { return socket.lines.filter(x=>x.startsWith('SYNC_DONE ')).map(x=>JSON.parse(x.slice(10))); }
function ack(socket,cursor,scope={ownerId:'owner',deviceId:'device'}) { socket.receive('ACK',{version:1,cursor,...scope}); }
test('SYNC windows respect 15/16/17/32/33 boundaries and require scoped ACK only for full windows', async t=>{
  for(const count of [15,16,17,32,33]) {
    const {socket,store,client}=setup(t);store.listForSync=(_o,_d,after)=>fakeHistory(count).filter(x=>x.seq>after);auth(socket);
    socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();
    assert.equal(taskFrames(socket).length,Math.min(16,count));
    if(count>=16){assert.equal(syncDone(socket).length,0);ack(socket,16,{ownerId:'owner',deviceId:'other'});await flush();assert.equal(taskFrames(socket).length,16);ack(socket,16);await flush();}
    if(count>=32){assert.equal(taskFrames(socket).length,32);assert.equal(syncDone(socket).length,0);ack(socket,32);await flush();}
    assert.equal(taskFrames(socket).length,count);assert.equal(syncDone(socket).at(-1).cursor,count);client.stop();
  }
});
test('SYNC streams 1000 historical tasks with at most 16 unacknowledged frames', async t=>{
  const {socket,store}=setup(t);store.listForSync=(_o,_d,after)=>fakeHistory(1000).filter(x=>x.seq>after);auth(socket);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});
  let acknowledged=0;
  for(let i=0;i<62;i++){
    await flush();const frames=taskFrames(socket);assert.equal(frames.length,acknowledged+16);assert.equal(syncDone(socket).length,0);
    acknowledged=frames.length;ack(socket,acknowledged);
  }
  await flush();assert.equal(taskFrames(socket).length,1000);assert.equal(syncDone(socket).at(-1).cursor,1000);
});
test('SYNC defers and coalesces live updates until historical snapshots have been sent', async t=>{
  const {socket,store,client}=setup(t);store.listForSync=()=>fakeHistory(20);auth(socket);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();assert.equal(taskFrames(socket).length,16);
  client.sendTask({...fakeHistory(1)[0],seq:21,state:'running'});client.sendTask({...fakeHistory(1)[0],seq:22,state:'succeeded'});
  assert.equal(taskFrames(socket).length,16);ack(socket,16);await flush();
  const frames=taskFrames(socket);assert.deepEqual(frames.map(x=>x.seq),[...Array.from({length:20},(_,i)=>i+1),22]);assert.equal(syncDone(socket).at(-1).cursor,22);
});
test('new SYNC cancels old generation and cannot use a previous or wrong-scope ACK', async t=>{
  const {socket,store}=setup(t);store.listForSync=()=>fakeHistory(17);auth(socket);ack(socket,999);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();assert.equal(taskFrames(socket).length,16);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();assert.equal(taskFrames(socket).length,32);assert.equal(syncDone(socket).length,0);
  ack(socket,999);ack(socket,16,{ownerId:'other',deviceId:'device'});await flush();assert.equal(taskFrames(socket).length,32);
  ack(socket,16);await flush();assert.equal(taskFrames(socket).length,33);assert.equal(syncDone(socket).length,1);
});
test('SYNC waits for drain while heartbeat remains responsive, then clears wait on stop', async t=>{
  const {socket,store,client}=setup(t);store.listForSync=()=>fakeHistory(3);auth(socket);const write=socket.write.bind(socket);let block=true;
  socket.write=value=>{write(value);if(block&&value.startsWith('TASK ')){block=false;return false;}return true;};
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();assert.equal(taskFrames(socket).length,1);
  socket.emit('data',Buffer.from('PING\n'));assert.equal(socket.lines.at(-1),'PONG');socket.emit('drain');await flush();assert.equal(taskFrames(socket).length,3);assert.equal(syncDone(socket).length,1);
  block=true;socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();client.stop();socket.emit('drain');await flush();assert.equal(syncDone(socket).length,1);
});
test('SYNC timeout or deferred overflow blocks further live snapshots until a new SYNC', async t=>{
  const {socket,store,client,codes}=setup(t);store.listForSync=()=>fakeHistory(16);auth(socket);let expire;
  client.setTimer=callback=>{expire=callback;return 1;};client.clearTimer=()=>{};
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();expire();await flush();assert(codes.includes('E_SYNC_TIMEOUT'));assert.equal(syncDone(socket).length,0);
  const before=taskFrames(socket).length;client.sendTask({...fakeHistory(1)[0],seq:999});assert.equal(taskFrames(socket).length,before);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();
  for(let i=0;i<257;i++)client.sendTask({...fakeHistory(1)[0],taskId:'new-'+i,seq:1000+i});
  await flush();assert(codes.includes('E_SYNC_BACKPRESSURE'));assert.equal(syncDone(socket).length,0);
});
test('repeated updates to one task coalesce at bounded size while a window waits', async t=>{
  const {socket,store,client,codes}=setup(t);store.listForSync=()=>fakeHistory(16);auth(socket);socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();
  for(let i=0;i<1000;i++)client.sendTask({...fakeHistory(1)[0],taskId:'live',seq:17+i});
  assert.equal(client.sync.deferred.size,1);assert(!codes.includes('E_SYNC_BACKPRESSURE'));ack(socket,16);await flush();
  assert.equal(taskFrames(socket).at(-1).seq,1016);assert.equal(syncDone(socket).at(-1).cursor,1016);
});
test('closed connection cancels an active sync and late ACK cannot finish it', async t=>{
  const {socket,store,client}=setup(t,{setTimer:()=>1,clearTimer:()=>{}});store.listForSync=()=>fakeHistory(16);auth(socket);
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();assert(client.sync);
  socket.destroy();assert.equal(client.sync,null);socket.receive('ACK',{cursor:16,ownerId:'owner',deviceId:'device'});await flush();assert.equal(syncDone(socket).length,0);
});
test('SYNC enforces output buffer bound before writing and does not claim completion', async t=>{
  const {socket,store,client,codes}=setup(t);store.listForSync=()=>fakeHistory(1);auth(socket);
  socket.writableLength=256*1024;socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();
  assert.equal(taskFrames(socket).length,0);assert.equal(syncDone(socket).length,0);assert(codes.includes('E_SYNC_BACKPRESSURE'));assert.equal(client.syncBlocked,true);
});
test('confirmed bad checkpoint is blocked in live and sync, even with forged derived flags', async t => {
  const {socket,store}=setup(t);auth(socket);
  const artifact={checkpointVersion:1,path:'private',sha256:'a'.repeat(64),bytes:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0',certSha256:'b'.repeat(64),installationPossible:false};
  for (const code of ['E_RESUME_ARTIFACT','E_RESUME_IDENTITY','E_SIGNING_VERIFY']) {
    const task=store.create(appTask({...req,requestId:code,kind:'create'})).task;
    store.transition(task.taskId,{state:'failed',stage:'failed',workspace:'private',artifact,error:{code,message:'raw-private'}});
    const raw=store.data.tasks.find(item=>item.taskId===task.taskId);raw.deliveryResumable=true;raw.canImprove=true;
    const live=require('../src/client').snapshot(raw,profile.token);assert.equal(live.deliveryResumable,false);assert.equal(live.canImprove,false);assert(!JSON.stringify(live).includes('raw-private'));
    assert.throws(()=>store.requestResume(task.taskId,'owner','device'),{code:'E_RESUME_UNCERTAIN'});
  }
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();
  const frames=taskFrames(socket);assert.equal(frames.length,3);assert(frames.every(frame=>frame.deliveryResumable===false&&frame.canImprove===false));
});
test('device offline before installation stays resumable and supplies actionable fixed guidance', async t => {
  const {socket,store,client}=setup(t);auth(socket);const task=store.create(appTask({...req,kind:'create'})).task;
  const artifact={checkpointVersion:1,path:'private',sha256:'a'.repeat(64),bytes:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0',certSha256:'b'.repeat(64),installationPossible:false};
  const offline=store.transition(task.taskId,{state:'failed',stage:'failed',workspace:'private',artifact,error:{code:'E_DEVICE_OFFLINE',message:'hidden raw output'}});
  client.sendTask(offline);let frame=taskFrames(socket).at(-1);assert.equal(frame.deliveryResumable,true);assert.equal(frame.error.message,'手机暂未在线。打开快递员并保持连接后，点击继续交付。');
  socket.receive('SYNC',{afterSeq:0,ownerId:'owner',deviceId:'device'});await flush();frame=taskFrames(socket).at(-1);assert.equal(frame.deliveryResumable,true);assert.equal(frame.error.code,'E_DEVICE_OFFLINE');
  const unsafe=store.transition(task.taskId,{artifact:{...artifact,installationPossible:true}});assert.equal(require('../src/client').snapshot(unsafe,profile.token).deliveryResumable,false);
});
test('confirmed resume failure is durably blocked even if process stops before final failure transition', async t => {
  const pipeline={async resume(_task,{emit}){await emit({stage:'failed',evidence:{errorCode:'E_RESUME_ARTIFACT'}});await new Promise(()=>{});}};
  const {socket,store,client}=setup(t,{provider:{name:'cli'},pipeline});auth(socket);
  const task=store.create(appTask({...req,kind:'create'})).task;
  const artifact={checkpointVersion:1,path:'private',sha256:'a'.repeat(64),bytes:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0',certSha256:'b'.repeat(64),installationPossible:false};
  store.transition(task.taskId,{state:'failed',stage:'failed',workspace:'private',artifact,error:{code:'E_DEVICE_OFFLINE'}});
  socket.receive('RESUME',{version:1,taskId:task.taskId,ownerId:'owner',deviceId:'device'});await flush();
  assert.equal(store.get(task.taskId,'owner','device').artifact.blockedReason,'E_RESUME_ARTIFACT');
  const directory=store.directory;client.stop();store.close();const restarted=new TaskStore(directory);
  const recovered=restarted.get(task.taskId,'owner','device');assert.equal(recovered.state,'interrupted');assert.equal(recovered.artifact.blockedReason,'E_RESUME_ARTIFACT');
  assert.equal(require('../src/client').snapshot(recovered,profile.token).deliveryResumable,false);
  assert.throws(()=>restarted.requestResume(task.taskId,'owner','device'),{code:'E_RESUME_UNCERTAIN'});restarted.close();
});
test('external install rejection includes a safe actionable message', async t => {
  const {socket}=setup(t,{workspaceApi:{handle:async()=>{throw Object.assign(new Error('private'),{code:'E_EXTERNAL_INSTALL_UNAVAILABLE'});}}});auth(socket);
  socket.receive('WORKSPACE',{version:1,ownerId:'owner',deviceId:'device',requestId:'external',op:'projects.install',args:{id:'project'}});await flush();
  const frame=JSON.parse(socket.lines.find(line=>line.startsWith('WORKSPACE_RESULT ')).slice('WORKSPACE_RESULT '.length));
  assert.equal(frame.error.code,'E_EXTERNAL_INSTALL_UNAVAILABLE');assert.match(frame.error.message,/尚未接通/);assert(!JSON.stringify(frame).includes('private'));
});
test('external install request starts durable task without an AI provider', async t=>{
 let observed=false,storeRef;const external={run:async(task,{emit})=>{observed=true;await emit({stage:'building'});return {appId:task.appId,bundleName:'com.harmonyfactory.app.a0123456789abcdef',versionCode:1000001,versionName:'1.0.1'};}};
 const workspaceApi={getExternalPipeline:()=>external,handle:async req=>{const {task}=storeRef.create({ownerId:req.ownerId,deviceId:req.deviceId,requestId:req.requestId,text:'安装项目',kind:'external_install',appId:'app-0123456789abcdef',sourceRef:{id:'project-1',repository:'https://example.com/project.git',commit:'a'.repeat(40),subPath:''}});return {taskId:task.taskId,appId:task.appId};}};
 const {socket,store}=setup(t,{provider:null,workspaceApi});storeRef=store;auth(socket);
 socket.receive('WORKSPACE',{version:1,requestId:'external-1',ownerId:'owner',deviceId:'device',op:'projects.install',args:{id:'project-1'}});
 await flush();await flush();assert.equal(observed,true);assert.equal(store.list('owner','device')[0].state,'succeeded');
 assert.equal(store.list('owner','device')[0].result.appId,'app-0123456789abcdef');
 assert(socket.lines.some(line=>line.startsWith('WORKSPACE_RESULT ')&&JSON.parse(line.slice(17)).data?.taskId));
});
test('external install does not retain a mismatched result appId',async t=>{
 let storeRef;
 const workspaceApi={getExternalPipeline:()=>({run:async()=>({appId:'app-forged',bundleName:'com.example.external',versionCode:1,versionName:'1.0.1'})}),
  handle:async req=>{const {task}=storeRef.create({ownerId:req.ownerId,deviceId:req.deviceId,requestId:req.requestId,
    text:'安装',kind:'external_install',appId:'app-0123456789abcdef',
    sourceRef:{id:'project',repository:'https://example.com/project.git',commit:'a'.repeat(40),subPath:''}});
   return {taskId:task.taskId,appId:task.appId};}};
 const {socket,store}=setup(t,{provider:null,workspaceApi});storeRef=store;auth(socket);
 socket.receive('WORKSPACE',{version:1,requestId:'external-forged',ownerId:'owner',deviceId:'device',
   op:'projects.install',args:{id:'project'}});
 await flush();await flush();
 assert.equal(store.list('owner','device')[0].result.appId,undefined);
});
test('external install refuses running cancellation and persists uncertain device installation', async t=>{
 let start,finish,storeRef;const entered=new Promise(resolve=>start=resolve),release=new Promise(resolve=>finish=resolve);
 const external={run:async(task,{emit})=>{await emit({stage:'transferring',evidence:{artifactPath:'private.hap',sha256:'a'.repeat(64),artifactBytes:8,checkpointVersion:1,appId:task.appId,bundleName:'com.harmonyfactory.app.a0123456789abcdef',versionCode:1000001,versionName:'1.0.1',certSha256:'b'.repeat(64),installationPossible:false}});await emit({stage:'installing'});start();await release;throw Object.assign(new Error(),{code:'E_DEVICE_TIMEOUT'});}};
 const workspaceApi={getExternalPipeline:()=>external,handle:async req=>{const {task}=storeRef.create({ownerId:req.ownerId,deviceId:req.deviceId,requestId:req.requestId,text:'安装',kind:'external_install',appId:'app-0123456789abcdef',sourceRef:{id:'project-1',repository:'https://example.com/a.git',commit:'a'.repeat(40),subPath:''}});return {taskId:task.taskId,appId:task.appId};}};
 const {client,socket,store}=setup(t,{provider:null,workspaceApi});storeRef=store;auth(socket);socket.receive('WORKSPACE',{version:1,requestId:'ext-uncertain',ownerId:'owner',deviceId:'device',op:'projects.install',args:{id:'project-1'}});
 await entered;const task=store.list('owner','device')[0];assert.equal(client.cancelRunning(task),false);assert.equal(task.artifact.installationPossible,true);finish();await flush();await flush();const failed=store.get(task.taskId,'owner','device');assert.equal(failed.state,'failed');assert.equal(failed.artifact.installationPossible,true);assert.throws(()=>store.requestResume(task.taskId,'owner','device'),{code:'E_TASK_NOT_RESUMABLE'});
});
test('verified installation remains successful when cleanup is pending and exposes only safe code',async t=>{
 let storeRef;const external={run:async()=>({bundleName:'com.harmonyfactory.app.a0123456789abcdef',versionCode:1000001,versionName:'1.0.1',cleanupPending:true,cleanupCode:'E_EXTERNAL_CLEANUP',privatePath:'must-not-leak'})};
 const workspaceApi={getExternalPipeline:()=>external,handle:async req=>{const {task}=storeRef.create({ownerId:req.ownerId,deviceId:req.deviceId,requestId:req.requestId,text:'安装',kind:'external_install',appId:'app-0123456789abcdef',sourceRef:{id:'project-1',repository:'https://example.com/a.git',commit:'a'.repeat(40),subPath:''}});return {taskId:task.taskId,appId:task.appId};}};
 const {socket,store}=setup(t,{provider:null,workspaceApi});storeRef=store;auth(socket);socket.receive('WORKSPACE',{version:1,requestId:'ext-cleanup',ownerId:'owner',deviceId:'device',op:'projects.install',args:{id:'project-1'}});await flush();await flush();
 const task=store.list('owner','device')[0];assert.equal(task.state,'succeeded');assert.equal(task.result.summary,'已安装，临时文件待清理。');assert.equal(task.result.cleanupCode,'E_EXTERNAL_CLEANUP');
 const frame=socket.lines.filter(line=>line.startsWith('TASK ')).map(line=>JSON.parse(line.slice(5))).find(value=>value.state==='succeeded');assert.equal(frame.cleanupPending,true);assert.equal(frame.cleanupCode,'E_EXTERNAL_CLEANUP');assert(!JSON.stringify(frame).includes('must-not-leak'));
});
test('download wait persists checkpoint and releases queue for chat',async t=>{const digest='a'.repeat(64),certHash='b'.repeat(64),pipeline={run:async(_task,{emit})=>{await emit({stage:'transferring',evidence:{artifactPath:'/tmp/signed.hap',workspace:'/tmp/job',sha256:digest,artifactBytes:7,checkpointVersion:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.0',certSha256:certHash,installationPossible:false}});throw Object.assign(Error(),{code:'E_PACKAGE_DOWNLOAD_PENDING'});}};const {socket,store}=setup(t,{pipeline});auth(socket);socket.enqueueBusiness({...req,requestId:'build-wait',kind:'create'});await flush();await flush();const first=store.findRequest('owner','device','build-wait');assert.equal(first.state,'waiting_download');assert.equal(first.artifact.installationPossible,false);socket.receive('CHAT',{...req,requestId:'other-chat'});await flush();await flush();assert.equal(store.findRequest('owner','device','other-chat').state,'succeeded');});

test('read timing is opt-in and does not alter legacy result payloads',async t=>{
 const {socket}=setup(t,{workspaceApi:{handle:async()=>({items:[]})}});auth(socket);
 for(const trace of [false,true]){socket.receive('WORKSPACE',{version:1,requestId:trace?'trace-read':'legacy-read',op:'apps.list',args:trace?{experienceTrace:true}:{},ownerId:'owner',deviceId:'device'});await flush();}
 const rows=socket.lines.filter(v=>v.startsWith('WORKSPACE_RESULT ')).map(v=>JSON.parse(v.slice(17)));
 assert.deepEqual(rows.find(v=>v.requestId==='legacy-read').data,{items:[]});
 const timing=rows.find(v=>v.requestId==='trace-read').data._experience;assert(timing.queueMs>=0);assert(timing.workMs>=0);assert.deepEqual(Object.keys(timing),['queueMs','workMs']);
});
