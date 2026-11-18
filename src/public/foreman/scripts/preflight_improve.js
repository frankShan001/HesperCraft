'use strict';
// Explicit local preflight: real AI/build/signature, simulated delivery only.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createProvider } = require('../src/providers');
const { loadPipelineConfig, createPipeline } = require('../src/pipeline-adapters');
const { workspaceRoot } = require('../src/config');

async function main() {
  const input=loadPipelineConfig(process.env.PIPELINE_CONFIG_FILE || path.join(workspaceRoot,'local/config/pipeline.json'));
  const definition=input.identities?.[input.defaultAppId];
  if (!definition || !/^[a-f0-9]{64}$/.test(definition.certSha256 || '')) throw Object.assign(new Error(),{code:'E_PREFLIGHT_IDENTITY'});
  const root=path.join(workspaceRoot,'local/workspaces/preflight',crypto.randomBytes(12).toString('hex'));
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const config={...input,workspaceRoot:path.join(root,'tasks'),versionLedger:path.join(root,'versions.json')};
  const provider=createProvider();
  if (!provider || provider.name === 'echo') throw Object.assign(new Error(),{code:'E_PREFLIGHT_PROVIDER'});
  let calls=0;
  const device={async install({sha256,bundleName,versionCode,versionName,emit}) {
    calls++; await emit({stage:'installing'}); await emit({stage:'verifying'});
    return {receivedSha256:sha256,installedBundleName:bundleName,installedVersionCode:versionCode,installedVersionName:versionName};
  }};
  const pipeline=createPipeline(config,{device});
  const ownerId='preflight-owner',deviceId='preflight-device';
  const first={taskId:crypto.randomUUID(),ownerId,deviceId,kind:'create',text:'制作离线专注计时器：默认25分钟，支持开始、暂停和重置，不申请任何权限。'};
  let checkpoint,sourceWorkspace;
  const emit=async value=>{
    if (value.evidence?.workspace) sourceWorkspace=value.evidence.workspace;
    if (value.stage==='transferring' && value.evidence?.artifactPath) checkpoint=value.evidence;
  };
  const initial=await pipeline.run(first,{provider,emit});
  if (!checkpoint || !sourceWorkspace) throw Object.assign(new Error(),{code:'E_PREFLIGHT_CHECKPOINT'});
  const index=path.join(sourceWorkspace,'entry/src/main/ets/pages/Index.ets');
  const original=await fs.readFile(index);
  const baseTask={...first,state:'succeeded',workspace:sourceWorkspace,artifact:{appId:checkpoint.appId,
    bundleName:checkpoint.bundleName,versionCode:checkpoint.versionCode,versionName:checkpoint.versionName,
    certSha256:checkpoint.certSha256,sourceFiles:checkpoint.sourceFiles}};
  const second={taskId:crypto.randomUUID(),ownerId,deviceId,kind:'improve',baseTaskId:first.taskId,
    text:'保留原有开始、暂停与重置功能，新增5分钟和25分钟两种可选择的专注时长。'};
  let improvedWorkspace;
  const upgraded=await pipeline.run(second,{provider,baseTask,emit:async value=>{if(value.evidence?.workspace) improvedWorkspace=value.evidence.workspace;}});
  if (upgraded.versionCode<=initial.versionCode || calls!==2 || !improvedWorkspace || improvedWorkspace===sourceWorkspace ||
      !original.equals(await fs.readFile(index))) throw Object.assign(new Error(),{code:'E_PREFLIGHT_VERIFY'});
  const improved=await fs.readFile(path.join(improvedWorkspace,'entry/src/main/ets/pages/Index.ets'),'utf8');
  const sourceOptions=(/\b5\b|\b300\b/.test(improved) && /\b25\b|\b1500\b/.test(improved));
  console.log(JSON.stringify({status:'preflight_passed',realAI:true,realBuildAndSignatureVerification:true,
    delivery:'stub_not_installed',baseWorkspacePreserved:true,versionIncreased:true,
    durationOptionsMentionedInSource:sourceOptions,uiFunctionalityTested:false}));
}
if (require.main===module) main().catch(error=>{const code=/^E_[A-Z0-9_]+$/.test(error?.code || '')?error.code:'E_PREFLIGHT';console.error(code);process.exitCode=1;});
module.exports={main};
