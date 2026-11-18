'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const {checkedPatch,checkedProvenance} = require('../../catalog/src/remote_identity');
const {validSourceRef} = require('./tasks');
const fail = code => Object.assign(new Error(code), {code});
const cancelled = signal => {if (signal?.aborted) throw fail('E_TASK_CANCELLED');};
async function fileDigest(file) {
 const st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||!Number.isSafeInteger(st.size)||st.size<1)throw fail('E_EXTERNAL_ARTIFACT');
 const h=await fs.open(file,nativeFs.constants.O_RDONLY|(nativeFs.constants.O_NOFOLLOW||0));try{const before=await h.stat();if(before.ino!==st.ino||before.dev!==st.dev||before.size!==st.size)throw fail('E_EXTERNAL_ARTIFACT');const hash=crypto.createHash('sha256'),buf=Buffer.alloc(1024*1024);let offset=0;while(offset<st.size){const n=await h.read(buf,0,Math.min(buf.length,st.size-offset),offset);if(!n.bytesRead)throw fail('E_EXTERNAL_ARTIFACT');hash.update(buf.subarray(0,n.bytesRead));offset+=n.bytesRead;}const after=await h.stat();if(after.size!==st.size||after.mtimeMs!==before.mtimeMs)throw fail('E_EXTERNAL_ARTIFACT');return {bytes:st.size,sha256:hash.digest('hex')};}finally{await h.close();}
}
// Dependencies are explicitly injected. An unconfigured production process never advertises readiness.
function createExternalInstallPipeline({registry,allocatorFor,receive,sign,verify,device,privateRoot,cleanup,getRepositoryBinding}={}) {
  if (!registry || typeof registry.ensureIdentity!=='function' || typeof registry.recordInstalled!=='function' ||
      typeof allocatorFor!=='function' || typeof receive!=='function' || typeof sign!=='function' ||
      typeof verify!=='function' || !device || typeof device.install!=='function' || typeof privateRoot!=='string')
    throw fail('E_EXTERNAL_INSTALL_UNAVAILABLE');
  const resolveIdentity=async(task,scope,onStage)=>{
    if(task.kind==='workspace_install')return registry.ensureExternalIdentity(task.appId,scope,onStage);
    if(task.sourceRef.access){
      if(task.sourceRef.access.mode==='first'){
        if(typeof registry.ensureNewRepositoryIdentity!=='function')throw fail('E_APP_IDENTITY');
        return registry.ensureNewRepositoryIdentity(task.appId,scope,onStage,task.sourceRef);
      }
      if(typeof getRepositoryBinding!=='function'||typeof registry.ensureBoundRepositoryIdentity!=='function')throw fail('E_APP_IDENTITY');
      const binding=await getRepositoryBinding(task.appId,scope);
      return registry.ensureBoundRepositoryIdentity(task.appId,scope,onStage,task.sourceRef,binding);
    }
    return (registry.ensureExternalIdentity || registry.ensureIdentity).call(registry,task.appId,scope,onStage,{kind:'external',repository:task.sourceRef.repository,commit:task.sourceRef.commit,subPath:task.sourceRef.subPath});
  };
  return {ready:true,async run(task,{emit,signal}={}) {
    const restoring=task.kind==='workspace_install'&&typeof task.baseTaskId==='string';
    if ((!restoring&&task.kind!=='external_install') || !validSourceRef(task.sourceRef) || typeof emit!=='function') throw fail('E_EXTERNAL_INPUT');
    const scope={ownerId:task.ownerId,deviceId:task.deviceId};
    const report=async(stage,evidence)=>emit({stage,evidence});
    let received,signed,signing=false,deliveryStarted=false,verifiedInstall=false,finalResult;
    try {
    cancelled(signal);
    const definition=await resolveIdentity(task,scope,stage=>report(stage));
    cancelled(signal);
    let allocation;
    if(restoring){const base=registry.store?.get(task.baseTaskId,task.ownerId,task.deviceId),a=base?.artifact;
      if(base?.appId!==task.appId||!a||JSON.stringify(base.sourceRef)!==JSON.stringify(task.sourceRef)||a.bundleName!==definition.bundleName||registry.store.latestSucceededVersion(task,a.bundleName)>a.versionCode)throw fail('E_RESUME_SUPERSEDED');
      allocation={versionCode:a.versionCode,versionName:a.versionName};
    }else allocation=await allocatorFor(task.appId).allocate(task.appId,task.taskId,definition);
    if(!restoring&&task.sourceRef.access?.mode==='bound'){const current=registry.get(task.appId,scope);if(!Number.isSafeInteger(current.versionCode)||allocation.versionCode<=current.versionCode)throw fail('E_APP_VERSION_STALE');}
    const identity=checkedPatch({bundleName:definition.bundleName,versionCode:allocation.versionCode,versionName:allocation.versionName});
    await report('building');
    try {received=await receive({project:task.sourceRef,privateRoot,identityPatch:identity,taskId:task.taskId});}
    catch(error){if(typeof error?.diagnostic==='string')try{await report('building',{diagnostic:error.diagnostic});}catch{}throw error;}
    if(typeof received?.diagnostic==='string')try{await report('building',{diagnostic:received.diagnostic});}catch{}
    cancelled(signal);
    let provenance;try {provenance=checkedProvenance(received?.provenance);} catch {throw fail('E_EXTERNAL_ARTIFACT');}
    if (received.commit!==task.sourceRef.commit || provenance.commit!==task.sourceRef.commit || JSON.stringify(provenance.identityPatch)!==JSON.stringify(identity)) throw fail('E_EXTERNAL_ARTIFACT');
    const unsigned=await fileDigest(received.path);
    if (unsigned.sha256!==received.sha256 || unsigned.bytes!==received.bytes) throw fail('E_EXTERNAL_HASH');
    await report('signing');
    signing=true;
    try {signed=await sign({task,definition,identity,received,privateRoot});signing=false;}
    catch(error){if(error?.retryable===true) signing=false;if(/^E_[A-Z0-9_]{1,60}$/.test(error?.bridgeCode||''))try{await report('signing',{errorCode:error.bridgeCode});}catch{}throw error;}
    cancelled(signal);
    if (!signed || signed.verified!==true || signed.unsignedSha256!==unsigned.sha256 || signed.bundleName!==identity.bundleName || signed.versionCode!==identity.versionCode || signed.versionName!==identity.versionName) throw fail('E_SIGNING_VERIFY');
    const signedFile=await fileDigest(signed.path);
    if (signedFile.sha256!==signed.sha256) throw fail('E_SIGNING_VERIFY');
    const verified=await verify({task,definition,identity:{...identity,...(definition.bundleType?{bundleType:definition.bundleType}:{})},signed});
    if (!verified || verified.verified!==true || verified.bundleName!==identity.bundleName || verified.versionCode!==identity.versionCode || verified.versionName!==identity.versionName || verified.certSha256!==definition.certSha256 || (definition.bundleType && verified.bundleType!==definition.bundleType) || (definition.appIdentifierSha256 && verified.appIdentifierSha256!==definition.appIdentifierSha256)) throw fail('E_SIGNING_VERIFY');
    cancelled(signal);
    await report('transferring',{artifactPath:signed.path,sha256:signedFile.sha256,artifactBytes:signedFile.bytes,checkpointVersion:1,appId:task.appId,...identity,certSha256:definition.certSha256,installationPossible:false,deviceUdidHashes:verified.deviceUdidHashes,profileSha256:verified.profileSha256});
    cancelled(signal);
    let installing=false, verifying=false;
    deliveryStarted=true;
    const delivery=await device.install({hapPath:signed.path,sha256:signedFile.sha256,...identity,emit:async value=>{
      if (!value || !['installing','verifying'].includes(value.stage)) throw fail('E_DEVICE_STAGE');
      if (value.stage==='installing') installing=true;
      if (value.stage==='verifying' && installing) verifying=true;
      await report(value.stage,value.evidence);
    }});
    if (!installing || !verifying || !delivery || delivery.receivedSha256!==signedFile.sha256 || delivery.installedBundleName!==identity.bundleName || delivery.installedVersionCode!==identity.versionCode || delivery.installedVersionName!==identity.versionName) throw fail('E_INSTALL_VERIFY');
    verifiedInstall=true;
    finalResult={appId:task.appId,...identity,sha256:signedFile.sha256,artifactBytes:signedFile.bytes,...(definition.bundleType?{bundleType:definition.bundleType}:{})};
    registry.recordInstalled(task,finalResult);
    return finalResult;
    } finally {
      if(typeof cleanup==='function' && !signing && (!deliveryStarted || verifiedInstall)) {
        try {await cleanup({task,received,signed,privateRoot});}
        catch (error) {
          if(!verifiedInstall || !finalResult) throw error;
          finalResult.cleanupPending=true;finalResult.cleanupCode='E_EXTERNAL_CLEANUP';
          // The final succeeded snapshot also carries this warning; a failed interim
          // progress write must not by itself relabel a verified installation.
          try {await report('cleanup_warning',{errorCode:'E_EXTERNAL_CLEANUP'});} catch {}
        }
      }
    }
  },async resume(task,{emit,signal}={}){
    const a=task?.artifact,workspace=path.dirname(privateRoot),scope={ownerId:task?.ownerId,deviceId:task?.deviceId};
    if(!['external_install','workspace_install'].includes(task?.kind)||task.stage!=='resume_queued'||!a||a.installationPossible!==false||a.blockedReason||typeof emit!=='function'||typeof a.path!=='string'||!path.isAbsolute(a.path)||!path.isAbsolute(workspace)||path.dirname(path.dirname(a.path))!==workspace||!/^external-sign-[A-Za-z0-9_-]+$/.test(path.basename(path.dirname(a.path)))||path.basename(a.path)!=='output-signed.hap')throw fail('E_RESUME_ARTIFACT');
    const dir=path.dirname(a.path),rootStat=await fs.lstat(workspace),dirStat=await fs.lstat(dir);if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||!dirStat.isDirectory()||dirStat.isSymbolicLink()||path.dirname(await fs.realpath(dir))!==await fs.realpath(workspace))throw fail('E_RESUME_ARTIFACT');
    const markerFile=path.join(dir,'owner.json'),markerStat=await fs.lstat(markerFile);if(!markerStat.isFile()||markerStat.isSymbolicLink()||markerStat.nlink!==1||markerStat.size>1024)throw fail('E_RESUME_ARTIFACT');let marker;try{marker=JSON.parse(await fs.readFile(markerFile,'utf8'));}catch{throw fail('E_RESUME_ARTIFACT');}
    if(marker.version!==1||marker.taskId!==task.taskId||marker.appId!==task.appId||!/^[a-f0-9]{64}$/.test(marker.nonce||'')||!/^[a-f0-9]{64}$/.test(marker.unsignedSha256||''))throw fail('E_RESUME_ARTIFACT');
    cancelled(signal);await emit({stage:'checking'});if(typeof registry.scoped==='function'){const record=registry.scoped(task.appId,scope);if(record.status!=='ready'||record.externalSignUncertain)throw fail('E_RESUME_IDENTITY');}const definition=await resolveIdentity(task,scope,()=>{});
    if(definition.bundleName!==a.bundleName||definition.certSha256!==a.certSha256||a.appId!==task.appId)throw fail('E_RESUME_IDENTITY');const digest=await fileDigest(a.path);if(digest.bytes!==a.bytes||digest.sha256!==a.sha256)throw fail('E_RESUME_ARTIFACT');
    const identity={bundleName:a.bundleName,versionCode:a.versionCode,versionName:a.versionName,...(definition.bundleType?{bundleType:definition.bundleType}:{})};await emit({stage:'signing'});const result=await verify({task,definition,identity,signed:{path:a.path,sha256:a.sha256}});
    if(!result||result.verified!==true||result.bundleName!==a.bundleName||result.versionCode!==a.versionCode||result.versionName!==a.versionName||result.certSha256!==a.certSha256||(definition.bundleType&&result.bundleType!==definition.bundleType)||(definition.appIdentifierSha256&&result.appIdentifierSha256!==definition.appIdentifierSha256)||(await fileDigest(a.path)).sha256!==a.sha256)throw fail('E_SIGNING_VERIFY');
    cancelled(signal);await emit({stage:'transferring'});let installing=false,verifying=false;const delivery=await device.install({hapPath:a.path,sha256:a.sha256,...identity,emit:async v=>{if(!v||!['installing','verifying'].includes(v.stage))throw fail('E_DEVICE_STAGE');if(v.stage==='installing')installing=true;if(v.stage==='verifying'&&installing)verifying=true;await emit(v);}});
    if(!installing||!verifying||delivery?.receivedSha256!==a.sha256||delivery.installedBundleName!==a.bundleName||delivery.installedVersionCode!==a.versionCode||delivery.installedVersionName!==a.versionName)throw fail('E_INSTALL_VERIFY');
    const done={appId:task.appId,...identity,sha256:a.sha256,artifactBytes:a.bytes};registry.recordInstalled(task,done);
    if(typeof cleanup==='function')try{
      const matches=[];for(const name of await fs.readdir(privateRoot)){if(!/^external-[A-Za-z0-9_-]+$/.test(name))continue;const folder=path.join(privateRoot,name),st=await fs.lstat(folder);if(!st.isDirectory()||st.isSymbolicLink())throw fail('E_EXTERNAL_CLEANUP');const f=path.join(folder,'owner.json'),ms=await fs.lstat(f);if(!ms.isFile()||ms.isSymbolicLink()||ms.nlink!==1||ms.size>1024)throw fail('E_EXTERNAL_CLEANUP');const owner=JSON.parse(await fs.readFile(f,'utf8'));if(owner?.taskId!==task.taskId)continue;if(owner.version!==1||owner.kind!=='unsigned'||!/^[a-f0-9]{64}$/.test(owner.nonce||''))throw fail('E_EXTERNAL_CLEANUP');const unsigned=path.join(folder,'entry-default-unsigned.hap'),hash=await fileDigest(unsigned);if(hash.sha256!==marker.unsignedSha256)throw fail('E_EXTERNAL_CLEANUP');matches.push({path:unsigned,sha256:hash.sha256,ownership:owner});}
      if(matches.length!==1)throw fail('E_EXTERNAL_CLEANUP');await cleanup({task,received:matches[0],signed:{path:a.path,ownership:marker},privateRoot});
    }catch{done.cleanupPending=true;done.cleanupCode='E_EXTERNAL_CLEANUP';}
    return done;
  }};
}
module.exports={createExternalInstallPipeline};
const path=require('node:path');
const nativeFs=require('node:fs');
const {spawn}=require('node:child_process');
const {VersionAllocator,LocalBuildRunner,PythonHdcDevice}=require('./pipeline-adapters');
const {RemoteSandboxRunner}=require('../../catalog/src/remote');
const {receiveExternalBuild,removeOwnedUnsigned}=require('./external-project-service');
const REPO=path.resolve(__dirname,'../../../..');
function retryableBridgeCode(exitCode,response) {
  if(exitCode!==1||!response||typeof response!=='object'||Array.isArray(response)
      ||Object.keys(response).sort().join(',')!=='code,ok,retryable'
      ||response.ok!==false||response.retryable!==true) return null;
  return ['E_EXTERNAL_INPUT','E_EXTERNAL_SIGN_INPUT','E_EXTERNAL_ARTIFACT','E_EXTERNAL_UNSIGNED','E_EXTERNAL_METADATA'].includes(response.code)
    ? response.code : null;
}
async function removeOwnedSigned({workspace,task,received,signed}) {
  const marker=signed?.ownership;
  if(!marker||typeof marker!=='object'||Array.isArray(marker)||Object.keys(marker).sort().join(',')!=='appId,nonce,taskId,unsignedSha256,version'||marker.version!==1||marker.taskId!==task.taskId||marker.appId!==task.appId||marker.unsignedSha256!==received?.sha256||!/^[a-f0-9]{64}$/.test(marker.nonce||''))throw fail('E_EXTERNAL_CLEANUP');
  const target=signed.path;
  if(typeof target!=='string'||path.resolve(target)!==target||path.basename(target)!=='output-signed.hap')throw fail('E_EXTERNAL_CLEANUP');
  const dir=path.dirname(target);if(path.dirname(dir)!==workspace||!/^external-sign-[A-Za-z0-9_-]+$/.test(path.basename(dir)))throw fail('E_EXTERNAL_CLEANUP');
  const rootStat=await fs.lstat(workspace),dirStat=await fs.lstat(dir);
  if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||!dirStat.isDirectory()||dirStat.isSymbolicLink())throw fail('E_EXTERNAL_CLEANUP');
  const files=await fs.readdir(dir);if(files.length!==2||!files.includes('owner.json')||!files.includes('output-signed.hap'))throw fail('E_EXTERNAL_CLEANUP');
  for(const file of files){const stat=await fs.lstat(path.join(dir,file));if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(file==='owner.json'&&stat.size>1024))throw fail('E_EXTERNAL_CLEANUP');}
  let actual;try{actual=JSON.parse(await fs.readFile(path.join(dir,'owner.json'),'utf8'));}catch{throw fail('E_EXTERNAL_CLEANUP');}
  if(!actual||Object.keys(actual).sort().join(',')!=='appId,nonce,taskId,unsignedSha256,version'||Object.keys(marker).some(key=>actual[key]!==marker[key]))throw fail('E_EXTERNAL_CLEANUP');
  await fs.unlink(target);await fs.unlink(path.join(dir,'owner.json'));await fs.rmdir(dir);
}
function createProductionExternalPipeline(config,{registry,env=process.env,spawnProcess=spawn,runner,device,bridge,getRepositoryBinding}={}) {
  const unavailable=()=>{throw fail('E_EXTERNAL_INSTALL_UNAVAILABLE');};
  if(env.HARMONY_EXTERNAL_INSTALL_ENABLED!=='1' || !['ssh','local-helper'].includes(env.HARMONY_SANDBOX_TRANSPORT) || !registry || typeof registry.ensureExternalIdentity!=='function' || typeof registry.markExternalSigning!=='function' || !config?.devEcoHome) unavailable();
  const workspace=path.join(REPO,'local','workspaces'), privateRoot=path.join(workspace,'external-artifacts');
  if(path.resolve(registry.workspaceRoot)!==workspace) unavailable();
  const devEcoHome=path.resolve(config.devEcoHome),commandLineTools=nativeFs.existsSync(path.join(devEcoHome,'hvigor/bin/hvigorw.js'));
  if(commandLineTools&&(!env.JAVA_HOME||!path.isAbsolute(env.JAVA_HOME))) unavailable();
  const java=config.javaExecutable?path.resolve(REPO,config.javaExecutable):commandLineTools?
    path.join(env.JAVA_HOME,'bin/java'):path.join(devEcoHome,'jbr/bin',process.platform==='win32'?'java.exe':'java');
  const tools=[java,path.join(devEcoHome,'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'),path.join(devEcoHome,'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'),path.join(REPO,'src/public/delivery/harmony_delivery/external_hap_bridge.py')];
  const deliveryConfig=path.resolve(env.FACTORY_DELIVERY_ENV_FILE||env.FACTORY_ENV_FILE||path.join(REPO,'local/config/factory.env'));
  if(tools.some(file=>!nativeFs.existsSync(file)) || !nativeFs.existsSync(deliveryConfig) || !nativeFs.statSync(deliveryConfig).isFile()) unavailable();
  if (config.pythonExecutable && /[\\/]/.test(config.pythonExecutable) && !nativeFs.existsSync(path.resolve(config.pythonExecutable))) unavailable();
  nativeFs.mkdirSync(privateRoot,{recursive:true,mode:0o700});
  const relative=(root,file)=>{const r=path.relative(root,path.resolve(file));return r && !r.startsWith('..'+path.sep) && r!=='..' && !path.isAbsolute(r);};
  const allocators=new Map();
  const allocatorFor=appId=>{if(!allocators.has(appId))allocators.set(appId,new VersionAllocator(path.join(registry.appsRoot,appId,'version-ledger.json')));return allocators.get(appId);};
  const actualRunner=runner||new LocalBuildRunner({...config,javaExecutable:java}),actualDevice=device||new PythonHdcDevice(config),actualBridge=bridge||new RemoteSandboxRunner({python:config.pythonExecutable});
  const sign=({task,definition,identity,received})=>new Promise((resolve,reject)=>{
    const scope={ownerId:task.ownerId,deviceId:task.deviceId};
    if(!relative(privateRoot,received.path)||!relative(path.join(registry.appsRoot,task.appId),definition.baselinePath)||definition.templateDir!==path.join(registry.appsRoot,task.appId)) return reject(fail('E_APP_IDENTITY'));
    try {registry.markExternalSigning(task.appId,scope,true);}catch(e){return reject(e);}
    const py=config.pythonExecutable||(process.platform==='win32'?'py':'python3');
    const args=[...(process.platform==='win32'&&py==='py'?['-3']:[]),'-m','harmony_delivery.external_hap_bridge'];
    let child;try {child=spawnProcess(py,args,{cwd:path.join(REPO,'src/public/delivery'),env:{...process.env,...(commandLineTools?{JAVA_HOME:env.JAVA_HOME}:{}),DEVECO_HOME:devEcoHome},stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false});}catch{return reject(fail('E_EXTERNAL_SIGN_UNCERTAIN'));}
    let out='',finished=false;const done=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);if(error)reject(error);else resolve(value);};
    const timer=setTimeout(()=>{child.kill();done(fail('E_EXTERNAL_SIGN_UNCERTAIN'));},15*60*1000);
    child.stdout.on('data',chunk=>{out+=chunk.toString('utf8');if(Buffer.byteLength(out)>65536){child.kill();done(fail('E_EXTERNAL_SIGN_UNCERTAIN'));}});
    child.on('error',()=>done(fail('E_EXTERNAL_SIGN_UNCERTAIN')));
    child.on('close',code=>{if(finished)return;let response;try{response=JSON.parse(out);}catch{return done(fail('E_EXTERNAL_SIGN_UNCERTAIN'));}
      const retryCode=retryableBridgeCode(code,response);
      if(retryCode){
        try {registry.markExternalSigning(task.appId,scope,false);}catch{return done(fail('E_EXTERNAL_SIGN_UNCERTAIN'));}
        const error=fail(retryCode);error.retryable=true;error.bridgeCode=retryCode;return done(error);
      }
      if(code!==0||response?.ok!==true||!response.result||!relative(workspace,response.result.path)){const error=fail('E_EXTERNAL_SIGN_UNCERTAIN');if(/^E_EXTERNAL_[A-Z0-9_]{1,50}$/.test(response?.code||''))error.bridgeCode=response.code;return done(error);}
      try {registry.markExternalSigning(task.appId,scope,false);}catch{return done(fail('E_EXTERNAL_SIGN_UNCERTAIN'));}
      done(null,response.result);
    });
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({project:definition.templateDir,unsigned:received.path,unsignedSha256:received.sha256,baseline:definition.baselinePath,baselineSha256:definition.baselineSha256,taskId:task.taskId,...identity}));
  });
  const pipeline=createExternalInstallPipeline({registry,allocatorFor,privateRoot,device:actualDevice,getRepositoryBinding,
    receive:args=>receiveExternalBuild({...args,bridge:actualBridge}),sign,
    cleanup:async({task,received,signed})=>{let error;
      if(signed)try{await removeOwnedSigned({workspace,task,received,signed});}catch(e){error=e;}
      if(received)try{await removeOwnedUnsigned({privateRoot,path:received.path,ownership:received.ownership});}catch(e){error=error||e;}
      if(error)throw fail('E_EXTERNAL_CLEANUP');
    },
    verify:({definition,identity,signed})=>actualRunner.verifySignedHap({hapPath:signed.path,workspace:definition.templateDir,identity:{...identity,certSha256:definition.certSha256}})});
  pipeline.signPrepared=sign;
  pipeline.verifyPrepared=({definition,identity,signed})=>actualRunner.verifySignedHap({hapPath:signed.path,workspace:definition.templateDir,identity:{...identity,certSha256:definition.certSha256}});
  pipeline.privateRoot=privateRoot;
  return pipeline;
}
module.exports.createProductionExternalPipeline=createProductionExternalPipeline;

module.exports.removeOwnedSigned=removeOwnedSigned;
module.exports.retryableBridgeCode=retryableBridgeCode;
