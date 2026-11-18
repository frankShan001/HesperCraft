const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {AgentFactoryTools}=require('../src/agent-factory-tools');
test('a lease revoked during identity verification cannot accept a late native signing task',async t=>{
 const {TaskStore}=require('../src/tasks'),crypto=require('node:crypto');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-fence-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new TaskStore(root);t.after(()=>store.close());let revoked=false,started,release;
 const began=new Promise(resolve=>started=resolve),identity={bundleName:'com.example.fixture',versionCode:1000003,versionName:'1.0.3'};
 const scope={ownerId:'owner',deviceId:'phone',sessionId:'session',studio:{projectId:'project-fixture',workspaceId:'workspace-fixture',executionId:'execution-fixture',fence:1}},appId='app-1234567890abcdef';
 const body=Buffer.from('unsigned'),artifact='a'.repeat(40)+'.hap';fs.mkdirSync(path.join(root,'agent-artifacts'));fs.writeFileSync(path.join(root,'agent-artifacts',artifact),body);
 const studioStore={assertExecution(){if(revoked)throw Object.assign(Error('revoked'),{code:'E_STUDIO_REVOKED'});},get:()=>({appId,projectId:scope.studio.projectId}),workspace:()=>({workspaceId:scope.studio.workspaceId})};
 const registry={ensureExternalIdentity:()=>{started();return new Promise(resolve=>release=()=>resolve(identity));}};
 const tools=new AgentFactoryTools({store,studioStore,registry,deviceGate:{assertTaskAdmission(){}},pipeline:{privateRoot:root,signPrepared(){assert.fail('must not sign after revocation');}}});
 tools.save(tools.projectFile(scope,'project'),{appId,directory:'project',reservationId:'native-fixture',identity});
 const pending=tools.handle({name:'harmony_project_install',args:{directory:'project',buildId:'build-fixture'},exported:{artifact,buildId:'build-fixture',projectId:scope.studio.projectId,bytes:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex')}},scope,()=>{});
 await began;revoked=true;release();await assert.rejects(pending,{code:'E_STUDIO_REVOKED'});
 assert.equal(store.list(scope.ownerId,scope.deviceId).length,0);
});
test('verified native packages expose ready evidence before deferred delivery so Push can be queued',async t=>{
 const crypto=require('node:crypto'),{TaskStore}=require('../src/tasks'),{snapshot}=require('../src/client'),{notificationForTask}=require('../src/notifications/notification-service');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-ready-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new TaskStore(root);t.after(()=>store.close());
 const scope={ownerId:'owner',deviceId:'phone',sessionId:'session'},appId='app-1234567890abcdef';
 const identity={bundleName:'com.example.fixture',versionCode:1000003,versionName:'1.0.3'},certSha256='c'.repeat(64);
 const body=Buffer.from('unsigned'),unsignedSha256=crypto.createHash('sha256').update(body).digest('hex'),artifact='a'.repeat(40)+'.hap';
 fs.mkdirSync(path.join(root,'agent-artifacts'));fs.writeFileSync(path.join(root,'agent-artifacts',artifact),body);
 const signedPath=path.join(root,'signed.hap'),signedBody=Buffer.from('officially verified fixture');fs.writeFileSync(signedPath,signedBody);
 const signed={path:signedPath,sha256:crypto.createHash('sha256').update(signedBody).digest('hex'),unsignedSha256,verified:true};
 const registry={ensureExternalIdentity:async()=>({...identity,certSha256}),scoped:()=>({installedVersionCode:1000002})};
 const tools=new AgentFactoryTools({store,registry,deviceGate:{assertTaskAdmission(){}},pipeline:{privateRoot:root,signPrepared:async()=>signed,verifyPrepared:async()=>({...identity,certSha256,verified:true})},packageDelivery:{deliver:async()=>{throw Object.assign(Error('deferred'),{code:'E_PACKAGE_DOWNLOAD_PENDING'});}}});
 tools.save(tools.projectFile(scope,'project'),{appId,directory:'project',reservationId:'native-fixture',identity});
 const original=store.transition.bind(store),ready=[];
 store.transition=(...args)=>{const value=original(...args);if(value.stage==='transferring')ready.push(snapshot(value,''));return value;};
 const result=await tools.handle({name:'harmony_project_install',args:{directory:'project',hap:'unsigned.hap'},exported:{artifact,bytes:body.length,sha256:unsignedSha256}},scope,()=>{});
 assert.equal(result.status,'waiting_download');assert.equal(ready.length,1);assert.equal(ready[0].artifactReady,true);
 assert.equal(notificationForTask(ready[0]).kind,'artifact_ready');
 assert.equal(store.findRequest(scope.ownerId,scope.deviceId,'native-fixture').state,'waiting_download');
});
test('native project preparation exposes full unsigned project source and no signing inputs or private journals',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'agent-factory-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const template=path.join(root,'template');fs.mkdirSync(path.join(template,'AppScope'),{recursive:true});fs.mkdirSync(path.join(template,'entry','src'),{recursive:true});
 fs.writeFileSync(path.join(template,'AppScope/app.json5'),'{app:{bundleName:"com.example.app",versionCode:100,versionName:"1.0.0"}}');
 fs.writeFileSync(path.join(template,'entry/src/native.ets'),'source');fs.writeFileSync(path.join(template,'entry/build-profile.json5'),'{apiType:"stageMode"}');fs.writeFileSync(path.join(template,'signing-journal.json'),'private');
 const profile=path.join(root,'profile.json5');fs.writeFileSync(profile,'{app:{signingConfigs:[{password:"secret"}],products:[{name:"default",signingConfig:"private"}]}}');
 const registry={appsRoot:path.join(root,'apps'),create:async()=>({appId:'app-1234567890abcdef'}),ensureExternalIdentity:async()=>({templateDir:template,buildProfilePath:profile,bundleName:'com.example.app',versionCode:100,versionName:'1.0.0'})};
 const tools=new AgentFactoryTools({store:{directory:root},registry});
 const result=await tools.handle({name:'harmony_project_prepare',id:'prepare',args:{name:'计时器',directory:'projects/timer'}},{ownerId:'o',deviceId:'d',sessionId:'s'},()=>{});
 assert.equal(result.ok,true);assert(result.files.some(f=>f.path==='entry/src/native.ets'));assert(result.files.some(f=>f.path==='entry/build-profile.json5'));assert(!result.files.some(f=>f.path==='signing-journal.json'));
 const build=Buffer.from(result.files.find(f=>f.path==='build-profile.json5').contentBase64,'base64').toString();assert(!build.includes('secret'));assert(!build.includes('signingConfig'));
 await assert.rejects(tools.handle({name:'harmony_project_prepare',args:{name:'bad',directory:'../escape'}},{ownerId:'o',deviceId:'d',sessionId:'s'},()=>{}),{code:'E_AGENT_PROJECT'});
});

test('verified delivery permits the next version while failed or interrupted possible installs remain blocked',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'agent-next-version-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const scope={ownerId:'owner',deviceId:'phone',sessionId:'session'},appId='app-1234567890abcdef';
 const registry={appsRoot:path.join(root,'apps'),ensureExternalIdentity:async()=>({bundleName:'com.example.app',versionCode:100,versionName:'1.0.0'})};
 let previous;const tools=new AgentFactoryTools({store:{directory:root,findRequest:()=>previous},registry});tools.seed=async()=>[];
 const file=tools.projectFile(scope,'project'),call={name:'harmony_project_prepare',id:'prepare',args:{name:'App',directory:'project',appId}};
 const original={appId,directory:'project',reservationId:'prior',identity:{bundleName:'com.example.app',versionCode:100,versionName:'1.0.0'}};
 tools.save(file,original);const first=await tools.handle(call,scope,()=>{});
 for(const state of ['failed','interrupted']){
  tools.save(file,original);previous={state,artifact:{installationPossible:true}};
  await assert.rejects(tools.handle(call,scope,()=>{}),{code:'E_APP_INSTALL_UNCERTAIN'});
  assert.equal(tools.load(file).reservationId,'prior');
 }
 tools.save(file,original);previous={state:'succeeded',artifact:{installationPossible:true}};
 const next=await tools.handle(call,scope,()=>{});
 assert.equal(next.ok,true);assert.equal(next.appId,appId);assert.equal(next.identity.bundleName,'com.example.app');
 assert(next.identity.versionCode>first.identity.versionCode);
 assert.notEqual(tools.load(file).reservationId,'prior');
});
