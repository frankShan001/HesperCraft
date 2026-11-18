'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const crypto=require('node:crypto');
const {TaskStore}=require('../src/tasks');const {createExternalInstallPipeline}=require('../src/external-install-pipeline');
const sourceRef={id:'project-1',repository:'https://example.com/p.git',commit:'a'.repeat(40),subPath:''};
const input={ownerId:'owner',deviceId:'device',requestId:'req',text:'安装项目',kind:'external_install',appId:'app-0123456789abcdef',sourceRef};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
test('bound repository install rechecks binding and refuses a non-increasing version',async()=>{
 const boundSource={id:'project-1',repository:'https://github.com/example/repo',commit:'a'.repeat(40),subPath:'app',access:{platform:'github',accountId:'account',repositoryId:'42',mode:'bound'}};
 const binding={appId:input.appId,platform:'github',accountId:'account',repositoryId:'42',fullName:'example/repo',subPath:'app'};let received=false,checked=false;
 const registry={ensureIdentity:async()=>{throw Error('must use bound identity');},recordInstalled(){},get:()=>({versionCode:10}),ensureBoundRepositoryIdentity:async(id,scope,_stage,source,value)=>{assert.equal(id,input.appId);assert.deepEqual(scope,{ownerId:'owner',deviceId:'device'});assert.deepEqual(source,boundSource);assert.deepEqual(value,binding);checked=true;return {bundleName:'existing',versionCode:1,versionName:'1.0.1'};}};
 const pipeline=createExternalInstallPipeline({registry,getRepositoryBinding:async()=>binding,allocatorFor:()=>({allocate:async()=>({versionCode:10,versionName:'1.0.10'})}),receive:async()=>{received=true;},sign:async()=>{},verify:async()=>{},device:{install:async()=>{}},privateRoot:os.tmpdir()});
 await assert.rejects(pipeline.run({...input,sourceRef:boundSource,taskId:'task-1'},{emit:async()=>{}}),{code:'E_APP_VERSION_STALE'});assert.equal(checked,true);assert.equal(received,false);
});
test('prepare install is visible immediately but blocked checks prevent entering signing or delivery',async t=>{
 const {createWorkspaceApi}=require('../src/workspace-api');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-prepare-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=new TaskStore(dir);t.after(()=>store.close());let ran=false,inspected=false;
 const checks=require('../../catalog/tests/checks-fixture.cjs')(sourceRef.commit);checks.facts.bundleType='app';checks.scope.complete=false;checks.scope.unscanned=['scan_limit'];
 const api=createWorkspaceApi({store,profile:{ownerId:'owner',deviceId:'device'},sessionService:{},env:{HARMONY_EXTERNAL_INSTALL_ENABLED:'1'},configLoader:()=>({devEcoHome:'x'}),
  externalPipeline:{ready:true,run(){ran=true;}},registryFactory:()=>({create:async()=>({appId:input.appId})}),
  catalogFactory:()=>({handle:async req=>{if(req.op==='projects.inspect'){inspected=true;return {checks};}return {...sourceRef,name:'Example'};}})});
 const result=await api.handle({...input,op:'projects.install',args:{id:sourceRef.id,prepare:true}});
 const task=store.get(result.taskId,'owner','device');assert.equal(task.state,'queued');assert.equal(task.appId,input.appId);
 await assert.rejects(api.getExternalPipeline().run(task,{emit:async()=>{}}),{code:'E_SOURCE_INSPECT_REQUIRED'});
 assert.equal(inspected,true);assert.equal(ran,false);
});
test('external task survives restart, is actor scoped and request idempotent',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-tasks-'));let store=new TaskStore(dir);
 const first=store.create(input);assert.equal(store.create(input).task.taskId,first.task.taskId);
 assert.throws(()=>store.create({...input,sourceRef:{...sourceRef,commit:'b'.repeat(40)}}),{code:'E_TASK_REQUEST_CONFLICT'});
 assert.throws(()=>store.get(first.task.taskId,'other','device'),{code:'E_TASK_NOT_FOUND'});store.close();
 store=new TaskStore(dir);assert.deepEqual(store.get(first.task.taskId,'owner','device').sourceRef,sourceRef);
 assert.equal(store.listForSync('owner','device')[0].kind,'external_install');assert.equal(store.cancelQueued(first.task.taskId,'owner','device').state,'cancelled');store.close();fs.rmSync(dir,{recursive:true,force:true});
});
test('external pipeline checks provenance, signed identity and actual installed result',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-flow-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const raw=path.join(dir,'unsigned.hap'),signed=path.join(dir,'signed.hap');fs.writeFileSync(raw,'unsigned');fs.writeFileSync(signed,'signed');
 const identity={bundleName:'com.harmonyfactory.app.a0123456789abcdef',versionCode:1000001,versionName:'1.0.1'};const cert='b'.repeat(64);let called=0, installed=0;
 const deps={privateRoot:dir,registry:{ensureIdentity:async(_id,_scope,_stage,source)=>{assert.deepEqual(source,{kind:'external',repository:sourceRef.repository,commit:sourceRef.commit,subPath:sourceRef.subPath});return {...identity,certSha256:cert};},recordInstalled(){installed++;}},allocatorFor:()=>({allocate:async()=>identity}),
 receive:async()=>({commit:sourceRef.commit,path:raw,bytes:8,sha256:hash('unsigned'),provenance:{commit:sourceRef.commit,identityPatch:identity,originalAppScopeSha256:'c'.repeat(64),patchedAppScopeSha256:'d'.repeat(64),originalBuildProfileSha256:'e'.repeat(64),patchedBuildProfileSha256:'f'.repeat(64)}}),
 sign:async()=>{called++;return {verified:true,unsignedSha256:hash('unsigned'),path:signed,sha256:hash('signed'),...identity};},
 verify:async()=>({verified:true,...identity,certSha256:cert}),device:{install:async({emit})=>{await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:hash('signed'),installedBundleName:identity.bundleName,installedVersionCode:identity.versionCode,installedVersionName:identity.versionName};}}};
 const task={...input,taskId:'task'},events=[];const run=d=>createExternalInstallPipeline(d).run(task,{emit:async e=>{events.push(e);}});const rawReceive=deps.receive;deps.receive=async()=>({...await rawReceive(),diagnostic:'BUILD SUCCESSFUL'});
 const result=await run(deps);assert(events.some(e=>e.stage==='building'&&e.evidence?.diagnostic==='BUILD SUCCESSFUL'));assert.equal(result.versionCode,identity.versionCode);assert.equal(installed,1);
 const original=deps.receive;deps.receive=async()=>{throw Object.assign(new Error(),{code:'E_SANDBOX_COMMAND',diagnostic:'compiler error'});};await assert.rejects(run(deps),{code:'E_SANDBOX_COMMAND'});assert(events.some(e=>e.stage==='building'&&e.evidence?.diagnostic==='compiler error'));deps.receive=async()=>({...await original(),commit:'e'.repeat(40)});await assert.rejects(run(deps),{code:'E_EXTERNAL_ARTIFACT'});assert.equal(called,1);
 deps.receive=original;const originalSign=deps.sign;deps.sign=async()=>({...await originalSign(),bundleName:'com.example.wrong'});await assert.rejects(run(deps),{code:'E_SIGNING_VERIFY'});assert.equal(installed,1);deps.sign=originalSign;
 const aborted=new AbortController();aborted.abort();await assert.rejects(createExternalInstallPipeline(deps).run(task,{emit:async()=>{},signal:aborted.signal}),{code:'E_TASK_CANCELLED'});
 deps.device.install=async({emit})=>{await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:'0'.repeat(64)};};await assert.rejects(run(deps),{code:'E_INSTALL_VERIFY'});assert.equal(installed,1);
});
test('missing retained package can rebuild its pinned source at the same version without allocating another version',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-rebuild-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const raw=path.join(dir,'unsigned.hap'),signed=path.join(dir,'signed.hap');fs.writeFileSync(raw,'unsigned');fs.writeFileSync(signed,'signed');
 const identity={bundleName:'com.harmonyfactory.app.a0123456789abcdef',versionCode:1000001,versionName:'1.0.1'},cert='b'.repeat(64),base={...input,taskId:'original',artifact:identity};let allocations=0;
 const registry={ensureIdentity(){},ensureExternalIdentity:async()=>({...identity,certSha256:cert}),recordInstalled(){},store:{get:()=>base,latestSucceededVersion:()=>identity.versionCode}};
 const pipeline=createExternalInstallPipeline({registry,privateRoot:dir,allocatorFor:()=>({allocate:async()=>{allocations++;throw Error('no new version');}}),
  receive:async({identityPatch})=>{assert.deepEqual(identityPatch,identity);return {commit:sourceRef.commit,path:raw,bytes:8,sha256:hash('unsigned'),provenance:{commit:sourceRef.commit,identityPatch,originalAppScopeSha256:'c'.repeat(64),patchedAppScopeSha256:'d'.repeat(64),originalBuildProfileSha256:'e'.repeat(64),patchedBuildProfileSha256:'f'.repeat(64)}};},
  sign:async()=>({verified:true,unsignedSha256:hash('unsigned'),path:signed,sha256:hash('signed'),...identity}),verify:async()=>({verified:true,...identity,certSha256:cert}),
  device:{install:async({emit})=>{await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:hash('signed'),installedBundleName:identity.bundleName,installedVersionCode:identity.versionCode,installedVersionName:identity.versionName};}}});
 const result=await pipeline.run({...input,kind:'workspace_install',baseTaskId:'original',taskId:'install-b'},{emit:async()=>{}});assert.equal(result.versionCode,identity.versionCode);assert.equal(allocations,0);
});
test('admission rejects incomplete checks and reuses stable application identity',async t=>{
 const {createWorkspaceApi}=require('../src/workspace-api');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-admission-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=new TaskStore(dir);t.after(()=>store.close());let creates=0;
 const checks={version:1,commit:sourceRef.commit,issues:[],facts:{bundleName:null,bundleType:'app',versionCode:null,permissions:[],license:null},evidence:[],scope:{complete:false,scannedFiles:0,scannedBytes:0,manifestSha256:'f'.repeat(64),excludedDirectories:[],unscanned:['scan_limit'],reviewStatus:'unreviewed'}};
 const project={...sourceRef,name:'Example',inspection:{commit:sourceRef.commit,checks}};
 const registry={create:async()=>{creates++;return {appId:input.appId};}};
 const api=createWorkspaceApi({store,profile:{ownerId:'owner',deviceId:'device'},sessionService:{},env:{HARMONY_EXTERNAL_INSTALL_ENABLED:'1'},externalPipeline:{ready:true,run(){}},configLoader:()=>({devEcoHome:'x'}),registryFactory:()=>registry,catalogFactory:()=>({handle:async()=>project})});
 const req={ownerId:'owner',deviceId:'device',requestId:'r1',op:'projects.install',args:{id:sourceRef.id}};
 await assert.rejects(api.handle(req),{code:'E_SOURCE_INSPECT_REQUIRED'});assert.equal(creates,0);
 checks.scope.complete=true;checks.scope.unscanned=[];
 const [a,b]=await Promise.all([api.handle(req),api.handle(req)]);assert.equal(a.taskId,b.taskId);assert.equal(creates,1);
 await assert.rejects(api.handle({...req,ownerId:'other'}),{code:'E_AUTH_IDENTITY'});
 await assert.rejects(api.handle({...req,requestId:'other-request'}),{code:'E_EXTERNAL_INSTALL_BUSY'});
 store.transition(a.taskId,{state:'failed',stage:'failed',artifact:{installationPossible:true}});
 await assert.rejects(api.handle({...req,requestId:'retry-request'}),{code:'E_EXTERNAL_INSTALL_UNCERTAIN'});
 checks.issues.push({code:'E_SECRET_FILE',severity:'blocker',ruleId:'security.secret',path:'bad.key',summary:'仓库包含疑似密钥或本地配置文件。'});
 await assert.rejects(api.handle({...req,requestId:'r2'}),{code:'E_SOURCE_INSPECT_REQUIRED'});
});
test('registry pins baseline once, rejects mutation and preserves uncertain signing',async t=>{
 const {AppRegistry}=require('../src/app-registry');const root=fs.mkdtempSync(path.join(os.tmpdir(),'external-registry-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const scope={ownerId:'owner',deviceId:'device'}, cert='a'.repeat(64), appHash='b'.repeat(64);
 const runner={verifySignedHap:async({identity})=>({verified:true,...identity,certSha256:cert,appIdentifierSha256:appHash})};
 const opts={directory:path.join(root,'state'),workspaceRoot:path.join(root,'workspaces'),devEcoHome:root,runner};
 let registry=new AppRegistry(opts);const app=await registry.create({...scope,name:'示例',requestId:'new'});const record=registry.scoped(app.appId,scope);registry.update(record,{status:'ready',certSha256:cert});
 const project=path.join(registry.appsRoot,app.appId);fs.writeFileSync(path.join(project,'build-profile.json5'),'{}');const baseline=path.join(project,'entry/build/default/outputs/default/entry-default-signed.hap');fs.mkdirSync(path.dirname(baseline),{recursive:true});fs.writeFileSync(baseline,'baseline');
 const definition=await registry.ensureExternalIdentity(app.appId,scope);assert.equal(definition.baselineSha256,hash('baseline'));assert.equal(registry.get(app.appId,scope).externalBaseline,undefined);
 registry=new AppRegistry(opts);assert.equal((await registry.ensureExternalIdentity(app.appId,scope)).baselineSha256,hash('baseline'));
 fs.writeFileSync(baseline,'modified');await assert.rejects(registry.ensureExternalIdentity(app.appId,scope),{code:'E_APP_IDENTITY'});fs.writeFileSync(baseline,'baseline');
 registry.markExternalSigning(app.appId,scope,true);registry=new AppRegistry(opts);await assert.rejects(registry.ensureExternalIdentity(app.appId,scope),{code:'E_APP_IDENTITY'});
});
test('project status reports configured delivery separately from accepted task',async t=>{
 const {createWorkspaceApi}=require('../src/workspace-api');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ext-status-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new TaskStore(dir);t.after(()=>store.close());
 const env={HARMONY_EXTERNAL_INSTALL_ENABLED:'1'};const api=createWorkspaceApi({store,profile:{ownerId:'owner',deviceId:'device'},sessionService:{},env,externalPipeline:{ready:true,run(){}},catalogFactory:()=>({handle:async()=>({inspection:{checks:{scope:{complete:true},issues:[]}},next:'旧提示'})})});
 const req={ownerId:'owner',deviceId:'device',requestId:'status',op:'projects.status',args:{id:'project-1'}};let result=await api.handle(req);assert.deepEqual(result.delivery,{available:true,mode:'independent-debug'});assert(!result.next.includes('旧提示'));
 store.create({...input,requestId:'status-task'});result=await api.handle(req);assert.equal(result.delivery.appId,input.appId);assert.equal(typeof result.delivery.taskId,'string');env.HARMONY_EXTERNAL_INSTALL_ENABLED='0';result=await api.handle(req);assert.equal(result.delivery.available,false);assert.equal(result.delivery.reason,'E_EXTERNAL_INSTALL_UNAVAILABLE');
});
test('external admission blocks busy and uncertain installs across restart and before queued execution', t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'external-gate-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let store=new TaskStore(dir);
 const first=store.create(input).task;const scope={ownerId:'owner',deviceId:'device',appId:input.appId};
 assert.throws(()=>store.assertExternalAdmission(scope),{code:'E_EXTERNAL_INSTALL_BUSY'});
 const second=store.create({...input,requestId:'new-request',sourceRef:{...sourceRef,commit:'b'.repeat(40)}}).task;
 store.transition(first.taskId,{state:'running',stage:'installing',artifact:{installationPossible:true}});
 assert.throws(()=>store.assertExternalAdmission(scope),{code:'E_EXTERNAL_INSTALL_UNCERTAIN'});
 assert.throws(()=>store.assertRunnable(second),{code:'E_EXTERNAL_INSTALL_UNCERTAIN'});
 store.close();store=new TaskStore(dir);t.after(()=>store.close());
 assert.equal(store.get(first.taskId,'owner','device').state,'interrupted');
 assert.throws(()=>store.assertExternalAdmission(scope),{code:'E_EXTERNAL_INSTALL_UNCERTAIN'});
 assert.throws(()=>store.assertRunnable(store.get(second.taskId,'owner','device')),{code:'E_EXTERNAL_INSTALL_UNCERTAIN'});
 assert.doesNotThrow(()=>store.assertExternalAdmission({...scope,deviceId:'other'}));
});
test('owned artifacts are cleaned only after definite outcomes',async t=>{
 const {removeOwnedUnsigned}=require('../src/external-project-service');const {removeOwnedSigned}=require('../src/external-install-pipeline');
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'owned-external-'));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));const privateRoot=path.join(workspace,'external-artifacts');fs.mkdirSync(privateRoot,{mode:0o700});
 const baseline=path.join(workspace,'baseline.hap');fs.writeFileSync(baseline,'baseline');const task={...input,taskId:'task-owned'};
 const identity={bundleName:'com.harmonyfactory.app.a0123456789abcdef',versionCode:1000001,versionName:'1.0.1'},cert='b'.repeat(64);
 async function run(mode) {
  let unsignedPath,signedPath,installed=0;
  const deps={privateRoot,registry:{ensureIdentity:async()=>({...identity,certSha256:cert}),recordInstalled(){installed++;}},allocatorFor:()=>({allocate:async()=>identity}),
   receive:async()=>{const dir=fs.mkdtempSync(path.join(privateRoot,'external-'));const ownership={version:1,taskId:task.taskId,kind:'unsigned',nonce:'a'.repeat(64)};fs.writeFileSync(path.join(dir,'owner.json'),JSON.stringify(ownership));unsignedPath=path.join(dir,'entry-default-unsigned.hap');fs.writeFileSync(unsignedPath,'unsigned');return {commit:sourceRef.commit,path:unsignedPath,bytes:8,sha256:mode==='hash'?'0'.repeat(64):hash('unsigned'),ownership,provenance:{commit:sourceRef.commit,identityPatch:identity,originalAppScopeSha256:'c'.repeat(64),patchedAppScopeSha256:'d'.repeat(64),originalBuildProfileSha256:'e'.repeat(64),patchedBuildProfileSha256:'f'.repeat(64)}};},
   sign:async({received})=>{if(mode==='sign-uncertain')throw Object.assign(new Error(),{code:'E_EXTERNAL_SIGN_UNCERTAIN'});if(mode==='sign-retryable')throw Object.assign(new Error(),{code:'E_EXTERNAL_METADATA',retryable:true});const dir=fs.mkdtempSync(path.join(workspace,'external-sign-'));const ownership={version:1,taskId:task.taskId,appId:task.appId,unsignedSha256:received.sha256,nonce:'e'.repeat(64)};fs.writeFileSync(path.join(dir,'owner.json'),JSON.stringify(ownership));signedPath=path.join(dir,'output-signed.hap');fs.writeFileSync(signedPath,'signed');if(mode==='cleanup')fs.writeFileSync(path.join(dir,'unknown'),'keep');return {verified:true,unsignedSha256:received.sha256,path:signedPath,sha256:hash('signed'),ownership,...identity};},
   verify:async()=>({verified:mode!=='verify',...identity,certSha256:cert}),device:{install:async({emit})=>{await emit({stage:'installing'});if(mode==='device-uncertain')throw Object.assign(new Error(),{code:'E_DEVICE_TIMEOUT'});await emit({stage:'verifying'});return {receivedSha256:hash('signed'),installedBundleName:identity.bundleName,installedVersionCode:identity.versionCode,installedVersionName:identity.versionName};}},
   cleanup:async({received,signed})=>{if(signed)await removeOwnedSigned({workspace,task,received,signed});if(received)await removeOwnedUnsigned({privateRoot,path:received.path,ownership:received.ownership});}};
  let result;const stages=[];try{result=await createExternalInstallPipeline(deps).run(task,{emit:async event=>stages.push(event.stage)});assert(['success','cleanup'].includes(mode));}catch(e){assert(!['success','cleanup'].includes(mode));}
  return {unsignedPath,signedPath,result,stages,installed};
 }
 for(const mode of ['success','hash','verify']){const paths=await run(mode);assert.equal(fs.existsSync(paths.unsignedPath),false);if(paths.signedPath)assert.equal(fs.existsSync(paths.signedPath),false);}
 const pending=await run('cleanup');assert.equal(pending.result.cleanupPending,true);assert.equal(pending.result.cleanupCode,'E_EXTERNAL_CLEANUP');assert.equal(pending.installed,1);assert(pending.stages.includes('cleanup_warning'));assert.equal(fs.existsSync(pending.signedPath),true);
 const retry=await run('sign-retryable');assert.equal(retry.installed,0);assert.equal(fs.existsSync(retry.unsignedPath),false);
 for(const mode of ['sign-uncertain','device-uncertain']){const paths=await run(mode);assert.equal(paths.installed,0);assert.equal(fs.existsSync(paths.unsignedPath),true);if(paths.signedPath)assert.equal(fs.existsSync(paths.signedPath),true);}
 assert.equal(fs.readFileSync(baseline,'utf8'),'baseline');
});
test('bridge retry proof rejects forged or ambiguous responses',()=>{
 const {retryableBridgeCode}=require('../src/external-install-pipeline');
 const valid={ok:false,code:'E_EXTERNAL_METADATA',retryable:true};
 assert.equal(retryableBridgeCode(1,valid),'E_EXTERNAL_METADATA');
 for(const [exit,response] of [[0,valid],[null,valid],[2,valid],[1,{...valid,extra:'path'}],
   [1,{...valid,retryable:'true'}],[1,{...valid,code:'E_EXTERNAL_SIGN_TOOL'}],
   [1,{...valid,code:'E_EXTERNAL_METADATA;bad'}],[1,{...valid,ok:true}],[1,[]]])
   assert.equal(retryableBridgeCode(exit,response),null);
});
test('signed cleanup rejects altered marker and unrelated content',async t=>{
 const {removeOwnedSigned}=require('../src/external-install-pipeline');const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'signed-owner-'));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));const dir=fs.mkdtempSync(path.join(workspace,'external-sign-'));const task={taskId:'task-1',appId:'app-0123456789abcdef'},received={sha256:'a'.repeat(64)},ownership={version:1,taskId:task.taskId,appId:task.appId,unsignedSha256:received.sha256,nonce:'b'.repeat(64)},file=path.join(dir,'output-signed.hap');fs.writeFileSync(file,'signed');fs.writeFileSync(path.join(dir,'owner.json'),JSON.stringify(ownership));
 await assert.rejects(removeOwnedSigned({workspace,task,received,signed:{path:file,ownership:{...ownership,taskId:'different'}}}),{code:'E_EXTERNAL_CLEANUP'});
 fs.writeFileSync(path.join(dir,'other'),'keep');await assert.rejects(removeOwnedSigned({workspace,task,received,signed:{path:file,ownership}}),{code:'E_EXTERNAL_CLEANUP'});assert.equal(fs.readFileSync(file,'utf8'),'signed');
});
test('external resume revalidates retained signed package without building or signing again',async t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'external-resume-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const privateRoot=path.join(root,'external-artifacts'),folder=path.join(root,'external-sign-example');fs.mkdirSync(privateRoot);fs.mkdirSync(folder);const signed=path.join(folder,'output-signed.hap');fs.writeFileSync(signed,'signed');fs.writeFileSync(path.join(folder,'owner.json'),JSON.stringify({version:1,taskId:'task',appId:input.appId,unsignedSha256:'e'.repeat(64),nonce:'f'.repeat(64)}));const identity={bundleName:'com.example.app',versionCode:1,versionName:'1.0.0'},cert='b'.repeat(64),events=[];let rebuilt=0,recorded=0;const deps={privateRoot,registry:{ensureIdentity:async()=>({...identity,certSha256:cert}),recordInstalled(){recorded++;}},allocatorFor:()=>({allocate:async()=>{rebuilt++;}}),receive:async()=>{rebuilt++;},sign:async()=>{rebuilt++;},verify:async()=>({verified:true,...identity,certSha256:cert}),device:{install:async({emit})=>{await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:hash('signed'),installedBundleName:identity.bundleName,installedVersionCode:1,installedVersionName:'1.0.0'};}}};const task={...input,taskId:'task',stage:'resume_queued',artifact:{path:signed,sha256:hash('signed'),bytes:6,appId:input.appId,...identity,certSha256:cert,installationPossible:false}};const result=await createExternalInstallPipeline(deps).resume(task,{emit:async e=>events.push(e)});assert.equal(result.versionCode,1);assert.equal(rebuilt,0);assert.equal(recorded,1);assert(events.some(e=>e.stage==='verifying'));fs.writeFileSync(signed,'altered');await assert.rejects(createExternalInstallPipeline(deps).resume(task,{emit:async()=>{}}),{code:'E_RESUME_ARTIFACT'});});
