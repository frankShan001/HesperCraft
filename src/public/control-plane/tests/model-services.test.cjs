'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../src/store.cjs');
const {ModelServices}=require('../src/model-services.cjs');
const {createServer}=require('../src/server.cjs');
const input={name:'共享模型服务',protocol:'openai_compatible',baseUrl:'https://model.example/v1',models:['model-a','model-b'],apiKey:'fixture-private-key'};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'model-services-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new Store(dir),prepared=[],activated=[];const installed=new Set(['codebuddy','deepseek_harness']);const exec={modelDiscoveryExecutor:async()=>({models:input.models.map(id=>({id}))}),probeExecutor:async({toolId})=>({status:installed.has(toolId)?'installed_not_authorized':'absent',version:'1.2.3'}),profilePrepareExecutor:async({profile})=>{prepared.push({...profile});return {active:false,ready:false,profileId:profile.id,...profile,version:'1.2.3',snapshotSha256:'a'.repeat(64)};},profileExecutor:async({profile})=>{activated.push({...profile});return {active:true,ready:false,profileId:profile.id,toolId:profile.toolId,model:profile.model,credentialsRef:profile.credentialsRef,version:'1.2.3',snapshotSha256:'a'.repeat(64)};}};const service=new ModelServices(store,exec);return {dir,store,service,exec,prepared,activated,installed};}
test('one private key is shared by two CLI profiles without switching the official account',async t=>{
  const f=fixture(t),active={id:'account-codebuddy',toolId:'codebuddy',model:'default',credentialsRef:null};f.store.data.activeProfile=active;
  const {service:s}=await f.service.save(null,input);
  assert.equal(f.store.data.profiles.length,2);assert.equal(new Set(f.store.data.profiles.map(p=>p.credentialsRef)).size,1);assert.equal(fs.readdirSync(path.join(f.dir,'secrets')).length,1);assert.equal(f.store.data.activeProfile,active);assert.equal(f.activated.length,0);
  assert(!JSON.stringify(f.service.list()).includes(input.apiKey));assert(!JSON.stringify(f.service.list()).includes('credentialsRef'));
  assert.equal(new ModelServices(new Store(f.dir)).list().services[0].references.length,2);
});
test('rotation refreshes all references, preserves active profile and retains old credential revision',async t=>{
  const f=fixture(t);f.installed.delete('deepseek_harness');f.installed.add('qwen');const {service:s}=await f.service.save(null,input);const old=f.store.data.profiles.map(p=>({...p}));f.store.data.activeProfile={...old[0],version:'1.2.3',snapshotSha256:'b'.repeat(64)};
  const updated=await f.service.save(s.id,{...input,apiKey:'fixture-rotated',revision:1});assert.equal(updated.updatedReferences,2);assert.equal(f.activated.length,1);assert.equal(f.store.data.activeProfile.id,old[0].id);assert.equal(f.store.data.activeProfile.toolId,'codebuddy');assert.equal(new Set(f.store.data.profiles.map(p=>p.credentialsRef)).size,1);assert.notEqual(f.store.data.profiles[0].credentialsRef,old[0].credentialsRef);assert.equal(fs.readFileSync(path.join(f.dir,'secrets',old[0].credentialsRef),'utf8'),input.apiKey);
});
test('failed preparation rolls back references and leaves the active account intact',async t=>{
  const f=fixture(t),{service:s}=await f.service.save(null,input);const old=JSON.stringify(f.store.data.profiles);f.store.data.activeProfile={id:'account-codebuddy'};const revision=f.store.data.profiles[0].credentialsRef;
  f.exec.profilePrepareExecutor=async({profile})=>{if(profile.credentialsRef!==revision)throw Object.assign(Error(),{code:'E_LOCAL_VALIDATION_REQUIRED'});};
  await assert.rejects(f.service.save(s.id,{...input,apiKey:'fixture-new',revision:1}),{code:'E_LOCAL_VALIDATION_REQUIRED'});assert.equal(JSON.stringify(f.store.data.profiles),old);assert.equal(f.service.get(s.id).revision,1);assert.equal(f.store.data.activeProfile.id,'account-codebuddy');assert.equal(fs.readdirSync(path.join(f.dir,'secrets')).length,1);
});
test('incompatible CLI, stale edit and removal of a referenced service are rejected',async t=>{
  const f=fixture(t),{service:s}=await f.service.save(null,input);
  assert(f.store.data.profiles.every(p=>['codebuddy','deepseek_harness'].includes(p.toolId)));assert(f.store.data.profiles.every(p=>p.models.length===2));
  await assert.rejects(f.service.save(s.id,{...input,revision:0}),{code:'E_MODEL_SERVICE_REVISION'});
  assert.throws(()=>f.service.remove(s.id),{code:'E_MODEL_SERVICE_IN_USE'});
  f.store.data.activeProfile={...f.store.data.profiles[0]};await assert.rejects(f.service.save(s.id,{...input,models:['model-b'],revision:1}),{code:'E_MODEL_SERVICE_IN_USE'});
  await assert.rejects(f.service.save(null,{...input,baseUrl:'https://secret:password@model.example'}),{code:'E_MODEL_ENDPOINT'});
});
test('existing API profile is adopted by reference; CodeArts and official login remain independent',t=>{
  const f=fixture(t);f.store.data.profiles=[{id:'provider-qwen',toolId:'qwen',model:'model-a',credentialsRef:'old-key',endpoint:'https://model.example/v1'}, {id:'provider-codearts',toolId:'codearts',model:'model-a',credentialsRef:'codearts-key'}, {id:'account-codebuddy',toolId:'codebuddy',model:'default',credentialsRef:null}];
  const before=JSON.stringify(f.store.data.profiles);new ModelServices(f.store);assert.equal(JSON.stringify(f.store.data.profiles),before);assert.equal(f.service.list().services.length,1);assert.equal(f.service.get(f.service.list().services[0].id).credentialsRef,'old-key');new ModelServices(f.store);assert.equal(f.service.list().services.length,1);
});
test('model services API requires private owner session and blocks concurrent configuration',async t=>{
  const f=fixture(t),origin='http://127.0.0.1',app=createServer({stateDir:f.dir,origin,token:'fixture-owner-password-long-enough'}, {store:f.store,...f.exec});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));await new Promise(r=>app.mobileServer.listen(0,'127.0.0.1',r));t.after(()=>{app.server.close();app.mobileServer.close();});
  const login=app.auth.login('fixture-owner-password-long-enough'),headers={'x-node-session':login.sessionToken,'x-csrf-token':login.csrf,origin,'content-type':'application/json'};
  const url='http://127.0.0.1:'+app.server.address().port+'/console/api/v1/model-services';
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(input)});assert.equal(response.status,201);assert(!JSON.stringify(await response.json()).includes(input.apiKey));
  const grant=app.auth.issue(['read','manage'],1);assert.equal((await fetch(url,{headers:{authorization:'Bearer '+grant.token}})).status,403);
  const denied=await new Promise((resolve,reject)=>{require('node:http').get({host:'127.0.0.1',port:app.mobileServer.address().port,path:'/console/api/v1/model-services',headers:{host:'127.0.0.1',authorization:'Bearer '+grant.token}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode));}).on('error',reject);});assert.equal(denied,404);
  app.store.data.jobs.push({state:'queued'});assert.equal((await fetch(url,{method:'POST',headers,body:JSON.stringify(input)})).status,409);
});

test('a newly installed compatible CLI is linked automatically and repeated reconciliation is idempotent',async t=>{
 const f=fixture(t),{service:s}=await f.service.save(null,input);assert.equal(f.store.data.profiles.length,2);const active={id:'account-codebuddy'};f.store.data.activeProfile=active;f.installed.add('qwen');await f.service.reconcile(null,'qwen');assert.equal(f.store.data.profiles.length,3);const calls=f.prepared.length;await f.service.reconcile();assert.equal(f.store.data.profiles.length,3);assert.equal(f.prepared.length,calls);assert.equal(f.store.data.activeProfile,active);assert.equal(f.service.get(s.id).associations.qwen.state,'linked');
});

test('unready tools remain pending without losing the saved service or activating an account',async t=>{
 const f=fixture(t);f.exec.profilePrepareExecutor=async()=>{throw Object.assign(Error(),{code:'E_LOCAL_VALIDATION_REQUIRED'});};const {service:s}=await f.service.save(null,input);assert.equal(s.associations.codebuddy.state,'pending');assert.equal(s.associations.qwen.state,'not_installed');assert.equal(f.store.data.profiles.length,0);assert.equal(f.activated.length,0);
});

test('editing scans reuse the stored key only for the same service endpoint and do not persist scan input',async t=>{
 const f=fixture(t),{service:s}=await f.service.save(null,input);let calls=0;f.exec.modelDiscoveryExecutor=async v=>{calls++;assert.equal(v.apiKey,input.apiKey);return {models:[{id:'model-a'}]};};
 await f.service.discover({serviceId:s.id,revision:1,protocol:s.protocol,baseUrl:s.baseUrl});assert.equal(calls,1);
 await assert.rejects(f.service.discover({serviceId:s.id,revision:1,protocol:s.protocol,baseUrl:'https://other.example/v1'}),{code:'E_CREDENTIALS_REQUIRED'});assert.equal(calls,1);assert.equal(f.service.get(s.id).revision,1);
});


test('catalog metadata persists through restart; a failed refresh preserves the last catalog and selection',async t=>{
 const f=fixture(t);f.exec.modelDiscoveryExecutor=async()=>({models:[{id:'model-a',contextWindow:1048576,multimodal:true,inputModalities:['text','image'],outputModalities:['text']},{id:'model-b',multimodal:null}]});const {service:s}=await f.service.save(null,input);const before=JSON.stringify(f.store.data.profiles);assert.equal(s.modelCatalog.models[0].contextWindow,1048576);assert.equal(s.modelCatalog.models[0].multimodal,true);
 const oldCatalog=JSON.stringify(s.modelCatalog);f.exec.modelDiscoveryExecutor=async()=>{throw Object.assign(Error(),{code:'E_MODEL_DISCOVERY_NETWORK'});};const retry=await f.service.check(s.id);assert.equal(retry.validation.state,'failed');assert.equal(JSON.stringify(f.service.get(s.id).modelCatalog),oldCatalog);assert.equal(JSON.stringify(f.store.data.profiles),before);
 const reloaded=new ModelServices(new Store(f.dir)).list().services[0];assert.equal(reloaded.modelCatalog.models.length,2);assert(!JSON.stringify(reloaded).includes(input.apiKey));
});


test('CodeArts links a shared service without activating it',async t=>{
 const f=fixture(t);f.installed.add('codearts');const active={id:'account-codebuddy'};f.store.data.activeProfile=active;const {service:s}=await f.service.save(null,input);assert.equal(s.associations.codearts.state,'linked');assert(s.compatibleTools.includes('codearts'));assert(f.store.data.profiles.some(p=>p.toolId==='codearts'));assert.equal(f.store.data.activeProfile,active);assert.equal(f.activated.length,0);
});
