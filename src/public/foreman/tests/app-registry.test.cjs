'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {AppRegistry}=require('../src/app-registry');
const {createDynamicPipeline}=require('../src/pipeline-adapters');
const {TaskStore,validSourceRef}=require('../src/tasks');
const templateDir=path.resolve(__dirname,'../templates/personal-tool');
function setup(t,options={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harmony-app-registry-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const workspaceRoot=path.join(root,'workspaces'),directory=path.join(root,'state');
  const calls=[];
  const registry=new AppRegistry({directory,workspaceRoot,templateDir,devEcoHome:root,
    prepareSigning:options.prepareSigning|| (async ({project})=>{calls.push(['prepare',project]);return {status:'prepared'};}),
    runner:options.runner||{async build({workspace}){calls.push(['build',workspace]);return {hapPath:path.join(workspace,'fixture-signed.hap')};},
      async verifySignedHap({identity}){calls.push(['verify',identity.bundleName]);return {verified:true,
        bundleName:identity.bundleName,versionCode:identity.versionCode,versionName:identity.versionName,certSha256:'a'.repeat(64)};}}});
  return {root,directory,workspaceRoot,registry,calls};
}
const scope={ownerId:'owner',deviceId:'device'};

test('agent application inventory omits icons and keeps existing identities scoped',()=>{
  const registry=Object.create(AppRegistry.prototype);
  registry.data={apps:[{...scope,appId:'a',name:'A',bundleName:'com.example.a',versionCode:2,versionName:'1.0.2',iconDataUri:'large',installedVersionCode:3,installedVersionName:'1.0.3'},
    {ownerId:'other',deviceId:'device',appId:'private'}]};
  const result=registry.agentList(scope);assert.equal(result.items.length,1);assert.equal(result.items[0].versionCode,3);
  assert.equal(result.items[0].installation,'previously_verified');assert.equal(result.items[0].iconDataUri,undefined);
});

test('application continuation remembers its native session without changing its identity',async t=>{
  const {registry}=setup(t),app=await registry.create({...scope,name:'原生应用',requestId:'native-create'});
  registry.bindAgentSession(app.appId,scope,'native-session');
  const current=registry.get(app.appId,scope);
  assert.equal(current.agentSessionId,'native-session');assert.equal(current.bundleName,app.bundleName);
  assert.throws(()=>registry.bindAgentSession(app.appId,{ownerId:'other',deviceId:'device'},'foreign'),{code:'E_APP_NOT_FOUND'});
  assert.equal(registry.get(app.appId,scope).agentSessionId,'native-session');
});

test('private source task stores only scoped account and stable repository identifiers',()=>{
  const ref={id:'project-1',repository:'https://github.com/example/project',commit:'a'.repeat(40),subPath:'project',access:{platform:'github',accountId:'account',repositoryId:'42',mode:'bound'}};
  assert.equal(validSourceRef(ref),true);
  assert.equal(validSourceRef({...ref,access:{...ref.access,token:'secret'}}),false);
  assert.equal(validSourceRef({...ref,access:{...ref.access,platform:'gitcode'}}),false);
});

test('bound repository identity requires the existing ready application and exact stable binding',async()=>{
  const binding={appId:'app-123',platform:'github',accountId:'account',repositoryId:'42',fullName:'example/project',subPath:'project'};
  const source={repository:'https://github.com/example/project',commit:'a'.repeat(40),subPath:'project',access:{platform:'github',accountId:'account',repositoryId:'42',mode:'bound'}};
  let calls=0;const mock={scoped:()=>({status:'ready'}),ensureExternalIdentity:async(id,actor)=>{calls++;assert.equal(id,binding.appId);assert.deepEqual(actor,scope);return {bundleName:'existing',certSha256:'c'.repeat(64)};}};
  const resolve=(s=source,b=binding)=>AppRegistry.prototype.ensureBoundRepositoryIdentity.call(mock,'app-123',scope,()=>{},s,b);
  assert.equal((await resolve()).bundleName,'existing');assert.equal(calls,1);
  await assert.rejects(resolve({...source,access:{...source.access,repositoryId:'43'}}),{code:'E_APP_IDENTITY'});
  await assert.rejects(resolve({...source,subPath:'other'}),{code:'E_APP_IDENTITY'});
  mock.scoped=()=>({status:'draft'});await assert.rejects(resolve(),{code:'E_APP_IDENTITY'});assert.equal(calls,1);
});
test('first private import is bound to the platform repository id and app type',async()=>{
  const access={platform:'github',accountId:'account',repositoryId:'42',mode:'first'},source={repository:'https://github.com/example/project',commit:'a'.repeat(40),subPath:'project',access};
  const crypto=require('node:crypto'),key=crypto.createHash('sha256').update(JSON.stringify(['owner','device','github','account','42','project','app'])).digest('hex');let calls=0;
  const mock={scoped:()=>({status:'draft',requestId:'external-'+key}),ensureExternalIdentity:async()=>{calls++;return {bundleName:'retained'};}};
  const resolve=s=>AppRegistry.prototype.ensureNewRepositoryIdentity.call(mock,'app-0123456789abcdef',scope,()=>{},s);
  assert.equal((await resolve(source)).bundleName,'retained');await assert.rejects(resolve({...source,access:{...access,repositoryId:'43'}}),{code:'E_APP_IDENTITY'});assert.equal(calls,1);
});

test('atomic service draft adopts only its AGC-assigned package while keeping existing apps intact',async t=>{
  const assigned='com.atomicservice.1234567890123456789';let prepares=0;
  const prepareSigning=async({project,bundleType})=>{
    prepares++;assert.equal(bundleType,'atomicService');
    for(const [file,field] of [['app-definition.json',null],['AppScope/app.json5','app']]) {
      const target=path.join(project,file),doc=JSON.parse(fs.readFileSync(target));
      (field?doc[field]:doc).bundleName=assigned;fs.writeFileSync(target,JSON.stringify(doc));
    }
    return {status:'prepared',bundleName:assigned,bundleType};
  };
  const runner={async build(){return {hapPath:'fixture'};},async verifySignedHap({identity}){return {...identity,verified:true,certSha256:'a'.repeat(64)};}};
  const {registry,workspaceRoot}=setup(t,{prepareSigning,runner});
  const existing=await registry.create({...scope,name:'原应用',requestId:'old'});
  const before=JSON.stringify(registry.scoped(existing.appId,scope));
  const draft=await registry.create({...scope,name:'元服务',requestId:'atomic',bundleType:'atomicService'});
  assert.equal(draft.bundleName,'com.harmonyfactory.app.a'+draft.appId.slice(4));
  const module=JSON.parse(fs.readFileSync(path.join(workspaceRoot,'apps',draft.appId,'entry/src/main/module.json5')));
  assert.equal(module.module.installationFree,true);
  const result=await registry.ensureIdentity(draft.appId,scope);
  assert.equal(result.bundleName,assigned);assert.equal(result.bundleType,'atomicService');
  assert.equal(registry.get(draft.appId,scope).bundleName,assigned);
  await registry.ensureIdentity(draft.appId,scope);assert.equal(prepares,1);
  assert.equal(JSON.stringify(registry.scoped(existing.appId,scope)),before);
  await assert.rejects(registry.create({...scope,name:'错类型',requestId:'wrong',bundleType:'other'}),{code:'E_APP_INPUT'});
});
test('interrupted preparation requires local proof and keeps the same application',async t=>{
  const calls=[];
  const prepare=async input=>{assert.deepEqual(input.source,{kind:'created'});calls.push(['prepare',input.appId]);return {status:'prepared'};};
  prepare.recover=async input=>{assert.deepEqual(input.source,{kind:'created'});calls.push(['proof',input.appId]);return {status:'prepared'};};
  const {registry,directory,workspaceRoot,root}=setup(t,{prepareSigning:prepare});
  const app=await registry.create({...scope,name:'恢复',requestId:'recover'});
  registry.update(registry.scoped(app.appId,scope),{status:'preparing'});
  const restarted=new AppRegistry({directory,workspaceRoot,templateDir,devEcoHome:root,prepareSigning:prepare,runner:registry.runner});
  const resolved=await restarted.ensureIdentity(app.appId,scope);
  assert.equal(resolved.bundleName,app.bundleName);
  assert.deepEqual(calls,[['proof',app.appId],['prepare',app.appId]]);
});
test('uncertain recovery never starts another signing attempt',async t=>{
  let attempts=0;
  const prepare=async()=>{attempts++;return {status:'prepared'};};
  prepare.recover=async()=>{throw Object.assign(new Error(),{code:'E_AGC_UNCERTAIN'});};
  const {registry}=setup(t,{prepareSigning:prepare});
  const app=await registry.create({...scope,name:'待核对',requestId:'uncertain'});
  registry.update(registry.scoped(app.appId,scope),{status:'preparing'});
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_AGC_UNCERTAIN'});
  assert.equal(attempts,0);assert.equal(registry.get(app.appId,scope).status,'preparing');
});
test('metadata create is fast draft and each app gets a distinct stable project and one-time identity pin',async t=>{
  const {registry,calls,workspaceRoot}=setup(t);
  const first=await registry.create({...scope,name:'记事本',requestId:'req-1'});
  const again=await registry.create({...scope,name:'记事本',requestId:'req-1'});
  await assert.rejects(registry.create({...scope,name:'其它',requestId:'req-1'}),{code:'E_APP_REQUEST_CONFLICT'});
  const second=await registry.create({...scope,name:'计时器',requestId:'req-2'});
  assert.equal(first.status,'draft');assert.equal(again.appId,first.appId);
  assert.equal(first.bundleName,'com.hespercraft.generated.a'+first.appId.slice(4));
  assert.match(first.appId,/^app-[a-f0-9]{16}$/);assert.notEqual(first.bundleName,second.bundleName);
  assert.equal(calls.length,0);
  const project=path.join(workspaceRoot,'apps',first.appId);
  const definition=JSON.parse(fs.readFileSync(path.join(project,'app-definition.json'),'utf8'));
  assert.deepEqual(Object.keys(definition),['version','appId','bundleName','name','createdAt']);
  assert.equal(definition.bundleName,first.bundleName);
  assert.equal(JSON.parse(fs.readFileSync(path.join(project,'AppScope/app.json5'),'utf8')).app.bundleName,first.bundleName);
  const appStrings=JSON.parse(fs.readFileSync(path.join(project,'AppScope/resources/base/element/string.json'),'utf8')).string;
  const entryStrings=JSON.parse(fs.readFileSync(path.join(project,'entry/src/main/resources/base/element/string.json'),'utf8')).string;
  assert.equal(appStrings.find(item=>item.name==='app_name').value,'记事本');
  assert.equal(entryStrings.find(item=>item.name==='EntryAbility_label').value,'记事本');
  assert.equal(entryStrings.find(item=>item.name==='module_desc').value,'记事本');
  assert.equal(entryStrings.find(item=>item.name==='EntryAbility_desc').value,'记事本应用');
  assert.throws(()=>registry.get(first.appId,{ownerId:'owner',deviceId:'other'}),{code:'E_APP_NOT_FOUND'});
  const stages=[];const identity=await registry.ensureIdentity(first.appId,scope,stage=>{stages.push(stage)});
  assert.deepEqual(stages,['signing_identity','building_identity','verifying_identity']);
  assert.equal(identity.certSha256,'a'.repeat(64));assert.equal(registry.get(first.appId,scope).status,'ready');
  assert.equal(identity.displayName,'记事本');
  await registry.ensureIdentity(first.appId,scope);assert.equal(calls.length,3);
  assert.equal(registry.list(scope).items.length,2);
  assert.equal(registry.list({ownerId:'owner',deviceId:'other'}).items.length,0);
});

test('failed first identity attempt is persisted and never regenerated',async t=>{
  let calls=0;const {registry}=setup(t,{prepareSigning:async()=>{calls++;throw Object.assign(new Error('private'),{code:'E_APP_SIGNING'});}});
  const app=await registry.create({...scope,name:'失败样例',requestId:'fail'});
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_APP_SIGNING'});
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_APP_SIGNING'});
  assert.equal(calls,1);assert.equal(registry.get(app.appId,scope).status,'failed');
});

test('missing signing prerequisite keeps the same draft identity for recovery',async t=>{
  let calls=0;
  const {registry,workspaceRoot}=setup(t,{prepareSigning:async()=>{
    calls++;
    if(calls===1) throw Object.assign(new Error('private'),{code:'E_AUTH_REQUIRED'});
    return {status:'prepared'};
  }});
  const app=await registry.create({...scope,name:'待授权应用',requestId:'auth'});
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_AUTH_REQUIRED'});
  assert.equal(registry.get(app.appId,scope).status,'draft');
  assert.equal(registry.get(app.appId,scope).errorCode,'E_AUTH_REQUIRED');
  assert.equal((await registry.ensureIdentity(app.appId,scope)).bundleName,app.bundleName);
  assert.equal(calls,2);
  assert.equal(registry.get(app.appId,scope).errorCode,undefined);
  assert.equal(fs.existsSync(path.join(workspaceRoot,'apps',app.appId,'.factory-signing-attempted')),false);
});

test('signing attempt marker forbids automatic recovery even after a preflight-looking error',async t=>{
  let calls=0;
  const {registry,workspaceRoot}=setup(t,{prepareSigning:async ({project})=>{
    calls++;
    fs.writeFileSync(path.join(project,'.factory-signing-attempted'),'attempted');
    throw Object.assign(new Error('private'),{code:'E_AUTH_REQUIRED'});
  }});
  const app=await registry.create({...scope,name:'签名状态不明',requestId:'attempted'});
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_AUTH_REQUIRED'});
  assert.equal(registry.get(app.appId,scope).status,'failed');
  await assert.rejects(registry.ensureIdentity(app.appId,scope),{code:'E_AUTH_REQUIRED'});
  assert.equal(calls,1);
  assert.equal(fs.existsSync(path.join(workspaceRoot,'apps',app.appId,'.factory-signing-attempted')),true);
});

test('dynamic pipeline uses per-app ledgers and scoped registry identity without device calls',async t=>{
  const {registry,root,workspaceRoot}=setup(t);const a=await registry.create({...scope,name:'A',requestId:'a'});
  const b=await registry.create({...scope,name:'B',requestId:'b'});
  const config={version:1,workspaceRoot:path.join(root,'tasks'),defaultAppId:'legacy',
    identities:{legacy:{templateDir,buildProfilePath:path.join(root,'legacy-profile'),bundleName:'com.example.legacy',versionCode:1,versionName:'1.0.1'}},
    devEcoHome:root,hdcTarget:'127.0.0.1:7101'};
  const pipeline=createDynamicPipeline(config,registry,{runner:{},device:{}});
  const ia=await pipeline.identityResolver(a.appId,{taskId:'task-a',...scope});
  const ib=await pipeline.identityResolver(b.appId,{taskId:'task-b',...scope});
  assert.equal(ia.versionCode,1000001);assert.equal(ib.versionCode,1000001);
  assert.equal(ia.displayName,'A');assert.equal(ib.displayName,'B');
  assert.notEqual(ia.templateDir,ib.templateDir);assert.notEqual(ia.buildProfilePath,ib.buildProfilePath);
  const ia2=await pipeline.identityResolver(a.appId,{taskId:'task-a2',...scope});
  assert.equal(ia2.versionCode,1000002);
  assert.equal((await pipeline.identityResolver(a.appId,{taskId:'task-a',resume:true,...scope})).versionCode,1000001);
  await assert.rejects(pipeline.identityResolver(a.appId,{taskId:'missing',resume:true,...scope}),{code:'E_VERSION_LEDGER'});
  assert(fs.existsSync(path.join(workspaceRoot,'apps',a.appId,'version-ledger.json')));
  await assert.rejects(pipeline.identityResolver(a.appId,{taskId:'wrong',ownerId:'owner',deviceId:'other'}),{code:'E_APP_NOT_FOUND'});
});

test('installed results update public app history without exposing private identity fields',async t=>{
  const {registry,directory,workspaceRoot,root}=setup(t);
  const app=await registry.create({...scope,name:'公开',requestId:'app'});await registry.ensureIdentity(app.appId,scope);
  const store=new TaskStore(path.join(root,'jobs'));registry.store=store;
  const task=store.create({...scope,requestId:'task',text:'创建',appId:app.appId}).task;
  const done=store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{bundleName:app.bundleName,versionCode:1000001,versionName:'1.0.1'}});
  registry.recordInstalled(done,done.result);
  const view=registry.get(app.appId,scope);
  assert.equal(view.lastTaskId,task.taskId);assert.equal(view.versionCode,1000001);
  assert.equal(registry.versions(app.appId,scope).items.length,1);
  assert(!JSON.stringify(view).includes(directory));assert(!JSON.stringify(view).includes(workspaceRoot));
  store.close();
});
test('external app and version views expose only matching installed pinned source in owner scope',async t=>{
  const {registry,root}=setup(t);
  const app=await registry.create({...scope,name:'外部应用',requestId:'external-app'});
  const other=await registry.create({...scope,name:'其它应用',requestId:'other-app'});
  const store=new TaskStore(path.join(root,'jobs'));registry.store=store;
  const sourceRef={id:'public-project',repository:'https://github.com/example/public-project.git',commit:'a'.repeat(40),subPath:'app'};
  const task=store.create({...scope,requestId:'external-task',text:'安装外部应用',kind:'external_install',appId:app.appId,sourceRef}).task;
  const identity={appId:app.appId,bundleName:app.bundleName,versionCode:1000001,versionName:'1.0.1'};
  const done=store.transition(task.taskId,{state:'succeeded',stage:'succeeded',artifact:identity,result:{...identity,privatePath:'C:/private/output.hap'}});
  registry.recordInstalled(done,done.result);
  const view=registry.get(app.appId,scope);
  assert.equal(view.origin,'external');assert.deepEqual(view.sourceRef,sourceRef);
  assert.equal(view.sourceAvailable,false);
  assert.deepEqual(registry.list(scope).items.find(item=>item.appId===app.appId).sourceRef,sourceRef);
  assert.deepEqual(registry.versions(app.appId,scope).items[0].sourceRef,sourceRef);
  assert.equal(registry.get(other.appId,scope).sourceRef,undefined);
  assert.equal(registry.list({ownerId:'owner',deviceId:'other'}).items.length,0);
  assert.throws(()=>registry.versions(app.appId,{ownerId:'other',deviceId:'device'}),{code:'E_APP_NOT_FOUND'});
  assert(!JSON.stringify(view).includes('C:/private'));
  registry.update(registry.scoped(app.appId,scope),{installedVersionCode:1000002,installedVersionName:'1.0.2'});
  assert.equal(registry.get(app.appId,scope).sourceRef,undefined);
  store.close();
});
test('external source projection rejects forged task identity and credential-like repository paths',async t=>{
  const {registry,root}=setup(t);
  const app=await registry.create({...scope,name:'外部应用',requestId:'external-app'});
  const store=new TaskStore(path.join(root,'jobs'));registry.store=store;
  const sourceRef={id:'project',repository:'https://github.com/example/project.git',commit:'a'.repeat(40),subPath:''};
  const task=store.create({...scope,requestId:'external-task',text:'安装',kind:'external_install',appId:app.appId,sourceRef}).task;
  const identity={appId:app.appId,bundleName:app.bundleName,versionCode:1000001,versionName:'1.0.1'};
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',artifact:identity,result:{...identity}});
  const raw=store.data.tasks.find(item=>item.taskId===task.taskId);
  raw.result.versionCode=1000002;
  assert.equal(registry.get(app.appId,scope).sourceRef,undefined);
  raw.result.versionCode=1000001;raw.sourceRef.repository='https://github.com/token-secret/project.git';
  assert.equal(registry.get(app.appId,scope).sourceRef,undefined);
  raw.sourceRef.repository='https://github.com/example/project.git';raw.result.appId='app-forged';
  assert.equal(registry.get(app.appId,scope).sourceRef,undefined);
  assert.equal(registry.versions(app.appId,scope).items.length,0);
  store.close();
});
test('existing authorized app imports as read-only identity without signing or project replacement',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harmony-legacy-registry-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let prepared=0;
  const identity={bundleName:'com.harmonyfactory.personallab',versionCode:1000004,versionName:'1.0.4',
    certSha256:'b'.repeat(64),templateDir,buildProfilePath:path.join(root,'existing-profile')};
  const registry=new AppRegistry({directory:path.join(root,'state'),workspaceRoot:path.join(root,'workspaces'),
    templateDir,devEcoHome:root,legacyIdentities:{existing:identity},legacyScope:scope,
    prepareSigning:async()=>{prepared++;throw Error('must not run');},runner:{}});
  assert.equal(registry.list(scope).items[0].appId,'existing');
  const resolved=await registry.ensureIdentity('existing',scope);
  assert.equal(resolved.certSha256,identity.certSha256);assert.equal(resolved.buildProfilePath,identity.buildProfilePath);
  assert.equal(prepared,0);assert.equal(fs.existsSync(path.join(root,'workspaces','apps','existing')),false);
  assert(!JSON.stringify(registry.get('existing',scope)).includes(identity.buildProfilePath));
});
test('legacy app view derives latest verified installed version and source baseline from scoped tasks',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harmony-legacy-view-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new TaskStore(path.join(root,'jobs'));
  const identity={bundleName:'com.harmonyfactory.personallab',versionCode:1000001,versionName:'1.0.1',
    certSha256:'b'.repeat(64),templateDir,buildProfilePath:path.join(root,'existing-profile')};
  const registry=new AppRegistry({directory:path.join(root,'state'),workspaceRoot:path.join(root,'workspaces'),
    templateDir,devEcoHome:root,legacyIdentities:{existing:identity},legacyScope:scope,store,runner:{}});
  const task=store.create({...scope,requestId:'installed',text:'计时器',kind:'create',appId:'existing'}).task;
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',workspace:'private-workspace',
    artifact:{appId:'existing',bundleName:identity.bundleName,versionCode:1000005,versionName:'1.0.5',
      certSha256:identity.certSha256,sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}]},
    result:{bundleName:identity.bundleName,versionCode:1000005,versionName:'1.0.5',summary:'已验证安装'}});
  const view=registry.get('existing',scope);
  assert.equal(view.versionCode,1000005);assert.equal(view.versionName,'1.0.5');
  assert.equal(view.lastTaskId,task.taskId);assert.equal(view.sourceAvailable,true);
  assert.equal(registry.list(scope).items[0].versionCode,1000005);
  assert.deepEqual(await registry.handle({op:'apps.open',args:{appId:'existing'},requestId:'open',...scope}),
    {bundleName:identity.bundleName});
  assert.equal(registry.list({ownerId:'owner',deviceId:'other'}).items.length,0);
  assert.throws(()=>registry.get('existing',{ownerId:'owner',deviceId:'other'}),{code:'E_APP_NOT_FOUND'});
  store.close();
});
test('apps expose only their own bounded PNG icon and paginate by actual wire bytes',async t=>{
  const {registry,workspaceRoot}=setup(t);
  const created=[];
  for(let i=0;i<20;i++) created.push(await registry.create({...scope,name:'应用 '+i,requestId:'icon-'+i}));
  const firstIcon=registry.get(created[0].appId,scope).iconDataUri;
  assert(firstIcon?.startsWith('data:image/png;base64,'));
  assert.equal(Buffer.from(firstIcon.slice('data:image/png;base64,'.length),'base64').subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const items=[];let afterSeq=0,hasMore=true;
  while(hasMore){const page=registry.list(scope,{afterSeq,limit:20});
    assert(page.items.length>0);assert(page.items.length<=20);
    assert(Buffer.byteLength(JSON.stringify(page),'utf8')<=18000);
    items.push(...page.items);afterSeq=page.nextCursor;hasMore=page.hasMore;}
  assert.equal(items.length,20);assert.equal(new Set(items.map(item=>item.appId)).size,20);
  assert(items.every(item=>item.iconDataUri===firstIcon));
  const icon=path.join(workspaceRoot,'apps',created[0].appId,'AppScope/resources/base/media/app_icon.png');
  fs.writeFileSync(icon,'NOT_PNG');
  assert.equal(registry.get(created[0].appId,scope).iconDataUri,undefined);
  fs.writeFileSync(icon,Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(4096)]));
  assert.equal(registry.get(created[0].appId,scope).iconDataUri,undefined);
  assert(!JSON.stringify(registry.get(created[0].appId,scope)).includes(workspaceRoot));
});
test('legacy icons use the authorized template and reject linked icon files',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harmony-legacy-icon-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const allowed=path.join(root,'authorized');
  fs.cpSync(templateDir,allowed,{recursive:true});
  const identity={bundleName:'com.example.legacy',versionCode:1,versionName:'1.0.1',
    certSha256:'a'.repeat(64),templateDir:allowed,buildProfilePath:path.join(root,'profile')};
  const registry=new AppRegistry({directory:path.join(root,'state'),workspaceRoot:path.join(root,'workspaces'),
    templateDir,devEcoHome:root,legacyIdentities:{legacy:identity},legacyScope:scope,runner:{}});
  assert(registry.get('legacy',scope).iconDataUri?.startsWith('data:image/png;base64,'));
  const icon=path.join(allowed,'AppScope/resources/base/media/app_icon.png');
  const other=path.join(root,'other.png');fs.copyFileSync(icon,other);fs.unlinkSync(icon);
  try {fs.symlinkSync(other,icon,'file');assert.equal(registry.get('legacy',scope).iconDataUri,undefined);}
  catch(error){if(error.code!=='EPERM')throw error;}
});
test('apps.list searches public names and bundle names with filtered seq pagination',async t=>{
  const {registry}=setup(t);
  const a=await registry.create({...scope,name:'记事本 A',requestId:'search-a'});
  await registry.create({...scope,name:'计时器',requestId:'search-b'});
  const c=await registry.create({...scope,name:'记事本 C',requestId:'search-c'});
  const first=registry.list(scope,{query:'  记事本  ',limit:1});
  assert.deepEqual(first.items.map(item=>item.appId),[a.appId]);assert.equal(first.hasMore,true);
  const second=registry.list(scope,{query:'记事本',afterSeq:first.nextCursor,limit:1});
  assert.deepEqual(second.items.map(item=>item.appId),[c.appId]);assert.equal(second.hasMore,false);
  const byBundle=await registry.handle({op:'apps.list',args:{query:c.bundleName.toUpperCase()},requestId:'search-bundle',...scope});
  assert.deepEqual(byBundle.items.map(item=>item.appId),[c.appId]);
  assert.equal(registry.list(scope,{query:'找不到'}).items.length,0);
  assert.equal(registry.list({ownerId:'owner',deviceId:'other'},{query:'记事本'}).items.length,0);
  assert.throws(()=>registry.list(scope,{query:'x'.repeat(101)}),{code:'E_APP_PAGE'});
  assert.throws(()=>registry.list(scope,{query:123}),{code:'E_APP_PAGE'});
});

 test('stock template artwork is identified without replacing developer icons',async t=>{
 const {registry,workspaceRoot}=setup(t),app=await registry.create({...scope,name:'Stock',requestId:'stock-icon'});
 assert.equal(registry.get(app.appId,scope).iconKind,'template');
 const file=path.join(workspaceRoot,'apps',app.appId,'AppScope/resources/base/media/app_icon.png');
 assert(fs.existsSync(file));fs.appendFileSync(file,Buffer.from([0]));
 assert.equal(registry.get(app.appId,scope).iconKind,'custom');
});
