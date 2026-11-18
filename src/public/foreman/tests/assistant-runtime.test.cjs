'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {TaskStore}=require('../src/tasks');
const {ForemanClient}=require('../src/client');

const profile={version:2,host:'localhost',port:1234,serverName:'localhost',ca:'-----BEGIN CERTIFICATE-----\ntest',
  serverCertSha256:'a'.repeat(64),credentialId:'cred',token:'secret-token-fixture',ownerId:'owner',deviceId:'device',role:'foreman'};
function fixture(t,workspaceApi={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-scope-'));
  const store=new TaskStore(dir),client=new ForemanClient({profile,store,workspaceApi,provider:{name:'api'}});
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {store,client};
}
test('runtime includes only current owner/device task counts and excludes private data',t=>{
  const {store,client}=fixture(t,{assistantState:()=>({newAppSigningConfigured:true,secret:'secret-workspace-fixture'})});
  store.create({ownerId:'owner',deviceId:'device',requestId:'own',text:'own-secret-text',kind:'chat',sessionId:'s'});
  store.create({ownerId:'other',deviceId:'device',requestId:'foreign',text:'foreign-secret-text',kind:'chat',sessionId:'s'});
  store.create({ownerId:'owner',deviceId:'other',requestId:'device',text:'device-secret-text',kind:'chat',sessionId:'s'});
  const value=client.assistantRuntime();
  assert.equal(value.taskCounts.queued,1);assert.equal(value.newApplicationSigning,'configured');
  assert.equal(value.deviceStatus,'not_checked');assert.equal(value.installationStatus,'not_checked');
  assert(!JSON.stringify(value).includes('secret'));assert(!JSON.stringify(value).includes('foreign'));
});
test('unavailable optional signing state never blocks a runtime snapshot',t=>{
  const {client}=fixture(t,{assistantState(){throw Error('private diagnostic');}});
  const value=client.assistantRuntime();assert.equal(value.newApplicationSigning,'not_checked');
  assert(!JSON.stringify(value).includes('private diagnostic'));
});
test('unavailable task counts are reported unknown without blocking chat context',t=>{
  const {store,client}=fixture(t);
  store.list=()=>{throw Error('private task storage diagnostic');};
  const value=client.assistantRuntime();
  assert(value && (value.taskCounts==='not_checked'||value.taskCounts===null||value.taskCounts?.status==='not_checked'));
  assert(!JSON.stringify(value).includes('private task storage diagnostic'));
});
test('chat still completes when only runtime task-count lookup fails',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-fallback-'));
  const store=new TaskStore(dir);let prompt='';
  const client=new ForemanClient({profile,store,provider:{name:'api',call(value,done){prompt=value;done(null,'{"reply":"可继续讨论"}');}}});
  t.after(()=>{client.stopped=true;store.close();fs.rmSync(dir,{recursive:true,force:true});});
  client.authenticated=true;client.socket={destroyed:false,write(){return true;}};
  const task=store.create({ownerId:'owner',deviceId:'device',requestId:'chat',text:'讨论',kind:'chat',sessionId:'default'}).task;
  const original=store.list.bind(store);let calls=0;
  store.list=(...args)=>{calls++;if(calls===2)throw Error('private snapshot error');return original(...args);};
  await client.pump();
  assert.equal(store.get(task.taskId,'owner','device').state,'succeeded');
  assert(prompt.includes('"taskCounts":null'));assert(!prompt.includes('private snapshot error'));
});
