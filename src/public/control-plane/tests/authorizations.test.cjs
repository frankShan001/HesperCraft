const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../src/store.cjs');
const {Authorizations}=require('../src/authorizations.cjs');
const later=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
test('official authorization starts once and returns only the CLI-generated official URL',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-auth-'));try{
  const store=new Store(dir);let started=0;
  const manager=new Authorizations(store,async(op,payload)=>{
   if(op==='start'){started++;return {id:payload.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://copilot.tencent.com/auth?state=unit-only'};}
   return {id:payload.id,toolId:'codebuddy',state:'authorized'};
  });
  const first=manager.start('codebuddy');assert.equal(manager.start('codebuddy').id,first.id);
  assert.equal(first.state,'starting');assert.equal(first.authorizationUrl,undefined);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(started,1);
  const record=manager.find(first.id);assert.equal(record.authorizationUrl,'https://copilot.tencent.com/auth?state=unit-only');
  const done=await manager.status(first.id);assert.equal(done.state,'authorized');assert.equal(done.authorizationUrl,undefined);assert.equal(done.password,undefined);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('an arbitrary authorization host is rejected instead of producing a QR target',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-auth-host-'));try{
  const manager=new Authorizations(new Store(dir),async(_op,p)=>({id:p.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://attacker.invalid/login'}));
  const first=manager.start('codebuddy');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(manager.find(first.id).state,'failed');assert.equal(manager.find(first.id).authorizationUrl,undefined);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('a restarted manager retains the helper ID and tolerates an early missing helper state',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-auth-restart-'));try{
  const started=deferred();
  const firstManager=new Authorizations(new Store(dir),async()=>started.promise);
  const first=firstManager.start('codebuddy');
  assert.equal(firstManager.find(first.id).rootId,first.id);
  await later();
  const calls=[];
  const restarted=new Authorizations(new Store(dir),async(op,p)=>{
   calls.push({op,p});throw Object.assign(Error(),{code:'E_AUTH_NOT_FOUND'});
  });
  assert.equal(restarted.busy(),true);
  assert.equal((await restarted.status(first.id)).state,'starting');
  assert.deepEqual(calls,[{op:'status',p:{id:first.id}}]);
  started.resolve({id:first.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://copilot.tencent.com/auth?state=late'});
  await later();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('cancel waits for a running start and late callbacks cannot restore the session',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-auth-cancel-'));try{
  const started=deferred(),calls=[];
  const manager=new Authorizations(new Store(dir),async(op,p)=>{
   calls.push(op);
   if(op==='start')return started.promise;
   if(op==='cancel')return {id:p.id,toolId:'codebuddy',state:'cancelled'};
   throw Error('status raced with start');
  });
  const first=manager.start('codebuddy');await later();
  assert.equal(manager.busy(),true);
  assert.equal((await manager.status(first.id)).state,'starting');
  assert.deepEqual(calls,['start']);
  const cancelled=manager.cancel(first.id);
  assert.deepEqual(calls,['start']);
  started.resolve({id:first.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://copilot.tencent.com/auth?state=late'});
  assert.equal((await cancelled).state,'cancelled');
  manager.accept(manager.find(first.id),{id:first.id,toolId:'codebuddy',state:'authorized'});
  assert.equal(manager.find(first.id).state,'cancelled');
  assert.equal(manager.busy(),false);
  assert.deepEqual(calls,['start','cancel']);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('status and cancel serialize; an authorized session cannot be cancelled',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-auth-order-'));try{
  const polled=deferred(),calls=[];
  const manager=new Authorizations(new Store(dir),async(op,p)=>{
   calls.push(op);
   if(op==='start')return {id:p.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://copilot.tencent.com/auth?state=order'};
   if(op==='status')return polled.promise;
   return {id:p.id,toolId:'codebuddy',state:'cancelled'};
  });
  const first=manager.start('codebuddy');await later();
  const status=manager.status(first.id);await later();
  const cancel=manager.cancel(first.id);
  assert.deepEqual(calls,['start','status']);
  polled.resolve({id:first.id,toolId:'codebuddy',state:'authorized'});
  assert.equal((await status).state,'authorized');
  await assert.rejects(cancel,{code:'E_AUTH_ALREADY_COMPLETE'});
  assert.deepEqual(calls,['start','status']);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('expired sessions ignore a late start, and mismatched helper IDs fail closed',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-auth-terminal-'));try{
  const started=deferred();
  const manager=new Authorizations(new Store(dir),async()=>started.promise);
  const first=manager.start('codebuddy');await later();
  manager.find(first.id).expiresAt=new Date(Date.now()-1).toISOString();
  assert.equal((await manager.status(first.id)).state,'expired');
  started.resolve({id:first.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://copilot.tencent.com/auth?state=late'});
  await later();assert.equal(manager.find(first.id).state,'expired');
  const second=manager.start('codebuddy');await later();
  assert.equal(manager.find(second.id).state,'failed');
  assert.equal(manager.find(second.id).error.code,'E_AUTH_PROTOCOL');
  // A direct mismatched status result is always rejected before state change.
  assert.throws(()=>manager.accept(manager.find(second.id),{id:'bad',toolId:'codebuddy',state:'authorized'}),{code:'E_AUTH_PROTOCOL'});
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
