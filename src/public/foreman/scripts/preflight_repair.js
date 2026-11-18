'use strict';
// Explicit local preflight: induce a compile error, allow one real AI repair; no device installation.
const fs=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');
const { createProvider }=require('../src/providers');const { loadPipelineConfig,createPipeline }=require('../src/pipeline-adapters');const { workspaceRoot }=require('../src/config');
async function main(){
  const input=loadPipelineConfig(process.env.PIPELINE_CONFIG_FILE||path.join(workspaceRoot,'local/config/pipeline.json'));
  if(!/^[a-f0-9]{64}$/.test(input.identities?.[input.defaultAppId]?.certSha256||''))throw Object.assign(new Error(),{code:'E_PREFLIGHT_IDENTITY'});
  const root=path.join(workspaceRoot,'local/workspaces/preflight',crypto.randomBytes(12).toString('hex'));await fs.mkdir(root,{recursive:true,mode:0o700});
  const config={...input,workspaceRoot:path.join(root,'tasks'),versionLedger:path.join(root,'versions.json')};const actual=createProvider();
  if(actual.name==='echo')throw Object.assign(new Error(),{code:'E_PREFLIGHT_PROVIDER'});
  let calls=0,repairs=0;
  const provider={name:actual.name,call(prompt,done){calls++;if(calls===1)return done(null,JSON.stringify({files:[{path:'entry/src/main/ets/pages/Index.ets',content:'@Entry\n@Component\nstruct Index { build() { Column() { Text(notDefinedAtAll) } } }'}]}));return actual.call(prompt,done);}};
  const device={async install({sha256,bundleName,versionCode,versionName,emit}){await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:sha256,installedBundleName:bundleName,installedVersionCode:versionCode,installedVersionName:versionName};}};
  const pipeline=createPipeline(config,{device});const task={taskId:crypto.randomUUID(),ownerId:'preflight-owner',deviceId:'preflight-device',kind:'create',text:'创建一个离线计数器页面，提供加一和重置按钮，不申请任何权限。'};
  await pipeline.run(task,{provider,emit:async event=>{if(event.stage==='repairing')repairs++;}});
  if(calls!==2||repairs!==1)throw Object.assign(new Error(),{code:'E_PREFLIGHT_REPAIR'});
  console.log(JSON.stringify({status:'repair_preflight_passed',initialErrorInduced:true,realAIRepair:true,realBuildAndSignatureVerification:true,delivery:'stub_not_installed',uiFunctionalityTested:false}));
}
if(require.main===module)main().catch(error=>{console.error(/^E_[A-Z0-9_]+$/.test(error?.code||'')?error.code:'E_PREFLIGHT');process.exitCode=1;});
module.exports={main};
