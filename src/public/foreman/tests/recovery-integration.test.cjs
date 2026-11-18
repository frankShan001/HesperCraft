'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const fsp=require('node:fs/promises');const os=require('node:os');const path=require('node:path');const crypto=require('node:crypto');const {EventEmitter}=require('node:events');
const {TaskStore}=require('../src/tasks');const {Pipeline}=require('../src/pipeline');const {ForemanClient}=require('../src/client');
const cert=Buffer.from('test');const profile={version:2,host:'localhost',port:1,serverName:'localhost',ca:'BEGIN CERTIFICATE',serverCertSha256:crypto.createHash('sha256').update(cert).digest('hex'),credentialId:'cred',token:'nonsecret-test-token-123',ownerId:'owner',deviceId:'device',role:'foreman'};
class Socket extends EventEmitter { constructor(){super();this.authorized=true;this.destroyed=false;this.lines=[];}getPeerCertificate(){return {raw:cert};}write(s){this.lines.push(s.trim());}destroy(){this.destroyed=true;this.emit('close');} receive(type,v){this.emit('data',Buffer.from(type+' '+JSON.stringify(v)+'\n'));} }
async function until(predicate) {const end=Date.now()+3000;while(Date.now()<end){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw new Error('timed out');}
test('retained delivery resumes after process restart and a successful version is improvable',async t=>{
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'foreman-recovery-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const template=path.join(root,'template'), signing=path.join(root,'profile');await fsp.mkdir(path.join(template,'AppScope'),{recursive:true});await fsp.mkdir(path.join(template,'entry/src/main/ets/pages'),{recursive:true});
  await fsp.writeFile(path.join(template,'AppScope/app.json5'),JSON.stringify({app:{bundleName:'com.example.app',versionCode:1,versionName:'1.0.1'}}));
  await fsp.writeFile(path.join(template,'entry/src/main/ets/pages/Index.ets'),'base');await fsp.writeFile(signing,'fixture');
  let generations=0, builds=0, verifications=0, installs=0;const versions=new Map();
  const identityResolver=(_appId,task)=>{if(!versions.has(task.taskId)){assert.notEqual(task.resume,true);versions.set(task.taskId,versions.size+1);}const versionCode=versions.get(task.taskId);return {templateDir:template,buildProfilePath:signing,bundleName:'com.example.app',versionCode,versionName:'1.0.'+versionCode,certSha256:'a'.repeat(64)};};
  const provider={name:'cli',call(_prompt,done){generations++;done(null,JSON.stringify({files:[{path:'entry/src/main/ets/pages/Index.ets',content:'page '+generations}],userSummary:'本次制作了计数功能。 token='+profile.token}));}};
  const runner={async build({workspace}){builds++;const hapPath=path.join(workspace,'entry/build/default/outputs/default/entry-default-signed.hap');await fsp.mkdir(path.dirname(hapPath),{recursive:true});await fsp.writeFile(hapPath,'signed '+builds);return {hapPath};},async verifySignedHap({identity}){verifications++;return {verified:true,bundleName:identity.bundleName,versionCode:identity.versionCode,versionName:identity.versionName};}};
  const device={async install({sha256,bundleName,versionCode,versionName,emit}){installs++;if(installs===1)throw Object.assign(new Error('offline'),{code:'E_DEVICE_CHANNEL'});await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:sha256,installedBundleName:bundleName,installedVersionCode:versionCode,installedVersionName:versionName};}};
  const pipeline=new Pipeline({workspaceRoot:path.join(root,'work'),defaultAppId:'app',identityResolver,runner,device});let store=new TaskStore(path.join(root,'jobs'));
  const launch=()=>{const socket=new Socket(),client=new ForemanClient({profile,store,provider,pipeline,connect:()=>socket});client.start();socket.emit('secureConnect');socket.receive('AUTH_OK',{version:2,ownerId:'owner',deviceId:'device',role:'foreman'});return {socket,client};};
  let {socket,client}=launch();store.create({requestId:'req-1',text:'create',kind:'create',appId:'app',ownerId:'owner',deviceId:'device'});client.pump();
  await until(()=>store.list('owner','device')[0]?.state==='failed');const first=store.list('owner','device')[0];assert.equal(first.artifact.installationPossible,false);assert.equal(first.result,undefined);assert(!first.artifact.userSummary.includes(profile.token));assert.match(first.artifact.userSummary,/计数功能/);
  const failure=socket.lines.filter(x=>x.startsWith('TASK ')).map(x=>JSON.parse(x.slice(5))).find(x=>x.state==='failed');assert.equal(failure.deliveryResumable,true);
  client.stop();store.close();store=new TaskStore(path.join(root,'jobs'));({socket,client}=launch());
  socket.receive('RESUME',{version:1,taskId:first.taskId,ownerId:'owner',deviceId:'device'});await until(()=>store.get(first.taskId,'owner','device').state==='succeeded');
  assert.equal(generations,1);assert.equal(builds,1);assert.equal(verifications,2);assert.equal(installs,2);
  const success=store.get(first.taskId,'owner','device');assert.match(success.result.summary,/计数功能/);assert.match(success.result.summary,/设备验证完成/);assert(!success.result.summary.includes(profile.token));const baseText=await fsp.readFile(path.join(success.workspace,'entry/src/main/ets/pages/Index.ets'),'utf8');
  store.create({requestId:'req-2',text:'improve',kind:'improve',appId:'app',baseTaskId:first.taskId,ownerId:'owner',deviceId:'device'});client.pump();
  await until(()=>store.list('owner','device').some(x=>x.requestId==='req-2'&&x.state==='succeeded'));
  const revised=store.list('owner','device').find(x=>x.requestId==='req-2');assert.equal(revised.result.versionCode,2);assert.match(revised.result.summary,/计数功能/);assert.equal(await fsp.readFile(path.join(success.workspace,'entry/src/main/ets/pages/Index.ets'),'utf8'),baseText);assert.equal(generations,2);
  client.stop();store.close();
});
