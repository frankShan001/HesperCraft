'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {EventEmitter} = require('node:events');
const {TaskStore} = require('../src/tasks');
const {ForemanClient} = require('../src/client');
const {createDeviceGate} = require('../src/device-gate');
const {createWorkspaceApi} = require('../src/workspace-api');

const root = path.resolve(__dirname, '../../../..');
const sha = 'a'.repeat(64);
const bundleName = 'com.harmonyfactory.courier.firstconnect';
const version = '1.12.1', versionCode = 1000027;
const cert = Buffer.from('device gate certificate');
const profile = {version:2,host:'localhost',port:1234,serverName:'localhost',ca:'-----BEGIN CERTIFICATE-----\ntest',
  serverCertSha256:crypto.createHash('sha256').update(cert).digest('hex'),credentialId:'cred',
  token:'test-secret-never-log',ownerId:'owner',deviceId:'device',role:'foreman'};
function fixture(t) {
  fs.mkdirSync(path.join(root,'local'), {recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'local','foreman-device-gate-'));
  const manifest=path.join(dir,'manifest.json'), receipt=path.join(dir,'receipt.json');
  const env={COURIER_UPDATE_MANIFEST:manifest,COURIER_UPDATE_RECEIPT:receipt};
  const store=new TaskStore(path.join(dir,'jobs'));
  fs.writeFileSync(manifest,JSON.stringify({sha256:sha,version,versionCode,bundleName}));
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,manifest,receipt,env,store};
}
const write = (file,value) => fs.writeFileSync(file,JSON.stringify({bundleName, ...(value.status === 'verified' && value.version === 1 ? {actualApplicationInfo:{bundleName,versionName:version,versionCode}} : {}), ...value}));
const request = (op,requestId='req') => ({version:1,op,requestId,ownerId:'owner',deviceId:'device',args:{}});
const taskRequest = (requestId,kind='create') => ({ownerId:'owner',deviceId:'device',requestId,text:'test',kind,
  ...(kind==='chat'?{sessionId:'default'}:{appId:'approved'})});
const tick = () => new Promise(resolve=>setImmediate(resolve));
class Socket extends EventEmitter {
  constructor(){super();this.authorized=true;this.destroyed=false;this.lines=[];}
  getPeerCertificate(){return {raw:cert};}
  write(s){this.lines.push(s.trim());}
  destroy(){this.destroyed=true;this.emit('close');}
  receive(type,value){this.emit('data',Buffer.from(type+' '+JSON.stringify(value)+'\n'));}
}
function auth(socket){socket.emit('secureConnect');socket.receive('AUTH_OK',{version:2,role:'foreman',ownerId:'owner',deviceId:'device'});}
test('Courier update receipts stay independent while the original receipt path is retained',t=>{
 const f=fixture(t),devices=require('../src/device-context'),gate=createDeviceGate({store:f.store,profile,env:f.env});
 assert.equal(gate.receiptPath,f.receipt);const second=devices.run('second',()=>gate.receiptPath);assert.notEqual(second,f.receipt);
 write(second+'.state',{status:'dispatching',sha256:sha});assert.equal(devices.run('second',()=>gate.phase()),'pending');assert.equal(gate.phase(),'available');assert.equal(fs.existsSync(f.receipt+'.state'),false);
});

test('upgrade excludes queued device work, while check remains available',async t=>{
  const f=fixture(t), queued=f.store.create(taskRequest('queued')).task;
  let calls=0;
  const api=createWorkspaceApi({store:f.store,profile,env:f.env,sessionService:{handle(){}},
    configLoader:()=>({devEcoHome:'C:/DevEco'}),command:async()=>{calls++;return {stdout:JSON.stringify({ok:true,data:{status:'available'}})};}});
  await assert.rejects(api.handle(request('courier.upgrade')),{code:'E_DEVICE_BUSY'});
  assert.equal(calls,0);
  assert.deepEqual(await api.handle(request('courier.check')),{status:'available'});
  f.store.cancelQueued(queued.taskId,'owner','device');
  assert.deepEqual(await api.handle(request('courier.upgrade')),{status:'available'});
});

test('active HDC command rejects another command and new tasks; chat remains usable',async t=>{
  const f=fixture(t), socket=new Socket();
  let release, entered;
  const called=new Promise(resolve=>entered=resolve);
  const hold=new Promise(resolve=>release=resolve);
  const api=createWorkspaceApi({store:f.store,profile,env:f.env,sessionService:{handle(){}},
    configLoader:()=>({devEcoHome:'C:/DevEco'}),command:async()=>{entered();await hold;return {stdout:JSON.stringify({ok:true,data:{status:'dispatched'}})};}});
  const client=new ForemanClient({profile,store:f.store,workspaceApi:api,provider:{name:'cli',call:(_text,cb)=>cb(null,'聊天可用')},
    pipeline:{async run(){throw Error('must not run');}},connect:()=>socket});
  t.after(()=>client.stop()); client.start();auth(socket);
  const update=api.handle(request('courier.upgrade'));
  await called;
  await assert.rejects(api.handle(request('courier.verify','verify')),{code:'E_DEVICE_BUSY'});
  await assert.rejects(api.handle(request('courier.status','status')),{code:'E_DEVICE_BUSY'});
  assert.throws(()=>api.assertTaskAdmission({kind:'create',appId:'approved'}),{code:'E_DEVICE_BUSY'});
  socket.receive('CHAT',{version:2,...taskRequest('chat','chat')});
  await tick();await tick();
  assert.equal(f.store.list('owner','device').find(x=>x.requestId==='device'),undefined);
  assert.equal(f.store.list('owner','device').find(x=>x.requestId==='chat').state,'succeeded');
  release();await update;
});

test('persisted pending survives gate recreation, keeps queued device task, and lets chat pass',async t=>{
  const f=fixture(t);
  write(f.receipt+'.state',{status:'dispatched',sha256:sha});
  write(f.receipt,{version:1,status:'verification_pending',sha256:sha,versionName:version,versionCode});
  const gate=createDeviceGate({store:f.store,profile,env:f.env});
  assert.equal(gate.phase(),'pending');
  assert.throws(()=>gate.assertTaskAdmission({kind:'create'}),{code:'E_DEVICE_BUSY'});
  const queued=f.store.create(taskRequest('queued')).task;
  const chat=f.store.create(taskRequest('chat','chat')).task;
  const socket=new Socket();let runs=0;
  const api=createWorkspaceApi({store:f.store,profile,env:f.env,sessionService:{handle(){}},
    configLoader:()=>({devEcoHome:'C:/DevEco'}),command:async()=>({stdout:JSON.stringify({ok:true,data:{status:'verification_pending'}})})});
  const client=new ForemanClient({profile,store:f.store,workspaceApi:api,provider:{name:'cli',call:(_text,cb)=>cb(null,'可继续聊天')},
    pipeline:{async run(){runs++;}},connect:()=>socket});
  t.after(()=>client.stop());client.start();auth(socket);await tick();await tick();
  assert.equal(f.store.get(queued.taskId,'owner','device').state,'queued');
  assert.equal(f.store.get(chat.taskId,'owner','device').state,'succeeded');
  assert.equal(runs,0);
  assert.equal(createDeviceGate({store:f.store,profile,env:f.env}).phase(),'pending');
  await assert.rejects(api.handle(request('courier.upgrade')),{code:'E_DEVICE_BUSY'});
  assert.deepEqual(await api.handle(request('courier.status')),{status:'verification_pending'});
  write(f.receipt,{version:1,status:'verified',sha256:sha,versionName:version,versionCode});
  await api.handle(request('courier.status','resolved'));await tick();await tick();
  assert.equal(runs,1);
  assert.equal(f.store.get(queued.taskId,'owner','device').state,'succeeded');
});

test('failed and verified receipt release only with matching manifest hash; malformed paths and states fail closed',t=>{
  const f=fixture(t), state=f.receipt+'.state';
  let gate=createDeviceGate({store:f.store,profile,env:f.env});
  assert.equal(gate.phase(),'available');
  write(state,{status:'dispatched',sha256:sha});
  assert.equal(gate.phase(),'pending');
  write(f.receipt,{version:1,status:'failed',sha256:sha,versionName:version,versionCode});
  assert.equal(createDeviceGate({store:f.store,profile,env:f.env}).phase(),'failed');
  write(f.receipt,{version:1,status:'verified',sha256:sha,versionName:version,versionCode});
  assert.equal(gate.phase(),'verified');
  write(f.receipt,{version:1,status:'verified',sha256:sha,versionName:version,versionCode:versionCode+1});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  write(f.receipt,{version:1,status:'verified',sha256:'b'.repeat(64),versionName:version,versionCode});
  assert.throws(()=>gate.assertTaskAdmission({kind:'create'}),{code:'E_UPDATE_STATE'});
  write(f.receipt,{version:1,status:'unknown',sha256:sha,versionName:version,versionCode});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  write(state,{status:'verified',sha256:'b'.repeat(64)});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  write(state,{status:'mystery',sha256:sha});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  fs.unlinkSync(state);fs.unlinkSync(f.receipt);
  const link=path.join(f.dir,'alias');fs.symlinkSync(f.dir,link,'junction');
  assert.throws(()=>createDeviceGate({store:f.store,profile,env:{...f.env,COURIER_UPDATE_RECEIPT:path.join(link,'receipt.json')}}),{code:'E_UPDATE_STATE'});
  assert.throws(()=>createDeviceGate({store:f.store,profile,env:{...f.env,COURIER_UPDATE_RECEIPT:path.join(root,'src','receipt.json')}}),{code:'E_UPDATE_STATE'});
  write(state,{status:'available',sha256:sha});fs.writeFileSync(f.receipt,Buffer.alloc(1024*1024+1));
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
});

test('rejects mismatched bundle in state, receipt and verified device identity', t => {
  const f=fixture(t), gate=createDeviceGate({store:f.store,profile,env:f.env});
  write(f.receipt+'.state',{status:'dispatched',sha256:sha,bundleName:'com.example.courier'});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  write(f.receipt+'.state',{status:'dispatched',sha256:sha});
  write(f.receipt,{version:1,status:'verified',sha256:sha,versionName:version,versionCode,bundleName:'com.example.courier'});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  write(f.receipt,{version:1,status:'verified',sha256:sha,versionName:version,versionCode,actualApplicationInfo:{bundleName:'com.example.courier',versionName:version,versionCode}});
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
  write(f.receipt,{version:1,status:'verified',sha256:sha,versionName:version,versionCode});
  assert.equal(gate.phase(),'verified');
  fs.writeFileSync(f.manifest,JSON.stringify({sha256:sha,version,versionCode}));
  assert.throws(()=>gate.phase(),{code:'E_UPDATE_STATE'});
});

test('running device task excludes status and verify; pending state excludes both resume paths',async t=>{
  const f=fixture(t), running=f.store.create(taskRequest('running')).task;
  f.store.transition(running.taskId,{state:'running',stage:'installing'});
  let calls=0;
  const api=createWorkspaceApi({store:f.store,profile,env:f.env,sessionService:{handle(){calls++;return {}; }},
    configLoader:()=>({devEcoHome:'C:/DevEco'}),command:async()=>{calls++;return {stdout:JSON.stringify({ok:true,data:{}})};}});
  await assert.rejects(api.handle(request('courier.status')),{code:'E_DEVICE_BUSY'});
  await assert.rejects(api.handle(request('courier.verify')),{code:'E_DEVICE_BUSY'});
  assert.equal(calls,0);
  f.store.transition(running.taskId,{state:'failed',stage:'failed'});
  write(f.receipt+'.state',{status:'dispatching',sha256:sha});
  await assert.rejects(api.handle(request('tasks.resume')),{code:'E_DEVICE_BUSY'});
  assert.equal(calls,0);
  const gate=createDeviceGate({store:f.store,profile,env:f.env});
  assert.throws(()=>gate.assertTaskAdmission({kind:'external_install'}),{code:'E_DEVICE_BUSY'});
  const socket=new Socket();
  const client=new ForemanClient({profile,store:f.store,workspaceApi:api,provider:{name:'echo',call:(_text,cb)=>cb(null,'ok')},connect:()=>socket});
  t.after(()=>client.stop());client.start();auth(socket);
  socket.receive('RESUME',{version:1,taskId:running.taskId,ownerId:'owner',deviceId:'device'});
  assert(socket.lines.some(line=>line.startsWith('ACTION_ERROR ')&&line.includes('E_DEVICE_BUSY')));
});

test('external install rechecks after awaited application creation before writing task',async t=>{
  const f=fixture(t), commit='c'.repeat(40);
  let enter,release;
  const entered=new Promise(resolve=>enter=resolve), held=new Promise(resolve=>release=resolve);
  const checks={version:1,commit,issues:[],facts:{bundleName:null,bundleType:'app',versionCode:null,permissions:[],license:null},
    evidence:[],scope:{complete:true,scannedFiles:0,scannedBytes:0,manifestSha256:'f'.repeat(64),
      excludedDirectories:[],unscanned:[],reviewStatus:'unreviewed'}};
  const project={id:'project-1',repository:'https://example.com/project.git',commit,subPath:'',name:'Example',inspection:{commit,checks}};
  const api=createWorkspaceApi({store:f.store,profile,env:{...f.env,HARMONY_EXTERNAL_INSTALL_ENABLED:'1'},
    sessionService:{},externalPipeline:{ready:true,run(){}},configLoader:()=>({devEcoHome:'C:/DevEco'}),
    catalogFactory:()=>({handle:async()=>project}),registryFactory:()=>({async create(){enter();await held;return {appId:'app-1234567890abcdef'};}})});
  const pending=api.handle({...request('projects.install'),args:{id:project.id}});
  await entered;
  write(f.receipt+'.state',{status:'dispatching',sha256:sha});
  release();
  await assert.rejects(pending,{code:'E_DEVICE_BUSY'});
  assert.equal(f.store.list('owner','device').length,0);
});

test('official release discovery uses the base, resolves annotated tags and distinguishes network failures',async()=>{
  const {officialUpdates}=require('../src/official-updates');
  const sha='a'.repeat(40), newer='b'.repeat(40);
  const raw=sha+' refs/tags/v2.3.0\n'+sha+' refs/tags/v2.3.10\n'+newer+' refs/tags/v2.3.10^{}\n'+sha+' refs/tags/v2.3.0.99';
  let calls=0;
  const check=officialUpdates(async()=>{calls++;return raw;});
  const [fork,plain]=await Promise.all([check('2.3.0.99',sha),check('2.3.10')]);
  assert.equal(fork.officialStatus,'newer');assert.equal(fork.officialCommit,newer);assert.equal(plain.officialStatus,'current');
  assert.equal((await check('2.3.0.99',newer)).officialStatus,'unknown');
  assert.equal((await check('3.0.0')).officialStatus,'unknown');assert.equal(calls,1);
  assert.equal((await officialUpdates(async()=>'')('2.3.0')).officialStatus,'unpublished');
  assert.equal((await officialUpdates(async()=>{throw Error();})('2.3.0')).officialStatus,'unavailable');
});
