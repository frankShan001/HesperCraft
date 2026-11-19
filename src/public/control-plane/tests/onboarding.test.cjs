'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {spawnSync}=require('node:child_process');
const {Store}=require('../src/store.cjs');
const {DeviceRequests}=require('../src/device-requests.cjs');
const {connection,summary}=require('../src/onboarding.cjs');
const {enroll}=require('../scripts/relay-enrollment.cjs');
const {createServer}=require('../src/server.cjs');
let pairing,ca;
before(()=>{
  pairing=fs.mkdtempSync(path.join(os.tmpdir(),'onboarding-public-ca-'));
  const result=spawnSync(process.env.PYTHON||(process.platform==='win32'?'py':'python3'),
    [path.resolve(__dirname,'../../relay/scripts/pairing.py'),'init','--directory',path.join(pairing,'pair'),'--host','node.example'],{encoding:'utf8'});
  assert.equal(result.status,0,'isolated pairing fixture requires the documented Python cryptography dependency');
  ca=fs.readFileSync(path.join(pairing,'pair/ca.pem'),'utf8');
});
after(()=>fs.rmSync(pairing,{recursive:true,force:true}));
function config(){return {origin:'https://node.example',browserOrigin:'https://node.example:9443',
  nodeConnection:{name:'My factory',relay:{host:'node.example',port:9100,serverName:'harmony-factory.local',caPem:ca,certSha256:'a'.repeat(64)}}};}
function temporary(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-onboarding-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function device(t,executor){
  const store=new Store(temporary(t));const keys=crypto.generateKeyPairSync('rsa',{modulusLength:3072});
  const devices=new DeviceRequests(store,'https://node.example',executor);
  const input={publicKeyPem:keys.publicKey.export({type:'spki',format:'pem'}),deviceLabel:'Test phone',clientNonce:'c'.repeat(64),relayPairing:true};
  const created=devices.create(input,'test-peer');
  return {store,keys,devices,created,input,claim:{requestId:created.requestId,claimToken:created.claimToken}};
}
function request(server,route,options={}) {
  return new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/console/api/v1'+route,
      method:options.method||'GET',headers:options.headers||{}},res=>{let text='';res.setEncoding('utf8');res.on('data',v=>text+=v);res.on('end',()=>resolve({status:res.statusCode,text,json:()=>JSON.parse(text)}));});
    req.on('error',reject);req.end(options.body);
  });
}
test('descriptor hash pins exact bytes, carries only public trust, and rejects insecure origins',()=>{
  const c=config(),id=crypto.randomUUID(),first=connection(c,id),second=connection(c,id);
  assert.deepEqual(first.bytes,second.bytes);
  assert.equal(first.sha256,crypto.createHash('sha256').update(first.bytes).digest('hex'));
  const url=new URL(first.qrValue);assert.equal(url.searchParams.get('descriptor'),first.descriptorUrl);
  assert.equal(url.searchParams.get('sha256'),first.sha256);
  assert.equal(first.descriptor.nodeId,id);assert(!first.bytes.includes(Buffer.from('PRIVATE KEY')));
  assert.throws(()=>connection({...c,origin:'http://node.example'},id),{code:'E_NODE_HTTPS_REQUIRED'});
  assert.throws(()=>connection({...c,nodeConnection:{...c.nodeConnection,relay:{...c.nodeConnection.relay,certSha256:'bad'}}},id),{code:'E_NODE_CONNECTION_INVALID'});
  assert.throws(()=>connection({...c,origin:'https://[::1]'},id),{code:'E_NODE_CONNECTION_INVALID'});
  assert.throws(()=>connection({...c,nodeConnection:{...c.nodeConnection,relay:{...c.nodeConnection.relay,host:'::1'}}},id),{code:'E_NODE_CONNECTION_INVALID'});
});
test('descriptor mobile endpoint is public, QR management is private, and Host checks remain enforced',async t=>{
  const c=config(),app=createServer({...c,stateDir:temporary(t),token:'t'.repeat(43)});
  await Promise.all([app.server,app.mobileServer].map(s=>new Promise(r=>s.listen(0,'127.0.0.1',r))));
  t.after(()=>Promise.all([app.server,app.mobileServer].map(s=>new Promise(r=>s.close(r)))));
  const publicResponse=await request(app.mobileServer,'/onboarding/descriptor',{headers:{host:'node.example'}});
  assert.equal(publicResponse.status,200);
  assert.equal(crypto.createHash('sha256').update(publicResponse.text).digest('hex'),connection(c,app.store.data.nodeId).sha256);
  assert.equal((await request(app.mobileServer,'/onboarding/connection',{headers:{host:'node.example'}})).status,404);
  assert.equal((await request(app.mobileServer,'/onboarding/descriptor',{headers:{host:'wrong.example'}})).status,403);
  assert.equal((await request(app.mobileServer,'/onboarding/descriptor',{headers:{host:'node.example','x-node-session':'x'}})).status,403);
});
test('only a private owner can prepare phone installation and obtain its one-time HTTPS invitation',async t=>{
  const c=config(), calls=[],token='t'.repeat(43);
  const invite={state:'issued',url:c.origin+'/first-connect/#token='+'a'.repeat(43),expiresAt:Math.floor(Date.now()/1000)+3600};
  const app=createServer({...c,stateDir:temporary(t),token},{phoneInstallExecutor:async(action,{descriptor})=>{
    calls.push(action);assert.equal(descriptor.apiBase,c.origin+'/console/api/v1');
    return action==='issue'?invite:{state:action==='start'?'preparing':'available'};
  }});
  await Promise.all([app.server,app.mobileServer].map(s=>new Promise(r=>s.listen(0,'127.0.0.1',r))));
  t.after(()=>Promise.all([app.server,app.mobileServer].map(s=>new Promise(r=>s.close(r)))));
  const base='/onboarding/phone-install', headers={host:'node.example:9443',origin:c.browserOrigin,'content-type':'application/json'};
  const post=(route,body,extra={})=>request(app.server,route,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  assert.equal((await post(base+'/invitation',{})).status,401);
  const session=(await post('/session',{token})).json();
  headers['x-node-session']=session.sessionToken;
  assert.equal((await post(base+'/invitation',{})).status,401);
  headers['x-csrf-token']=session.csrf;
  assert.equal((await request(app.mobileServer,base,{headers:{host:'node.example'}})).status,404);
  assert.equal((await request(app.server,base,{headers})).json().state,'available');
  assert.equal((await post(base,{url:'https://elsewhere.invalid'})).status,400);
  assert.equal((await post(base,{})).json().state,'preparing');
  assert.deepEqual((await post(base+'/invitation',{})).json(),invite);
  invite.url='https://elsewhere.invalid/first-connect/#token='+'a'.repeat(43);
  assert.equal((await post(base+'/invitation',{})).status,503);
  assert.deepEqual(calls,['status','start','issue','issue']);
});

test('guide rejects jumping or finishing with missing prerequisites, including old saved positions',async t=>{
  const c=config(),token='t'.repeat(43);
  let verified=false;
  const app=createServer({...c,stateDir:temporary(t),token},{
    statusExecutor:()=>({services:{relay:{state:'active'},foreman:{state:'active'}},build:{configured:true}}),
    agcExecutor:()=>({configured:true,projectSelected:true,state:verified?'ready':'configured_unchecked'})
  });
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>app.server.close(r)));
  const headers={host:'node.example:9443',origin:c.browserOrigin,'content-type':'application/json'};
  const login=await request(app.server,'/session',{headers,method:'POST',body:JSON.stringify({token})});
  headers['x-node-session']=login.json().sessionToken;headers['x-csrf-token']=login.json().csrf;
  const get=async()=>(await request(app.server,'/onboarding/guide',{headers})).json();
  const select=(step,extra={})=>request(app.server,'/onboarding/guide',{method:'PUT',headers,body:JSON.stringify({step,...extra})});
  app.store.data.guideStep='first-app';
  const progress=await get();
  assert.equal(progress.guideStep,'signing');
  assert.deepEqual(progress.steps.map(s=>s.allowed),[true,true,false,false,false,false]);
  for(const step of ['ai','push','first-app',null])assert.equal((await select(step)).status,409);
  assert.equal((await select('first-app',{skipPush:true})).status,409);
  assert.equal((await select('node')).status,200);
  verified=true;
  assert.equal((await select('ai')).status,200);
  verified=false;
  assert.equal((await get()).guideStep,'signing');
  assert.equal((await select('phone')).status,409);
  assert.equal(app.store.data.guidePushSkipped,undefined);
});

test('owner approval gates independent encrypted Relay claim; lost responses and restart preserve same envelope',async t=>{
  const journal=temporary(t);let calls=0,mutation;
  let f;
  const executor=async input=>{calls++;return enroll({relayEnrollment:{nodeId:f.store.data.nodeId,directory:'/opt/harmony-factory/relay/private',ownerId:'test-owner',deviceId:'test-device',journalDir:journal}},
    {op:'relay.enroll',...input},{securePath(){},mutate(_c,v){mutation=v;}});};
  f=device(t,executor);
  assert.deepEqual(await f.devices.relayClaim(f.claim,'test-peer'),{state:'pending'});assert.equal(calls,0);
  f.devices.approve(f.created.requestId);
  const [first,second]=await Promise.all([f.devices.relayClaim(f.claim,'test-peer'),f.devices.relayClaim(f.claim,'test-peer')]);
  assert.deepEqual(first,second);assert.equal(calls,1);
  const encrypted=first.envelope,aes=crypto.privateDecrypt({key:f.keys.privateKey,oaepHash:'sha256'},Buffer.from(encrypted.keyCiphertext,'base64'));
  const decipher=crypto.createDecipheriv('aes-256-gcm',aes,Buffer.from(encrypted.iv,'base64'));decipher.setAuthTag(Buffer.from(encrypted.tag,'base64'));
  const clear=JSON.parse(Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext,'base64')),decipher.final()]));
  assert.equal(clear.nodeId,f.store.data.nodeId);assert.equal(clear.requestId,f.claim.requestId);assert.equal(clear.fingerprint,f.created.fingerprint);
  assert.equal(clear.credential.role,'courier');assert.equal(mutation.hash,crypto.createHash('sha256').update(clear.credential.token).digest('hex'));
  assert(!fs.readFileSync(f.store.file,'utf8').includes(clear.credential.token));
  const restarted=new DeviceRequests(new Store(f.store.dir),'https://node.example',executor);
  assert.deepEqual(await restarted.relayClaim(f.claim,'test-peer'),first);assert.equal(calls,1);
});
test('management-only requests and wrong claim token cannot mint Relay credentials',async t=>{
  let calls=0;const f=device(t,async()=>{calls++;});
  await assert.rejects(f.devices.relayClaim({...f.claim,claimToken:'bad'},'test-peer'),{code:'E_CLAIM'});
  const legacy=f.devices.create({...f.input,relayPairing:false},'test-peer');f.devices.approve(legacy.requestId);
  await assert.rejects(f.devices.relayClaim({requestId:legacy.requestId,claimToken:legacy.claimToken},'test-peer'),{code:'E_NODE_PAIRING_NOT_REQUESTED'});
  assert.equal(calls,0);
});
test('uncertain or malformed helper results never mark enrollment issued',async t=>{
  const f=device(t,async()=>({envelope:{version:1}}));f.devices.approve(f.created.requestId);
  await assert.rejects(f.devices.relayClaim(f.claim,'test-peer'),{code:'E_NODE_PAIRING_UNCERTAIN'});
  assert.equal(f.store.data.deviceRequests[0].relayState,'uncertain');
  assert.equal(f.store.data.deviceRequests[0].relayEnvelope,undefined);
});
test('approved original claim survives initial ten-minute expiry but stops on grant revocation',async t=>{
  const f=device(t);f.devices.approve(f.created.requestId);
  f.store.data.deviceRequests[0].expiresAt=new Date(Date.now()-1000).toISOString();
  const claimed=f.devices.claim(f.claim,'test-peer');
  assert.equal(claimed.state,'approved');assert(Date.parse(claimed.relayExpiresAt)>Date.now());
  f.devices.create({...f.input,relayPairing:false},'test-peer');
  assert(f.store.data.deviceRequests.some(r=>r.requestId===f.created.requestId));
  assert(f.devices.list().some(r=>r.requestId===f.created.requestId));
  await assert.rejects(f.devices.relayClaim(f.claim,'test-peer'),{code:'E_NODE_PAIRING_UNAVAILABLE'});
  f.store.data.grants.find(g=>g.id===f.store.data.deviceRequests[0].grantId).revoked=true;
  assert.throws(()=>f.devices.claim(f.claim,'test-peer'),{code:'E_CLAIM'});
  await assert.rejects(f.devices.relayClaim(f.claim,'test-peer'),{code:'E_CLAIM'});
});
test('existing Courier conflict is distinguished from unknown registration outcome',async t=>{
  const f=device(t,async()=>{throw Object.assign(Error(),{code:'E_NODE_PAIRING_EXISTS'});});
  f.devices.approve(f.created.requestId);
  await assert.rejects(f.devices.relayClaim(f.claim,'test-peer'),{code:'E_NODE_ALREADY_PAIRED'});
});

test('persistent management approval does not extend the one-hour bootstrap claim window',async t=>{
  const f=device(t);f.devices.approve(f.created.requestId);
  const request=f.store.data.deviceRequests[0];
  assert.equal(f.store.data.grants[0].expires,null);
  request.relayExpiresAt=new Date(Date.now()-1000).toISOString();
  assert.throws(()=>f.devices.claim(f.claim,'test-peer'),{code:'E_CLAIM'});
  await assert.rejects(f.devices.relayClaim(f.claim,'test-peer'),{code:'E_CLAIM'});
});
test('wizard distinguishes configured, validated and device installation, including stale AI binding',async t=>{
  const store=new Store(temporary(t));store.data.activeProfile={id:'test',toolId:'demo',version:'1.0.0',model:'default',snapshotSha256:'b'.repeat(64)};
  const overrides={statusExecutor:()=>({services:{relay:{state:'active'},foreman:{state:'active'}},build:{configured:true},device:{status:'unknown'}}),
    aiStatusExecutor:()=>({configured:true,profileId:'test',toolId:'demo',version:'1.0.0',model:'default',snapshotSha256:'b'.repeat(64),authorized:true,ready:true,lastCheckedAt:new Date().toISOString()}),
    agcExecutor:()=>({configured:true,projectSelected:true})};
  const result=await summary({config:config(),store,overrides});assert.equal(result.facts.aiVerified,true);assert.equal(result.facts.deviceVerified,false);assert.equal(result.complete,false);
  overrides.aiStatusExecutor=()=>({configured:true,profileId:'other',authorized:true,ready:true});
  assert.equal((await summary({config:config(),store,overrides})).facts.aiVerified,false);
  overrides.statusExecutor=()=>({services:{relay:{state:'active'},foreman:{state:'inactive'}},build:{configured:true}});
  const stopped=await summary({config:config(),store,overrides});
  assert.equal(stopped.stages[0].code,'E_NODE_FOREMAN_REQUIRED');assert.notEqual(stopped.stages[0].status,'configured');
  assert.equal(stopped.nextStep,'ai');
});

test('node checks distinguish missing, failed and partial status without leaking executor errors',async t=>{
  const store=new Store(temporary(t));
  async function check(statusExecutor) {
    const result=await summary({config:config(),store,overrides:{statusExecutor}});
    const stage=result.stages.find(stage=>stage.id==='node');
    return stage.checks.map(check=>check.result);
  }
  assert.deepEqual(await check(undefined),['在线','未配置','待检测','待检测','待检测']);
  const timeout=()=>{throw Object.assign(Error('private fixture detail'),{code:'E_EXECUTOR_TIMEOUT'});};
  assert.deepEqual(await check(timeout),['在线','查询超时','待检测','待检测','待检测']);
  const failed=await summary({config:config(),store,overrides:{statusExecutor:()=>Promise.reject(Error('private fixture detail'))}});
  assert.equal(failed.stages[0].checks[1].result,'查询失败');
  assert.ok(!JSON.stringify(failed).includes('private fixture detail'));
  assert.deepEqual(await check(()=>({services:{relay:{state:'inactive',loadState:'not-found'},foreman:{state:'failed'}},build:{configured:false}})),
    ['在线','已连接','未找到服务单元','运行失败','未找到构建入口']);
  assert.deepEqual(await check(()=>({services:{foreman:{state:'activating'}}})),['在线','已连接','状态未知','启动中','状态未知']);
});

test('signing checks distinguish executor errors, legacy settings and confirmed project access',async t=>{
  const store=new Store(temporary(t));
  for(const [value,expectedCode,configured] of [
    [undefined,'E_SIGNING_STATUS_UNAVAILABLE',null],
    [{},'E_SIGNING_STATUS_UNAVAILABLE',null],
    [{configured:false},'E_SIGNING_CONFIGURATION_REQUIRED',false],
    [{configured:true,projectSelected:true},'E_SIGNING_CHECK_PENDING',true],
    [{configured:true,state:'ready',projectSelected:false},'E_SIGNING_PROJECT_REQUIRED',false],
    [{configured:true,state:'check_failed',projectSelected:true},'E_SIGNING_CHECK_FAILED',true],
    [{configured:true,state:'ready',projectSelected:true},'E_FIRST_APP_VALIDATION_REQUIRED',true]
  ]){
    const result=await summary({config:config(),store,overrides:{agcExecutor:value===undefined?undefined:()=>value}});
    assert.equal(result.stages.find(s=>s.id==='first-app').code,expectedCode);
    assert.equal(result.facts.signingConfigured,configured);
  }
});
