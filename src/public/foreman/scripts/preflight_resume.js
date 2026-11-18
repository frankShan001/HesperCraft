'use strict';
// Explicit local preflight of a previously retained HAP; device is always simulated.
const fs=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');
const {loadPipelineConfig,createPipeline}=require('../src/pipeline-adapters');const {workspaceRoot}=require('../src/config');
async function main(){
  const input=loadPipelineConfig(process.env.PIPELINE_CONFIG_FILE||path.join(workspaceRoot,'local/config/pipeline.json'));
  const configIdentity=input.identities?.[input.defaultAppId];if(!/^[a-f0-9]{64}$/.test(configIdentity?.certSha256||''))throw Object.assign(new Error(),{code:'E_PREFLIGHT_IDENTITY'});
  const parent=path.join(workspaceRoot,'local/workspaces/preflight');let runs=await fs.readdir(parent,{withFileTypes:true});runs=runs.filter(x=>x.isDirectory()).map(x=>x.name);
  const choices=[];for(const name of runs){const dir=path.join(parent,name);try{const ledger=JSON.parse(await fs.readFile(path.join(dir,'versions.json'),'utf8'));if(ledger.version===1&&Object.keys(ledger.tasks||{}).length>=2)choices.push({dir,ledger,mtime:(await fs.stat(dir)).mtimeMs});}catch{}}
  choices.sort((a,b)=>b.mtime-a.mtime);const selected=choices[0];if(!selected)throw Object.assign(new Error(),{code:'E_PREFLIGHT_ARTIFACT'});
  const workRoot=path.join(selected.dir,'tasks');const dirs=await fs.readdir(workRoot,{withFileTypes:true});let found;
  for(const id of Object.keys(selected.ledger.tasks)){
    const entry=dirs.find(x=>x.isDirectory()&&x.name.startsWith(id+'-'));if(!entry)continue;
    const workspace=path.join(workRoot,entry.name),hapPath=path.join(workspace,'entry/build/default/outputs/default/entry-default-signed.hap');
    try{const stat=await fs.lstat(hapPath);if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1)continue;const hash=crypto.createHash('sha256').update(await fs.readFile(hapPath)).digest('hex');found={id,workspace,hapPath,stat,hash,allocation:selected.ledger.tasks[id]};break;}catch{}
  }
  if(!found||found.allocation.appId!==input.defaultAppId)throw Object.assign(new Error(),{code:'E_PREFLIGHT_ARTIFACT'});
  const device={async install({sha256,bundleName,versionCode,versionName,emit}){await emit({stage:'installing'});await emit({stage:'verifying'});return {receivedSha256:sha256,installedBundleName:bundleName,installedVersionCode:versionCode,installedVersionName:versionName};}};
  const pipeline=createPipeline({...input,workspaceRoot:workRoot,versionLedger:path.join(selected.dir,'versions.json')},{device});
  const task={taskId:found.id,ownerId:'preflight-owner',deviceId:'preflight-device',kind:'create',text:'local resume verification',stage:'resume_queued',workspace:found.workspace,
    artifact:{checkpointVersion:1,path:found.hapPath,sha256:found.hash,bytes:found.stat.size,appId:input.defaultAppId,
      bundleName:configIdentity.bundleName,versionCode:found.allocation.versionCode,versionName:found.allocation.versionName,
      certSha256:configIdentity.certSha256,installationPossible:false}};
  const result=await pipeline.resume(task,{emit:async()=>{}});if(result.versionCode!==found.allocation.versionCode)throw Object.assign(new Error(),{code:'E_PREFLIGHT_VERIFY'});
  console.log(JSON.stringify({status:'resume_preflight_passed',retainedHapReverified:true,originalVersionReused:true,checkpoint:'synthetic_preflight_fixture',delivery:'stub_not_installed'}));
}
if(require.main===module)main().catch(error=>{console.error(/^E_[A-Z0-9_]+$/.test(error?.code||'')?error.code:'E_PREFLIGHT');process.exitCode=1;});
module.exports={main};
