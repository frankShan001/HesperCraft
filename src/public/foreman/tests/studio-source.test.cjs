'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {StudioStore,scopeKey}=require('../../control-plane/src/studio-store.cjs');
const {bindBuild,withSource}=require('../src/studio-source');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-source-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new StudioStore(root),scope={ownerId:'owner',deviceId:'phone'},appId='app-fixture';
 const p=store.create(scope,{name:'Fixture',requestId:'fixture',appId}),w=store.workspace(scope,p.projectId);
 const work=path.join(w.path,'project');fs.mkdirSync(path.join(work,'AppScope'),{recursive:true});
 fs.writeFileSync(path.join(work,'AppScope/app.json5'),JSON.stringify({app:{bundleName:'com.example.fixture',versionCode:1000001,versionName:'1.0.1'}}));
 fs.writeFileSync(path.join(work,'main.ets'),'source-v1');
 const snap=store.checkpoint(scope,p.projectId,w.workspaceId);
 const build={buildId:'build-fixture',scope:scopeKey(scope),projectId:p.projectId,workspaceId:w.workspaceId,appId,executionId:'execution-fixture',fence:1,snapshotId:snap.snapshotId,sourceSha256:snap.sha256,sha256:'a'.repeat(64),bytes:123,state:'completed'};
 store.transaction(s=>{s.builds.push(build);return null;});
 scope.studio={projectId:p.projectId,workspaceId:w.workspaceId,executionId:build.executionId,fence:1};
 const exported={buildId:build.buildId,projectId:p.projectId,snapshotId:snap.snapshotId,sha256:build.sha256,bytes:123};
 const ref=bindBuild(store,scope,appId,exported),task={taskId:'task-fixture',...scope,kind:'workspace_install',state:'succeeded',appId,
  artifact:{appId,bundleName:'com.example.fixture',versionCode:1000001,versionName:'1.0.1',unsignedSha256:build.sha256,nativeSourceRef:ref}};
 return {store,scope,appId,p,w,work,build,snap,exported,task};
}
test('native source export reads the exact formal snapshot after the live workspace changes',async t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.work,'main.ets'),'later-unbuilt-source');
 const source=await withSource(f.store,f.task,f.scope,root=>fsp.readFile(path.join(root,'main.ets'),'utf8'));
 assert.equal(source,'source-v1');
 const raw=path.join(f.store.snapshot(f.scope,f.p.projectId,f.snap.snapshotId).path,'project/main.ets');fs.chmodSync(raw,0o600);fs.writeFileSync(raw,'tampered');
 await assert.rejects(withSource(f.store,f.task,f.scope,()=>assert.fail('must not export changed source')),{code:'E_SOURCE_CHANGED'});
});
test('wrong owner, app, fence, unsigned artifact or extra source cannot acquire a native baseline',async t=>{
 const f=fixture(t);
 assert.throws(()=>bindBuild(f.store,{...f.scope,ownerId:'other'},f.appId,f.exported),{code:'E_SOURCE_TASK'});
 assert.throws(()=>bindBuild(f.store,{...f.scope,studio:{...f.scope.studio,fence:2}},f.appId,f.exported),{code:'E_SOURCE_TASK'});
 assert.throws(()=>bindBuild(f.store,f.scope,'other-app',f.exported),{code:'E_SOURCE_TASK'});
 await assert.rejects(withSource(f.store,{...f.task,artifact:{...f.task.artifact,unsignedSha256:'b'.repeat(64)}},f.scope,()=>assert.fail()),{code:'E_SOURCE_TASK'});
 const dir=path.join(f.store.snapshot(f.scope,f.p.projectId,f.snap.snapshotId).path,'project');fs.chmodSync(dir,0o700);fs.writeFileSync(path.join(dir,'injected.ets'),'not-built');
 await assert.rejects(withSource(f.store,f.task,f.scope,()=>assert.fail()),{code:'E_SOURCE_CHANGED'});
});
test('the source service exports a native delivery without inventing a Git reference or a legacy base task',async t=>{
 const f=fixture(t);f.task.result={appId:f.appId,bundleName:'com.example.fixture',versionCode:1000001,versionName:'1.0.1'};
 const {SourceService}=require('../src/source-service');
 const service=new SourceService({store:{list:()=>[f.task]},directory:path.join(f.store.root,'exports'),workspaceRoot:f.work,
  nativeSourceReader:(task,scope,fn)=>withSource(f.store,task,scope,fn)});
 const request={ownerId:f.scope.ownerId,deviceId:f.scope.deviceId,op:'source.list',args:{appId:f.appId}};
 fs.writeFileSync(path.join(f.work,'main.ets'),'later-unbuilt-source');
 const source=await service.workspace(request);assert.equal(source.fixedSource,true);assert.equal(source.files.find(x=>x.path==='main.ets').bytes.toString(),'source-v1');
 const exported=await service.exportFiles(request,source);assert.equal(Buffer.from(exported.find(x=>x.path==='main.ets').base64,'base64').toString(),'source-v1');
 assert.equal(f.task.sourceRef,undefined);assert.equal(f.task.baseTaskId,undefined);
});
