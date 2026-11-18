'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {PythonHdcDevice,LocalBuildRunner,execute}=require('./pipeline-adapters');
const {privateJson}=require('./agc-signing');
const devices=require('./device-context');
const fail=code=>Object.assign(Error(code),{code});
async function digest(file){const st=await fsp.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw fail('E_PACKAGE_ARTIFACT');const hash=crypto.createHash('sha256');for await(const c of fs.createReadStream(file))hash.update(c);return {sha256:hash.digest('hex'),bytes:st.size};}
class ExistingInstall {
 constructor({store,registry,config,delivery,rebuild,command=execute,runner,device}){Object.assign(this,{store,registry,config,delivery,rebuild,command});this.runner=runner||new LocalBuildRunner(config);this.device=device||new PythonHdcDevice(config);}
 async source(task){
  const original=this.store.get(task.baseTaskId,task.ownerId,task.deviceId),a=original.artifact;
  if(original.appId!==task.appId||!a||!Number.isSafeInteger(a.versionCode)||a.bundleName!==this.registry.get(task.appId,task).bundleName)throw fail('E_PACKAGE_TASK');
  if(this.store.latestSucceededVersion(task,a.bundleName)>a.versionCode)throw fail('E_RESUME_SUPERSEDED');
  const revisions=this.store.list(task.ownerId,task.deviceId).filter(t=>t.appId===task.appId&&t.taskId!==task.taskId&&
    ['succeeded','waiting_download'].includes(t.state)&&t.artifact?.bundleName===a.bundleName&&t.artifact.versionCode===a.versionCode&&
    t.artifact.versionName===a.versionName&&JSON.stringify(t.sourceRef)===JSON.stringify(original.sourceRef)&&
    JSON.stringify(t.artifact.nativeSourceRef)===JSON.stringify(a.nativeSourceRef)).sort((x,y)=>y.seq-x.seq);
  if(!revisions.some(t=>t.taskId===original.taskId))revisions.push(original);
  for(const base of revisions){const artifact=base.artifact,candidates=[artifact.path];
   if(this.delivery)candidates.unshift(path.join(this.delivery.config.artifactRoot,this.delivery.packageId(base),'payload.hap'));
   for(const file of candidates)if(file&&path.isAbsolute(file))try{const actual=await digest(file);if(actual.sha256===artifact.sha256&&actual.bytes===artifact.bytes)return {base,artifact,path:file};}catch{}
  }
  throw fail('E_PACKAGE_SOURCE_MISSING');
 }
 async run(task,{emit,signal}={}){
  if(task.kind!=='workspace_install'||!task.baseTaskId||signal?.aborted)throw fail('E_PACKAGE_TASK');
  let source;try{source=await this.source(task);}catch(error){if(error.code==='E_PACKAGE_SOURCE_MISSING'&&task.sourceRef&&this.rebuild)return this.rebuild(task,{emit,signal});throw error;}const a=source.artifact;
  await emit({stage:'signing_identity'});
  const definition=await this.registry.ensureExternalIdentity(task.appId,task);
  const identity={bundleName:a.bundleName,versionName:a.versionName,versionCode:a.versionCode,certSha256:definition.certSha256,...(definition.bundleType?{bundleType:definition.bundleType}:{})};
  let file=source.path,proof=await this.runner.verifySignedHap({hapPath:file,workspace:definition.templateDir,identity});
  if(!proof.verified||definition.appIdentifierSha256&&proof.appIdentifierSha256!==definition.appIdentifierSha256)throw fail('E_SIGNING_VERIFY');
  devices.assertCompatible(proof);
  if(devices.current()){
   const device=await devices.access('devices.resolve',devices.current());
   const udidHash=device.udid&&crypto.createHash('sha256').update(device.udid.toLowerCase()).digest('hex');
   if(device.type!=='emulator'&&(!udidHash||!proof.deviceUdidHashes?.includes(udidHash))){
    await emit({stage:'signing'});
    const stagingRoot=path.join(this.registry.workspaceRoot,'external-artifacts');await fsp.mkdir(stagingRoot,{recursive:true,mode:0o700});
    const staging=await fsp.mkdtemp(path.join(stagingRoot,'repackage-input-')),candidate=path.join(staging,'candidate.hap');await fsp.copyFile(file,candidate);
    const request={project:definition.templateDir,candidate,sha256:a.sha256,baseline:definition.baselinePath,baselineSha256:definition.baselineSha256,
      bundleName:a.bundleName,versionName:a.versionName,versionCode:a.versionCode,devecoHome:this.config.devEcoHome,workspaceRoot:this.registry.workspaceRoot,taskId:task.taskId};
    let value;try{value=await privateJson(this.config.pythonExecutable||(process.platform==='win32'?'py':'python3'),'harmony_delivery.repackage',request,{env:{...process.env,NODE_EXECUTABLE:process.execPath},timeout:5*60*1000});}finally{await fsp.rm(staging,{recursive:true,force:true});}
    if(!value.ok)throw fail(value.code||'E_REPACKAGE');file=value.result.path;
    proof=await this.runner.verifySignedHap({hapPath:file,workspace:definition.templateDir,identity});
    if(!proof.verified||!proof.deviceUdidHashes?.includes(udidHash)||definition.appIdentifierSha256&&proof.appIdentifierSha256!==definition.appIdentifierSha256)throw fail('E_SIGNING_VERIFY');
   }
  }
  const actual=await digest(file);
  await emit({stage:'transferring',evidence:{artifactPath:file,sha256:actual.sha256,artifactBytes:actual.bytes,checkpointVersion:1,appId:task.appId,...identity,
    sourceFiles:a.sourceFiles,...(a.nativeSourceRef?{nativeSourceRef:a.nativeSourceRef,unsignedSha256:a.unsignedSha256}:{}),
    installationPossible:false,deviceUdidHashes:proof.deviceUdidHashes,profileSha256:proof.profileSha256}});
  return this.deliver(task,{...a,path:file,sha256:actual.sha256,bytes:actual.bytes},emit);
 }
 async deliver(task,a,emit){
  const identity={bundleName:a.bundleName,versionName:a.versionName,versionCode:a.versionCode};
  const install=this.delivery?args=>this.delivery.deliver(args):args=>this.device.install(args);
  const result=await install({hapPath:a.path,sha256:a.sha256,...identity,emit:event=>emit(event)});
  if(result.installedBundleName!==identity.bundleName||result.installedVersionCode!==identity.versionCode||result.installedVersionName!==identity.versionName||result.receivedSha256!==a.sha256)throw fail('E_INSTALL_VERIFY');
  const done={appId:task.appId,...identity,sha256:a.sha256,artifactBytes:a.bytes};this.registry.recordInstalled(task,done);return done;
 }
 async resume(task,{emit}={}){const a=task.artifact;if(!a||a.installationPossible!==false)throw fail('E_RESUME_UNCERTAIN');const actual=await digest(a.path);if(actual.sha256!==a.sha256||actual.bytes!==a.bytes)throw fail('E_RESUME_ARTIFACT');return this.deliver(task,a,emit);}
}
module.exports={ExistingInstall};
