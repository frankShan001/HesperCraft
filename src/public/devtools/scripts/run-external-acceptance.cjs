'use strict';
// Opt-in real acceptance against one preselected, revalidated local emulator.
// The isolated registry and actor never select a production phone or Courier identity.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {AppRegistry}=require('../../foreman/src/app-registry');
const {TaskStore}=require('../../foreman/src/tasks');
const {loadPipelineConfig,PythonHdcDevice}=require('../../foreman/src/pipeline-adapters');
const {createProductionExternalPipeline}=require('../../foreman/src/external-install-pipeline');
const {RemoteSandboxRunner}=require('../../catalog/src/remote');
const root=path.resolve(__dirname,'../../../..');
const directory=path.join(root,'local/state/external-acceptance-20261104');
const fail=code=>Object.assign(new Error(code),{code});
async function main(){
 const args=process.argv.slice(2);
 if(args.length!==3||args[0]!=='--install-to-emulator'||args[1]!=='--attempt'||!/^([1-9]|10)$/.test(args[2]))throw fail('E_ACCEPTANCE_ARGUMENT');
 const receiptPath=path.join(directory,'receipt.json');
 if(fs.existsSync(receiptPath)&&JSON.parse(fs.readFileSync(receiptPath,'utf8')).verified===true)throw fail('E_ACCEPTANCE_ALREADY_VERIFIED');
 const context=JSON.parse(fs.readFileSync(path.join(directory,'context.json'),'utf8'));
 const emulator=JSON.parse(fs.readFileSync(path.join(directory,'emulator.json'),'utf8'));
 if(context.actor?.ownerId!=='acceptance-owner'||context.actor?.deviceId!=='acceptance-emulator'||!/^127\.0\.0\.1:\d{1,5}$/.test(emulator.target||''))throw fail('E_ACCEPTANCE_TARGET');
 const shell=(...args)=>{const r=spawnSync(emulator.hdc,['-t',emulator.target,'shell',...args],{encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:1024*1024});if(r.status!==0)throw fail('E_ACCEPTANCE_TARGET');return r.stdout.trim();};
 if(!shell('param','get','const.product.cpu.abilist').includes('x86_64')||shell('param','get','const.ohos.apiversion')!=='24')throw fail('E_ACCEPTANCE_TARGET');
 const config=loadPipelineConfig(path.join(root,'local/config/pipeline.json'));
 const registry=new AppRegistry({directory:path.join(directory,'registry'),workspaceRoot:path.join(root,'local/workspaces'),devEcoHome:config.devEcoHome});
 const store=new TaskStore(path.join(directory,'tasks'));
 let task;
 try{
  const bridge=new RemoteSandboxRunner();
  const inspection=await bridge.inspect(context.project,{permissionsDeclared:false});
  if(!inspection?.checks?.scope?.complete||!Array.isArray(inspection.checks.issues)||inspection.checks.issues.some(f=>f.severity==='blocker'))throw fail('E_ACCEPTANCE_REVIEW');
  fs.writeFileSync(path.join(directory,'inspection.json'),JSON.stringify(inspection,null,2),{mode:0o600});
  console.log(JSON.stringify({stage:'source_checked',complete:true}));
  store.assertExternalAdmission({...context.actor,appId:context.appId});
  task=store.create({...context.actor,requestId:'external-real-emulator-20261104-'+args[2],kind:'external_install',text:'验收固定提交的开源 H5 模板',appId:context.appId,sourceRef:context.project}).task;
  if(task.state!=='queued')throw fail('E_ACCEPTANCE_TASK_STATE');
  const pipeline=createProductionExternalPipeline(config,{registry,env:{...process.env,HARMONY_EXTERNAL_INSTALL_ENABLED:'1',HARMONY_SANDBOX_TRANSPORT:'ssh'},bridge,device:new PythonHdcDevice({...config,deviceTransport:'local',hdcExecutable:emulator.hdc,hdcTarget:emulator.target})});
  store.assertRunnable(task);store.transition(task.taskId,{state:'running',stage:'preparing'});
  const result=await pipeline.run(task,{emit:async event=>{
   const patch={state:'running',stage:event.stage},e=event.evidence;
   if(e?.artifactPath)patch.artifact={path:e.artifactPath,sha256:e.sha256,bytes:e.artifactBytes,checkpointVersion:e.checkpointVersion,appId:e.appId,bundleName:e.bundleName,versionCode:e.versionCode,versionName:e.versionName,certSha256:e.certSha256,installationPossible:e.installationPossible};
   if(['installing','verifying'].includes(event.stage)){const latest=store.get(task.taskId,task.ownerId,task.deviceId);if(latest.artifact)patch.artifact={...latest.artifact,installationPossible:true};}
   store.transition(task.taskId,patch,e);console.log(JSON.stringify({stage:event.stage}));
  }});
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result});
  store.close();
  const reopened=new TaskStore(path.join(directory,'tasks'));
  let persisted;try{persisted=reopened.get(task.taskId,task.ownerId,task.deviceId);}finally{reopened.close();}
  const receipt={checkedAt:new Date().toISOString(),verified:true,emulator:true,productionPhone:false,productionFlagChanged:false,commit:context.project.commit,taskId:task.taskId,persistedState:persisted.state,stages:persisted.events.map(e=>e.stage),result,registryInstalled:registry.get(context.appId,context.actor).versionCode===result.versionCode};
  fs.writeFileSync(receiptPath,JSON.stringify(receipt,null,2),{mode:0o600});
  console.log(JSON.stringify({verified:true,persistedState:receipt.persistedState,registryInstalled:receipt.registryInstalled,versionCode:result.versionCode}));
 }catch(error){
  if(task&&!store.closed)store.transition(task.taskId,{state:'failed',stage:'failed',error:{code:/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_ACCEPTANCE_FAILURE',message:'隔离验收未完成，请查私有诊断。'}});
  throw error;
 }finally{store.close();}
}
main().catch(error=>{console.error(/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_ACCEPTANCE_FAILURE');process.exitCode=1;});
