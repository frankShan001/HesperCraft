const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createServer}=require('../src/server.cjs');
const {Store}=require('../src/store.cjs');
const token='a'.repeat(43), origin='http://127.0.0.1:8765';
async function fixture(t,extra={}) {
 if (process.platform !== 'win32' && process.getuid?.() === 0) t.mock.method(process,'getuid',()=>1000);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-test-'));let count=0;
 if(extra.initialPassword)require('../src/auth.cjs').initializeOwnerPassword(dir);
 const tools={listTools:()=>[{id:'demo'}],planInstall:async({toolId,version})=>({toolId,version:version||'1.2.3',packageName:'demo',sources:[]}),installTool:async()=>{count++;await new Promise(r=>setTimeout(r,30));return {status:'installed_not_authorized',version:'1.2.3'};}};
 const app=createServer({stateDir:dir,token,origin},{tools,installExecutor:async ({plan,installRoot,registry})=>registry.installTool(plan,{installRoot}),...extra});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>app.server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${app.server.address().port}/console/api/v1`;const call=(route,options={})=>fetch(base+route,options);
 const login=await call('/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token:extra.initialPassword?'666666':token})}); assert.equal(login.headers.get('set-cookie'),null);const {csrf,sessionToken}=await login.json(); const headers={origin,'x-node-session':sessionToken,'x-csrf-token':csrf,'content-type':'application/json'};
 return {app,dir,call,headers,count:()=>count};
}
test('session, CSRF, tool planning and persistent idempotent jobs',async t=>{
 const f=await fixture(t);assert.equal((await f.call('/status')).status,401);assert.equal((await f.call('/tools/plan',{method:'POST',headers:{...f.headers,origin:'http://evil'},body:'{}'})).status,403);
 const plan=await (await f.call('/tools/plan',{method:'POST',headers:f.headers,body:JSON.stringify({toolId:'demo'})})).json();assert.equal(plan.version,'1.2.3');assert.equal(f.count(),0);
 const opts={method:'POST',headers:{...f.headers,'idempotency-key':'request-123'},body:JSON.stringify({planId:plan.planId})};const first=await (await f.call('/tools/install',opts)).json();const second=await (await f.call('/tools/install',opts)).json();assert.equal(first.job.id,second.job.id);
 await new Promise(r=>setTimeout(r,120));assert.equal(f.count(),1);assert.equal((await (await f.call('/jobs/'+first.job.id,{headers:f.headers})).json()).job.state,'succeeded');assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'state.json'))).jobs[0].state,'succeeded');
});

test('fresh default password grants only a forced-change session and persists the new password',async t=>{
 const f=await fixture(t,{initialPassword:true});
 assert.equal((await (await f.call('/authentication')).json()).mustChangePassword,true);
 assert.equal((await f.call('/status',{headers:f.headers})).status,403);
 assert.equal((await f.call('/grants',{method:'POST',headers:f.headers,body:'{}'})).status,403);
 assert.equal((await f.call('/device-requests',{method:'POST',headers:f.headers,body:'{}'})).status,403);
 assert.equal((await (await f.call('/session',{headers:f.headers})).json()).mustChangePassword,true);
 assert.equal((await f.call('/password',{method:'POST',headers:{...f.headers,'x-csrf-token':'bad'},body:JSON.stringify({newPassword:'private-fixture-password'})})).status,401);
 assert.equal((await f.call('/password',{method:'POST',headers:f.headers,body:JSON.stringify({newPassword:'666666'})})).status,400);
 const changed=await (await f.call('/password',{method:'POST',headers:f.headers,body:JSON.stringify({newPassword:'private-fixture-password'})})).json();
 assert.equal(changed.mustChangePassword,false);assert.notEqual(changed.sessionToken,f.headers['x-node-session']);
 assert.equal((await f.call('/status',{headers:f.headers})).status,401);
 assert.equal((await f.call('/status',{headers:{'x-node-session':changed.sessionToken}})).status,200);
 for(const password of ['666666',token])assert.equal((await f.call('/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password})})).status,401);
 const {Auth}=require('../src/auth.cjs'),restarted=new Auth(token,origin,new Store(f.dir));
 assert(restarted.login('private-fixture-password'));assert.equal(restarted.mustChangePassword(),false);assert.equal(restarted.login('666666'),null);
 const disk=fs.readFileSync(path.join(f.dir,'owner-password.json'),'utf8');assert(!disk.includes('private-fixture-password'));assert(!disk.includes('666666'));
});

test('CLI initialization creates default-password state once and refuses to reset existing credentials',t=>{
 const {spawnSync}=require('node:child_process'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-password-init-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cli=path.resolve(__dirname,'../src/cli.js'),args=[cli,'init','--state-dir',dir];
 const first=spawnSync(process.execPath,args,{encoding:'utf8'});assert.equal(first.status,0,first.stderr);assert.match(first.stdout,/666666/);
 const file=path.join(dir,'owner-password.json'),initial=fs.readFileSync(file);
 assert.equal(fs.existsSync(path.join(dir,'owner-token')),false);
 const second=spawnSync(process.execPath,args,{encoding:'utf8'});assert.notEqual(second.status,0);assert.deepEqual(fs.readFileSync(file),initial);
});
test('managed plan executor receives only selected tool and exact version',async t=>{
 const seen=[];
 const tools={listTools:()=>[{id:'codex',supportTier:'installed_recipe',packageName:'@openai/codex',executable:'codex'}]};
 const planExecutor=async input=>{seen.push(input);return {toolId:'codex',version:'0.166.0',packageName:'@openai/codex',executable:'codex',integrity:'sha512-YWJj',sources:['https://github.com/openai/codex'],platform:'linux',arch:'x64',offline:true};};
 const f=await fixture(t,{tools,planExecutor});
 const request={method:'POST',headers:f.headers,body:JSON.stringify({toolId:'codex',version:'0.166.0'})};
 const result=await f.call('/tools/plan',request);assert.equal(result.status,200);assert.equal((await result.json()).offline,true);
 assert.deepEqual(seen,[{toolId:'codex',version:'0.166.0'}]);
 const polluted=await f.call('/tools/plan',{...request,body:JSON.stringify({toolId:'codex',version:'0.166.0',op:'tool.install',command:'/bin/sh'})});
 assert.equal(polluted.status,400);assert.equal(seen.length,1);
 const bad=await fixture(t,{tools,planExecutor:async()=>({...await planExecutor({toolId:'codex',version:'0.166.0'}),packageName:'evil'})});
 assert.equal((await bad.call('/tools/plan',{...request,headers:bad.headers})).status,502);
});
test('restart marks queued and running jobs interrupted and never runs them',async t=>{const f=await fixture(t);f.app.store.data.jobs.push({id:'1',state:'running'},{id:'2',state:'queued'});f.app.store.save();const reopened=new Store(f.dir);assert.deepEqual(reopened.data.jobs.map(j=>j.state),['interrupted','interrupted']);assert.equal(f.count(),0);});
test('write-only secret and independent revocable short grant',async t=>{const f=await fixture(t);await f.call('/secrets/key1',{method:'PUT',headers:f.headers,body:JSON.stringify({value:'sensitive-value'})});assert.equal((await f.call('/secrets/key1',{headers:f.headers})).status,404);assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes('sensitive-value'));
 const {grant}=await (await f.call('/grants',{method:'POST',headers:f.headers,body:JSON.stringify({scopes:['read'],minutes:1})})).json();const bearer={authorization:`Bearer ${grant.token}`};assert.equal((await f.call('/status',{headers:bearer})).status,200);assert.equal((await f.call('/tools/plan',{method:'POST',headers:{...bearer,'content-type':'application/json'},body:'{}'})).status,401);await f.call('/grants/'+grant.id,{method:'DELETE',headers:f.headers});assert.equal((await f.call('/status',{headers:bearer})).status,401);
});
test('installation fails closed without an independent executor',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-closed-'));let count=0;const fake={listTools:()=>[],planInstall:async()=>({toolId:'demo',version:'1.2.3'}),installTool:async()=>{count++;}};
 const app=createServer({stateDir:dir,token,origin},{tools:fake});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>app.server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${app.server.address().port}/console/api/v1`;const login=await fetch(base+'/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token})});assert.equal(login.headers.get('set-cookie'),null);const {csrf,sessionToken}=await login.json();const headers={origin,'x-node-session':sessionToken,'x-csrf-token':csrf,'content-type':'application/json'};
 const caps=await (await fetch(base+'/capabilities',{headers})).json();assert.equal(caps.toolInstallation,false);const setup=await (await fetch(base+'/setup',{headers})).json();assert.equal(setup.state,'awaiting_cli_selection');
 const plan=await (await fetch(base+'/tools/plan',{method:'POST',headers,body:JSON.stringify({toolId:'demo'})})).json();const {job}=await (await fetch(base+'/tools/install',{method:'POST',headers:{...headers,'idempotency-key':'fail-closed-1'},body:JSON.stringify({planId:plan.planId})})).json();await new Promise(r=>setTimeout(r,60));const done=await (await fetch(base+'/jobs/'+job.id,{headers})).json();assert.equal(done.job.error.code,'E_EXECUTOR_UNAVAILABLE');assert.equal(count,0);
});
const crypto=require('node:crypto');
test('official authorization is asynchronous and read-only grants cannot obtain its login link',async t=>{
 let starts=0;const f=await fixture(t,{authorizationExecutor:async(op,p)=>{if(op==='start')starts++;return {id:p.id,toolId:'codebuddy',state:'waiting',authorizationUrl:'https://copilot.tencent.com/auth?state=fixture-only'};}});
 const start=await f.call('/tools/codebuddy/authorization',{method:'POST',headers:f.headers,body:'{}'});assert.equal(start.status,202);const first=(await start.json()).authorization;assert.equal(first.state,'starting');
 const duplicate=await (await f.call('/tools/codebuddy/authorization',{method:'POST',headers:f.headers,body:'{}'})).json();assert.equal(duplicate.authorization.id,first.id);await new Promise(resolve=>setImmediate(resolve));assert.equal(starts,1);
 const {grant}=await (await f.call('/grants',{method:'POST',headers:f.headers,body:JSON.stringify({scopes:['read'],minutes:1})})).json();
 const denied=await f.call('/authorizations/'+first.id,{headers:{authorization:'Bearer '+grant.token}});assert.equal(denied.status,403);assert.ok(!(await denied.text()).includes('fixture-only'));
});
test('provider configuration is Web-only and never echoes the required secret',async t=>{
 const f=await fixture(t,{profilePrepareExecutor:async({profile})=>({active:false,profileId:profile.id,toolId:profile.toolId,model:profile.model,version:'1.2.3',snapshotSha256:'a'.repeat(64)}),profileExecutor:async()=>{throw Error('must not activate on save');}});const current={id:'keep-current',toolId:'codebuddy'};f.app.store.data.activeProfile=current;
 const request={model:'example-model',baseUrl:'https://model.example/v1',apiKey:'fixture-private-key'};
 const saved=await f.call('/tools/qwen/configuration',{method:'POST',headers:f.headers,body:JSON.stringify(request)});assert.equal(saved.status,200);const result=await saved.json();assert.equal(result.active,false);assert.equal(result.ready,false);assert.deepEqual(f.app.store.data.activeProfile,current);assert.ok(!JSON.stringify(result).includes(request.apiKey));
 const profiles=await (await f.call('/profiles',{headers:f.headers})).text();assert.ok(!profiles.includes(request.apiKey));
 const insecure=await f.call('/tools/qwen/configuration',{method:'POST',headers:f.headers,body:JSON.stringify({...request,baseUrl:'http://public-model.example/v1'})});assert.equal(insecure.status,400);
 const {grant}=await (await f.call('/grants',{method:'POST',headers:f.headers,body:JSON.stringify({scopes:['manage'],minutes:1})})).json();
 const phone=await f.call('/tools/qwen/configuration',{method:'POST',headers:{authorization:'Bearer '+grant.token,'content-type':'application/json'},body:JSON.stringify(request)});assert.equal(phone.status,403);
});
test('CodeArts keeps its AK and SK separate from AGC and remains unactivated',async t=>{
 const f=await fixture(t,{profileExecutor:async()=>{throw Error('must not activate CodeArts');}});
 const body={ak:'fixture-codearts-ak',sk:'fixture-codearts-sk'};
 const response=await f.call('/tools/codearts/configuration',{method:'POST',headers:f.headers,body:JSON.stringify(body)});
 assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.active,false);assert.equal(result.profileId,undefined);assert.equal(f.app.store.data.profiles.length,0);assert.equal(f.app.store.data.toolConfigurations.codearts.credentialsRef,'provider-codearts');
 assert.ok(!JSON.stringify(result).includes(body.ak));assert.ok(!JSON.stringify(result).includes(body.sk));
 const secret=JSON.parse(fs.readFileSync(path.join(f.dir,'secrets','provider-codearts'),'utf8'));
 assert.deepEqual(secret,{ak:body.ak,sk:body.sk});
 assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes(body.ak));
 assert.equal((await f.call('/tools/codearts/configuration',{method:'POST',headers:f.headers,body:JSON.stringify({...body,sk:''})})).status,400);
 assert.equal((await f.call('/tools/codearts/configuration',{method:'POST',headers:f.headers,body:JSON.stringify({...body,apiKey:'wrong'})})).status,400);
 assert.equal((await f.call('/profiles/provider-codearts/activate',{method:'POST',headers:f.headers,body:'{}'})).status,404);
 const old={id:'provider-codearts',toolId:'codearts',model:'existing-model',credentialsRef:'provider-codearts'};f.app.store.data.profiles.push(old);await f.call('/tools/codearts/configuration',{method:'POST',headers:f.headers,body:JSON.stringify(body)});assert.deepEqual(f.app.store.data.profiles,[old]);
});
test('DSH owner configuration requires HTTPS endpoint and explicit model without exposing the key',async t=>{
 let savedProfile;
 const f=await fixture(t,{profilePrepareExecutor:async({profile})=>{savedProfile=profile;return {active:false,profileId:profile.id,toolId:profile.toolId,model:profile.model,version:'1.2.3',snapshotSha256:'a'.repeat(64)};}});
 const input={model:'chosen-model',baseUrl:'https://model.example/v1',apiKey:'fixture-dsh-private-key'};
 const call=body=>f.call('/tools/deepseek_harness/configuration',{method:'POST',headers:f.headers,body:JSON.stringify(body)});
 const response=await call(input);assert.equal(response.status,200);const text=await response.text();assert.ok(!text.includes(input.apiKey));
 assert.equal(savedProfile.endpoint,input.baseUrl);assert.equal(savedProfile.credentialsRef,'provider-deepseek_harness');
 assert.equal(fs.readFileSync(path.join(f.dir,'secrets','provider-deepseek_harness'),'utf8'),input.apiKey);
 assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes(input.apiKey));
 for(const bad of [{...input,model:'default'},{...input,model:'x'.repeat(101)},{...input,baseUrl:''},
   {...input,baseUrl:'http://127.0.0.1:8080/v1'},{...input,baseUrl:'https://user:pass@model.example/v1'},
   {...input,baseUrl:'https://model.example/v1?key=x'},{...input,baseUrl:'https://model.example/v1#x'},
   {...input,patch:[]},{...input,env:{}}])assert.equal((await call(bad)).status,400);
 const {grant}=await (await f.call('/grants',{method:'POST',headers:f.headers,body:JSON.stringify({scopes:['read'],minutes:1})})).json();
 assert.equal((await f.call('/tools/deepseek_harness/configuration',{method:'POST',headers:{authorization:'Bearer '+grant.token,'content-type':'application/json'},body:JSON.stringify(input)})).status,401);
});
test('tool catalog distinguishes installation from implemented execution adapters',async t=>{
 const f=await fixture(t,{tools:{listTools:()=>[{id:'codex',supportTier:'installed_recipe',verifiedAt:'2026-11-05'},{id:'opencode',supportTier:'installed_recipe',verifiedAt:'2026-11-05'},{id:'codearts',supportTier:'installed_recipe',verifiedAt:'2026-11-05'}]},probeExecutor:async()=>({status:'absent'})});
 const catalog=(await (await f.call('/tools',{headers:f.headers})).json()).tools;
 assert.equal(catalog.find(tool=>tool.id==='codex').executionAdapter,false);assert.equal(catalog.find(tool=>tool.id==='codex').modelInvocationAdapter,true);assert.equal(catalog.find(tool=>tool.id==='codex').capabilities.factory,false);
 assert.equal(catalog.find(tool=>tool.id==='opencode').executionAdapter,false);
 assert.equal(catalog.find(tool=>tool.id==='codearts').executionAdapter,true);
 assert.ok(catalog.every(tool=>tool.nodeInstalled===false));
});
test('additional supported CLI keys use Web configuration without inventing endpoint or login support',async t=>{
 const f=await fixture(t,{profileExecutor:async({profile})=>({active:true,profileId:profile.id,toolId:profile.toolId,model:profile.model,version:'1.2.3',snapshotSha256:'a'.repeat(64)})});
 for(const toolId of ['codex','claude','gemini']){
   const body={model:'selected-model',apiKey:'fixture-private-key'};
   const response=await f.call(`/tools/${toolId}/configuration`,{method:'POST',headers:f.headers,body:JSON.stringify(body)});
   assert.equal(response.status,200);
   assert.equal((await response.json()).profileId,`provider-${toolId}`);
   assert.equal((await f.call(`/tools/${toolId}/configuration`,{method:'POST',headers:f.headers,body:JSON.stringify({...body,baseUrl:'https://example.com/v1'})})).status,400);
 }
 const unsupported=await f.call('/tools/opencode/configuration',{method:'POST',headers:f.headers,body:JSON.stringify({model:'x',apiKey:'x'})});
 assert.equal((await unsupported.json()).error.code,'E_CONFIGURATION_ADAPTER_UNAVAILABLE');
 assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes('fixture-private-key'));
});
test('device enrollment requires owner approval and encrypts a separate persistent revocable grant',async t=>{
 const f=await fixture(t),{publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:3072});
 const request={publicKeyPem:publicKey.export({type:'spki',format:'pem'}),deviceLabel:'Test phone',clientNonce:crypto.randomBytes(32).toString('hex')};
 const submitted=await f.call('/device-requests',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request)});assert.equal(submitted.status,201);const created=await submitted.json();assert.match(created.nodeId,/^[0-9a-f-]{36}$/);assert.match(created.fingerprint,/^SHA256:/);
 const claimOpts={method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:created.requestId,claimToken:created.claimToken})};assert.deepEqual(await (await f.call('/device-requests/claim',claimOpts)).json(),{state:'pending'});
 assert.equal((await f.call('/device-requests/'+created.requestId+'/approve',{method:'POST',headers:{...f.headers,origin:'http://evil'}})).status,403);
 const listed=await (await f.call('/device-requests',{headers:f.headers})).json();assert.equal(listed.requests[0].state,'pending');assert.ok(!JSON.stringify(listed).includes(created.claimToken));
 const approved=await (await f.call('/device-requests/'+created.requestId+'/approve',{method:'POST',headers:f.headers})).json();assert.equal(approved.request.state,'approved');assert.ok(!JSON.stringify(approved).includes('ciphertext'));assert.equal((await f.call('/device-requests/'+created.requestId+'/approve',{method:'POST',headers:f.headers})).status,409);
 const claimed=await (await f.call('/device-requests/claim',claimOpts)).json();assert.equal(claimed.state,'approved');const envelope=JSON.parse(crypto.privateDecrypt({key:privateKey,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(claimed.ciphertext,'base64')).toString());assert.equal(envelope.nodeId,created.nodeId);assert.equal(envelope.apiBase,origin+'/console/api/v1');assert.equal(envelope.version,2);assert.equal(envelope.expiresAt,null);assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes(envelope.token));assert.equal((await f.call('/status',{headers:{authorization:'Bearer '+envelope.token}})).status,200);assert.equal((await f.call('/device-requests',{headers:{authorization:'Bearer '+envelope.token}})).status,403);
 const wrong=await f.call('/device-requests/claim',{...claimOpts,body:JSON.stringify({requestId:created.requestId,claimToken:'wrong'})});assert.equal(wrong.status,401);
 const {Auth}=require('../src/auth.cjs');const now=Date.now();
 t.mock.method(Date,'now',()=>now+365*86400000);
 const reopened=new Store(f.dir),auth=new Auth(token,origin,reopened),bearer={headers:{authorization:'Bearer '+envelope.token}};
 assert.equal(auth.authorize(bearer),'grant');
 const grant=reopened.data.grants.find(g=>g.id===approved.request.grantId);
 assert.equal(grant.expires,null);grant.revoked=true;reopened.save();
 assert.equal(new Auth(token,origin,new Store(f.dir)).authorize(bearer),null);
});

test('verified account status survives tool reads and a repeated login request never starts another CLI session',async t=>{
 let starts=0;
 const profile={id:'account-codebuddy',toolId:'codebuddy',model:'default',credentialsRef:null,version:'2.179.3',snapshotSha256:'a'.repeat(64)};
 const f=await fixture(t,{tools:{listTools:()=>[{id:'codebuddy'},{id:'qwen'}]},probeExecutor:async()=>({status:'installed_not_authorized',version:'2.179.3'}),
  aiStatusExecutor:async()=>({configured:true,toolId:profile.toolId,profileId:profile.id,model:profile.model,credentialsRef:null,version:profile.version,snapshotSha256:profile.snapshotSha256,authorized:true,ready:true,lastCheckedAt:new Date().toISOString()}),
  authorizationExecutor:async()=>{starts++;return {};}});
 f.app.store.data.activeProfile=profile;f.app.store.save();
 const tools=(await (await f.call('/tools',{headers:f.headers})).json()).tools;
 assert.equal(tools[0].readiness,'ready');assert.equal(tools[0].authorizationStatus,'authorized');assert.equal(tools[0].mobileSetup,true);
 assert.equal(tools[1].authorizationStatus,'unknown');assert.equal(tools[1].mobileSetup,false);
 const response=await f.call('/tools/codebuddy/authorization',{method:'POST',headers:f.headers,body:'{}'});
 assert.equal(response.status,409);assert.equal((await response.json()).error.code,'E_AI_ALREADY_AUTHORIZED');assert.equal(starts,0);
});
test('private store rejects symbolic links and hard-linked state files',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-safety-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const external=path.join(dir,'outside');fs.writeFileSync(external,'{}',{mode:0o600});const child=path.join(dir,'private');fs.mkdirSync(child,{mode:0o700});fs.linkSync(external,path.join(child,'state.json'));assert.throws(()=>new Store(child),/Unsafe/);
 if(process.platform!=='win32'){const target=path.join(dir,'target');fs.mkdirSync(target,{mode:0o700});fs.symlinkSync(target,path.join(dir,'linked'),'dir');assert.throws(()=>new Store(path.join(dir,'linked')),/Unsafe/);}
});
test('executor uses structured input and treats malformed responses as uncertain',async t=>{
 const {createExecutor}=require('../src/executor.cjs');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-executor-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const script=path.join(dir,'helper.cjs');fs.writeFileSync(script,`let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const request=JSON.parse(input);process.stdout.write(request.op==='bad'?'invalid':JSON.stringify({ok:true,data:{operation:request.op,toolId:request.toolId}}));});`);const exec=createExecutor([process.execPath,script],{timeoutMs:5000});assert.deepEqual(await exec('tool.probe',{toolId:'codex'}),{operation:'tool.probe',toolId:'codex'});await assert.rejects(exec('tool.probe',{op:'tool.install',toolId:'codex'}),{code:'E_EXECUTOR_INPUT'});await assert.rejects(exec('bad',{}),{code:'E_EXECUTOR_OUTPUT'});
});
test('setup advances only after explicit profile activation and verified AI test',async t=>{
 let authorized=false,ready=false,version='1.2.3',activationPayload,testPayload;
 const f=await fixture(t,{probeExecutor:async()=>({status:'installed_not_authorized',version}),profileExecutor:async({profile})=>{activationPayload=profile;return {active:true,toolId:profile.toolId,version,model:profile.model,ready:false,snapshotSha256:'a'.repeat(64)};},aiStatusExecutor:async()=>({configured:true,toolId:'qwen',profileId:'work',model:'model-1',credentialsRef:'key1',snapshotSha256:'a'.repeat(64),version,authorized,ready,lastCheckedAt:new Date().toISOString()}),aiTestExecutor:async({profileId})=>{testPayload={profileId};authorized=true;ready=true;return {authorized:true,ready:true,profileId:'work',toolId:'qwen',model:'model-1',credentialsRef:'key1',snapshotSha256:'a'.repeat(64),version,checkedAt:new Date().toISOString()};}});
 const setup=async()=>await (await f.call('/setup',{headers:f.headers})).json();assert.equal((await setup()).state,'awaiting_cli_selection');
 const profile={id:'work',toolId:'qwen',model:'model-1',credentialsRef:'key1'};assert.equal((await f.call('/profiles',{method:'POST',headers:f.headers,body:JSON.stringify(profile)})).status,200);
 assert.equal((await f.call('/profiles/work/activate',{method:'POST',headers:f.headers,body:JSON.stringify({toolId:'evil',path:'/bin/sh'})})).status,200);assert.deepEqual(activationPayload,profile);assert.equal((await setup()).state,'awaiting_authentication');
 assert.equal((await f.call('/profiles/work/test',{method:'POST',headers:f.headers,body:'{}'})).status,400);authorized=true;assert.equal((await setup()).state,'awaiting_validation');
 const response=await f.call('/profiles/work/test',{method:'POST',headers:f.headers,body:JSON.stringify({confirmUsage:true})});assert.equal(response.status,200);assert.deepEqual(testPayload,{profileId:'work'});assert.equal((await setup()).state,'ready');
 version='2.0.0';assert.notEqual((await setup()).state,'ready');
});
test('failed or ambiguous profile activation never claims success',async t=>{
 const f=await fixture(t,{probeExecutor:async()=>({status:'installed_not_authorized',version:'1.2.3'}),profileExecutor:async()=>{throw Object.assign(Error('busy'),{code:'E_NODE_BUSY'});}});await f.call('/profiles',{method:'POST',headers:f.headers,body:JSON.stringify({id:'work',toolId:'qwen',model:'model'})});const response=await f.call('/profiles/work/activate',{method:'POST',headers:f.headers});assert.notEqual(response.status,200);assert.equal((await response.json()).error.code,'E_NODE_BUSY');assert.equal((await (await f.call('/setup',{headers:f.headers})).json()).state,'awaiting_cli_selection');
});

test('completed official login survives an unknown invocation result; explicit revocation wins',async t=>{
 let authorized=null;const profile={id:'account-codebuddy',toolId:'codebuddy',model:'default',credentialsRef:null,version:'2.179.3',snapshotSha256:'a'.repeat(64)};
 const f=await fixture(t,{aiStatusExecutor:async()=>({configured:true,...profile,profileId:profile.id,authorized,ready:false,lastOutcome:'failed'}),authorizationExecutor:async()=>{throw Error('Must not restart login');}});
 f.app.store.data.activeProfile=profile;f.app.store.data.profiles=[profile];f.app.store.data.authorizations=[{id:'fixture',toolId:'codebuddy',profileId:profile.id,state:'authorized'}];
 const setup=async()=>await(await f.call('/setup',{headers:f.headers})).json();assert.equal((await setup()).authorization,'authorized');assert.equal((await setup()).lastOutcome,'failed');
 const retry=await f.call('/tools/codebuddy/authorization',{method:'POST',headers:f.headers,body:'{}'});assert.equal(retry.status,409);assert.equal((await retry.json()).error.code,'E_AI_ALREADY_AUTHORIZED');
 authorized=false;assert.equal((await setup()).authorization,'unauthorized');
});
test('signing authorization requires manage scope, binds callbacks and never exposes secrets to readers',async t=>{
 const official='https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=34567&appid=1009&code='+'a'.repeat(32);
 const calls=[];
 const f=await fixture(t,{signingExecutor:async(op,input)=>{calls.push({op,input});
   if(op==='account')return {cliInstalled:true,account:'logged_out'};
   return {id:input.id,state:op==='callback'?'authorized':op==='cancel'?'cancelled':'waiting',authorizationUrl:official,port:34567};}});
 assert.equal((await f.call('/signing/authorization',{method:'POST',headers:f.headers,body:JSON.stringify({home:'/root'})})).status,400);
 const {authorization:started}=await (await f.call('/signing/authorization',{method:'POST',headers:f.headers,body:'{}'})).json();
 await new Promise(r=>setImmediate(r));
 const {grant}=await (await f.call('/grants',{method:'POST',headers:f.headers,body:JSON.stringify({scopes:['read'],minutes:1})})).json();
 const denied=await f.call('/signing/authorization/'+started.id,{headers:{authorization:'Bearer '+grant.token}});
 assert.equal(denied.status,403);assert.ok(!(await denied.text()).includes('code='));
 const {authorization:waiting}=await (await f.call('/signing/authorization/'+started.id,{headers:f.headers})).json();
 assert.equal(waiting.state,'waiting');assert.equal(waiting.authorizationUrl,official);
 assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes('code='));
 const callback={code:'a'.repeat(32),tempToken:'fixture-only-token',siteId:'1'};
 const completed=await f.call('/signing/authorization/'+started.id+'/callback',{method:'POST',headers:f.headers,body:JSON.stringify(callback)});
 assert.equal((await completed.json()).authorization.state,'authorized');
 assert.deepEqual(calls.at(-1),{op:'callback',input:{id:started.id,...callback}});
 assert.ok(!fs.readFileSync(path.join(f.dir,'state.json'),'utf8').includes(callback.tempToken));
 assert.equal((await (await f.call('/signing/status',{headers:f.headers})).json()).account,'logged_out');
});


test('CodeArts save checks its model directory; actual usage requires confirmation and preserves active AI',async t=>{
 let calls=[];const model='huaweicloud-maas/speed';const f=await fixture(t,{codeartsExecutor:async(op,payload)=>{calls.push(op);if(op==='check')return {models:[model]};throw Object.assign(Error(),{code:'E_CODEARTS_QUOTA'});}});
 const active={id:'existing',toolId:'codebuddy',model:'default'};f.app.store.data.activeProfile=active;
 const post=(url,value)=>f.call(url,{method:'POST',headers:f.headers,body:JSON.stringify(value)});
 const saved=await(await post('/tools/codearts/configuration',{ak:'fixture-ak',sk:'fixture-sk'})).json();assert.equal(saved.validation.state,'verified');assert.deepEqual(calls,['check']);
 assert.equal((await post('/tools/codearts/test',{model})).status,400);
 const result=await(await post('/tools/codearts/test',{model,confirmUsage:true})).json();assert.equal(result.test.code,'E_CODEARTS_QUOTA');assert.equal(result.test.model,model);assert.equal(f.app.store.data.toolConfigurations.codearts.test.state,'failed');assert.deepEqual(f.app.store.data.activeProfile,active);
});
test('inactive model test results persist without switching the active profile',async t=>{
 let used;const f=await fixture(t,{aiTestExecutor:async payload=>{used=payload;return {profileId:'candidate',toolId:'qwen',version:'1.2.3',model:payload.model,credentialsRef:'candidate-key',snapshotSha256:'b'.repeat(64),authorized:true,ready:true,checkedAt:new Date().toISOString()};}});
 const active={id:'official',toolId:'codebuddy',model:'default'};f.app.store.data.activeProfile=active;f.app.store.data.profiles.push({id:'candidate',toolId:'qwen',model:'model-a',models:['model-a','model-b'],credentialsRef:'candidate-key'});
 const result=await f.call('/profiles/candidate/test',{method:'POST',headers:f.headers,body:JSON.stringify({confirmUsage:true,model:'model-b'})});assert.equal(result.status,200);assert.equal((await result.json()).ready,true);assert.equal(used.model,'model-b');assert.deepEqual(f.app.store.data.activeProfile,active);assert.equal(f.app.store.data.profileChecks.candidate.model,'model-b');
});


test('CodeArts custom-model tests use the selected saved service and preserve the current AI',async t=>{
 let used;const f=await fixture(t,{codeartsExecutor:async(op,value)=>{used=value;return {ready:true,authorized:true,version:'26.11.1',model:value.model,serviceId:value.serviceId};}});const serviceId='00000000-0000-4000-8000-000000000001';f.app.store.data.toolConfigurations={codearts:{credentialsRef:'provider-codearts'}};f.app.store.data.modelServices=[{id:serviceId,protocol:'openai_compatible',models:['custom-model']}];const active={id:'keep-current'};f.app.store.data.activeProfile=active;
 const response=await f.call('/tools/codearts/test',{method:'POST',headers:f.headers,body:JSON.stringify({serviceId,model:'custom-model',confirmUsage:true})});assert.equal(response.status,200);assert.equal((await response.json()).test.serviceId,serviceId);assert.deepEqual(used,{model:'custom-model',serviceId});assert.equal(f.app.store.data.activeProfile,active);
 assert.equal((await f.call('/tools/codearts/test',{method:'POST',headers:f.headers,body:JSON.stringify({serviceId,model:'not-enabled',confirmUsage:true})})).status,400);
});


test('model-only adapters cannot replace the factory assistant through activation',async t=>{
 const f=await fixture(t,{profileExecutor:async()=>{throw Error('not a factory adapter');}});const active={id:'keep',toolId:'codebuddy'};f.app.store.data.activeProfile=active;
 for(const toolId of ['codex','claude','deepseek_harness']){f.app.store.data.profiles.push({id:toolId,toolId,model:'test'});const response=await f.call('/profiles/'+toolId+'/activate',{method:'POST',headers:f.headers,body:'{}'});assert.equal(response.status,409);assert.equal((await response.json()).error.code,'E_FACTORY_ADAPTER_UNAVAILABLE');assert.deepEqual(f.app.store.data.activeProfile,active);}
});
