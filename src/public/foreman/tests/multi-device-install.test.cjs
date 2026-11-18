'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const devices=require('../src/device-context'),{TaskStore}=require('../src/tasks'),{ExistingInstall}=require('../src/existing-install'),{appLibrary}=require('../src/library-state');
test('current device installation reuses the latest verified package revision without changing source version',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'shared-install-')),store=new TaskStore(path.join(root,'store'));t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
 const actor={ownerId:'owner',deviceId:'original'},appId='app-one',bundleName='com.example.shared',sourceRef={id:'source',repository:'https://example.test/source.git',commit:'a'.repeat(40),subPath:''};
 const make=(id,content)=>{const file=path.join(root,id+'.hap');fs.writeFileSync(file,content);return {path:file,sha256:crypto.createHash('sha256').update(content).digest('hex'),bytes:Buffer.byteLength(content),bundleName,versionName:'1.0.1',versionCode:1,appId,installationPossible:false};};
 const base=store.create({...actor,appId,requestId:'base',kind:'external_install',text:'original',sourceRef}).task;
 store.transition(base.taskId,{state:'succeeded',stage:'done',artifact:make('old','old profile'),result:{appId,bundleName,versionName:'1.0.1',versionCode:1}});
 const revised=store.create({...actor,appId,requestId:'revision',kind:'workspace_install',text:'revision',baseTaskId:base.taskId,sourceRef}).task;
 const latest=make('new','expanded profile');store.transition(revised.taskId,{state:'waiting_download',stage:'waiting_download',artifact:latest});
 const install=store.create({...actor,appId,requestId:'install',kind:'workspace_install',text:'install',baseTaskId:base.taskId,sourceRef}).task;
 let received;const registry={get:()=>({bundleName}),ensureExternalIdentity:async()=>({templateDir:root,certSha256:'b'.repeat(64)}),recordInstalled:()=>{}},pipeline=new ExistingInstall({store,registry,config:{},runner:{verifySignedHap:async()=>({verified:true})},device:{install:async args=>{received=args;return {installedBundleName:bundleName,installedVersionName:'1.0.1',installedVersionCode:1,receivedSha256:args.sha256};}}});
 const events=[];await pipeline.run(install,{emit:async v=>events.push(v)});assert.equal(received.hapPath,latest.path);assert.equal(received.sha256,latest.sha256);assert(!events.some(x=>x.stage==='signing'));assert.deepEqual(store.get(install.taskId,actor.ownerId,actor.deviceId).sourceRef,sourceRef);
 store.close();const reopened=new TaskStore(path.join(root,'store'));assert.equal(reopened.get(install.taskId,actor.ownerId,actor.deviceId).sourceRef.commit,sourceRef.commit);reopened.close();
});

test('existing installation consumes the real Python device adapter receipt and rejects a different installed version',async()=>{
 const {PythonHdcDevice}=require('../src/pipeline-adapters'),{spawn}=require('node:child_process');
 const artifact={path:path.join(os.tmpdir(),'receipt-fixture.hap'),sha256:'a'.repeat(64),bytes:123,bundleName:'com.example.receipt',versionName:'1.0.1',versionCode:1};
 let installedCode=1,recorded=0;
 const device=new PythonHdcDevice({devEcoHome:os.tmpdir(),hdcExecutable:process.execPath,hdcTarget:'receipt-device',pythonExecutable:process.execPath},(_python,args,options)=>{
  assert.equal(args[args.indexOf('--bundle')+1],artifact.bundleName);
  return spawn(process.execPath,['-e','console.log('+JSON.stringify(JSON.stringify({result:{receivedSha256:artifact.sha256,installedBundleName:artifact.bundleName,installedVersionName:artifact.versionName,installedVersionCode:installedCode}}))+')'],options);
 });
 const pipeline=new ExistingInstall({store:{},registry:{recordInstalled(){recorded++;}},config:{},runner:{},device});
 const result=await pipeline.deliver({appId:'app-receipt'},artifact,async()=>{});assert.equal(result.versionCode,1);assert.equal(recorded,1);
 installedCode=2;await assert.rejects(pipeline.deliver({appId:'app-receipt'},artifact,async()=>{}),{code:'E_INSTALL_VERIFY'});assert.equal(recorded,1);
});

test('native reinstall keeps its original snapshot binding and does not substitute a different same-version snapshot',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-reinstall-')),store=new TaskStore(path.join(root,'store'));t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
 const actor={ownerId:'owner',deviceId:'phone'},appId='native-app',bundleName='com.example.native';
 const ref={version:1,buildId:'build-one',projectId:'project-one',workspaceId:'workspace-one',executionId:'execution-one',fence:1,snapshotId:'snapshot-one',sourceSha256:'c'.repeat(64),unsignedSha256:'d'.repeat(64)};
 const file=path.join(root,'original.hap');fs.writeFileSync(file,'original');
 const artifact={path:file,sha256:crypto.createHash('sha256').update('original').digest('hex'),bytes:8,bundleName,versionName:'1.0.1',versionCode:1,appId,unsignedSha256:ref.unsignedSha256,nativeSourceRef:ref,installationPossible:false};
 const base=store.create({...actor,appId,requestId:'native-base',kind:'workspace_install',text:'base'}).task;
 store.transition(base.taskId,{state:'succeeded',stage:'done',artifact,result:{appId,bundleName,versionName:'1.0.1',versionCode:1}});
 const other=store.create({...actor,appId,requestId:'different-source',kind:'workspace_install',text:'other',baseTaskId:base.taskId}).task;
 store.transition(other.taskId,{state:'waiting_download',stage:'waiting_download',artifact:{...artifact,nativeSourceRef:{...ref,snapshotId:'snapshot-other'}}});
 const task=store.create({...actor,appId,requestId:'reinstall',kind:'workspace_install',text:'reinstall',baseTaskId:base.taskId}).task;
 const pipeline=new ExistingInstall({store,registry:{get:()=>({bundleName}),ensureExternalIdentity:async()=>({templateDir:root}),recordInstalled(){}},config:{},
  runner:{verifySignedHap:async()=>({verified:true})},device:{install:async args=>({installedBundleName:bundleName,installedVersionName:'1.0.1',installedVersionCode:1,receivedSha256:args.sha256})}});
 assert.equal((await pipeline.source(task)).base.taskId,base.taskId);
 const events=[];await pipeline.run(task,{emit:async event=>events.push(event)});
 const evidence=events.find(e=>e.stage==='transferring').evidence;assert.deepEqual(evidence.nativeSourceRef,ref);assert.equal(evidence.unsignedSha256,ref.unsignedSha256);
});
test('another device pending install does not block this device or expose its resume action',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'shared-task-')),store=new TaskStore(root);t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
 const actor={ownerId:'owner',deviceId:'original'},appId='app-one';
 const b=devices.run('second',()=>store.create({...actor,appId,requestId:'install',kind:'workspace_install',text:'install B'}).task);
 assert.doesNotThrow(()=>store.assertExternalAdmission({...actor,appId}));assert.throws(()=>devices.run('second',()=>store.assertExternalAdmission({...actor,appId})),{code:'E_EXTERNAL_INSTALL_BUSY'});
 const view=appLibrary({item:{appId,bundleName:'com.example.shared'},tasks:[b],inventory:{available:true,items:[]},clientDeviceId:'original'});assert.equal(view.pending,false);
});
test('compatibility guards reject unsupported API, form factor or native ABI before delivery',async()=>{
 await devices.run('second',async()=>{
  devices.observeIdentity({apiVersion:24,deviceType:'phone',abis:['arm64-v8a']});const proof={compatibility:{minApi:24,deviceTypes:['phone'],nativeAbis:[]}};
  assert.doesNotThrow(()=>devices.assertCompatible(proof));
  assert.throws(()=>devices.assertCompatible({compatibility:{...proof.compatibility,minApi:26}}),{code:'E_DEVICE_API_UNSUPPORTED'});
  assert.throws(()=>devices.assertCompatible({compatibility:{...proof.compatibility,deviceTypes:['tablet']}}),{code:'E_DEVICE_TYPE_UNSUPPORTED'});
  assert.throws(()=>devices.assertCompatible({compatibility:{...proof.compatibility,nativeAbis:['x86_64']}}),{code:'E_DEVICE_ABI_UNSUPPORTED'});
  assert.throws(()=>devices.assertCompatible({}),{code:'E_DEVICE_COMPATIBILITY_UNKNOWN'});
 });
});
