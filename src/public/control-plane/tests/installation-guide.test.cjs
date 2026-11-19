'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {listTools}=require('../src/tools/index.cjs');
const {createInstallationGuide}=require('../src/installation-guide.cjs');
const {createServer}=require('../src/server.cjs');

test('installation choices distinguish a managed recipe, AI assistance and incompatibility',()=>{
  const tools=listTools({memoryBytes:8*1024**3});
  const qwen=tools.find(t=>t.id==='qwen'),kimi=tools.find(t=>t.id==='kimi'),old=tools.find(t=>t.id==='openhands');
  assert.equal(qwen.installationPolicy.mode,'integrated');assert.equal(qwen.installationPolicy.recipe,'npm');
  assert.match(createInstallationGuide(qwen).document,/检查并接入/);
  assert.equal(kimi.installationPolicy.hostReuse,false);
  assert.equal(kimi.installationPolicy.mode,'ai_assisted');assert.equal(kimi.installationPolicy.recipe,null);
  assert.equal(old.installationPolicy.mode,'unavailable');
  const guide=createInstallationGuide({...kimi,executionAdapter:false});
  assert.equal(guide.fileName,'kimi-ai-installation.md');assert.match(guide.document,/MoonshotAI\/kimi-code/);
  assert.match(guide.document,/已有执行适配：否/);assert.match(guide.document,/executor\.json/);
  assert.match(guide.document,/暂无集成|暂未纳入/);assert.doesNotMatch(guide.document,/官方没有安装命令/);
  assert.throws(()=>createInstallationGuide(old),{code:'E_TOOL_NOT_COMPATIBLE'});
});

test('owner can read a chosen guide without probing, installing or exposing node credentials',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-install-guide-'));
  const token='installation-guide-owner-secret-not-for-document';let mutations=0,probes=0;
  const app=createServer({stateDir:dir,token,origin:'http://127.0.0.1:8765'},
    {planExecutor:()=>{mutations++;},installExecutor:()=>{mutations++;},probeExecutor:async()=>{probes++;return {status:'manual_guided'};}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}/console/api/v1`;
  assert.equal((await fetch(base+'/tools/kimi/installation-guide')).status,401);
  const auth=await (await fetch(base+'/session',{method:'POST',headers:{origin:'http://127.0.0.1:8765','content-type':'application/json'},body:JSON.stringify({token})})).json();
  const headers={'x-node-session':auth.sessionToken};
  const response=await fetch(base+'/tools/kimi/installation-guide',{headers});assert.equal(response.status,200);
  const guide=await response.json();assert.equal(guide.toolId,'kimi');assert.doesNotMatch(guide.document,new RegExp(token));
  assert.match(guide.document,/已有执行适配：否/);
  assert.equal((await fetch(base+'/tools/unknown/installation-guide',{headers})).status,404);
  assert.equal((await fetch(base+'/tools/openhands/installation-guide',{headers})).status,409);
  assert.equal(probes,0);
  const tools=await (await fetch(base+'/tools',{headers})).json();
  assert.equal(tools.tools.find(t=>t.id==='kimi').nodeInstalled,null);
  assert.equal(mutations,0);
});

test('existing-login check prepares a profile without login or activation, then verifies a model explicitly',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'host-login-test-'));
  const origin='http://127.0.0.1:8765',token='host-login-test-private-owner-token-12345',calls=[];
  const binding={profileId:'account-codebuddy',toolId:'codebuddy',version:'1.2.3',model:'default',snapshotSha256:'a'.repeat(64)};
  const app=createServer({stateDir:dir,token,origin},{
    profilePrepareExecutor:async()=>{calls.push('prepare');return {...binding,active:false};},
    aiTestExecutor:async()=>{calls.push('test');return {...binding,authorized:true,ready:true,checkedAt:new Date().toISOString()};},
    authorizationExecutor:()=>assert.fail('unexpected login'),profileExecutor:()=>assert.fail('unexpected activation'),
  });
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>app.server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.server.address().port+'/console/api/v1';
  const headers={origin,'content-type':'application/json'};
  const post=(route,body)=>fetch(base+route,{method:'POST',headers,body:JSON.stringify(body)});
  const session=await (await post('/session',{token})).json();
  headers['x-node-session']=session.sessionToken;headers['x-csrf-token']=session.csrf;
  assert.equal((await post('/tools/codebuddy/existing-account',{})).status,200);
  assert.deepEqual(calls,['prepare']);
  assert.equal((await post('/profiles/account-codebuddy/test',{})).status,400);
  const tested=await post('/profiles/account-codebuddy/test',{confirmUsage:true});
  assert.equal(tested.status,200);assert.equal((await tested.json()).ready,true);
  assert.deepEqual(calls,['prepare','test']);
});


test('only a private owner can request a system tool import by catalog ID',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wizard-reuse-'));
  const origin='http://127.0.0.1:8765',token='wizard-import-test-owner-1234567',calls=[];
  const app=createServer({stateDir:dir,origin,token},{
    hostReuseExecutor:async({toolId})=>{calls.push(toolId);return {toolId,version:'26.11.1',status:'installed_not_authorized'};},
  });
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  await new Promise(resolve=>app.mobileServer.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await Promise.all([app.server,app.mobileServer].map(s=>new Promise(r=>s.close(r))));fs.rmSync(dir,{recursive:true,force:true});});
  const base=server=>'http://127.0.0.1:'+server.address().port+'/console/api/v1';
  const headers={origin,'content-type':'application/json'};
  const post=(route,input,server=app.server)=>fetch(base(server)+route,{method:'POST',headers,body:JSON.stringify(input)});
  assert.equal((await post('/tools/reuse',{toolId:'codearts'})).status,401);
  const session=await (await post('/session',{token})).json();
  headers['x-node-session']=session.sessionToken;
  assert.equal((await post('/tools/reuse',{toolId:'codearts'})).status,401);
  headers['x-csrf-token']=session.csrf;
  assert.equal((await post('/tools/reuse',{toolId:'codearts',path:'/tmp/user-cli'})).status,400);
  assert.equal((await post('/tools/reuse',{toolId:'unknown'})).status,400);
  assert.notEqual((await post('/tools/reuse',{toolId:'codearts'},app.mobileServer)).status,200);
  assert.deepEqual(calls,[]);
  assert.equal((await post('/tools/reuse',{toolId:'codearts'})).status,200);
  assert.deepEqual(calls,['codearts']);
});
