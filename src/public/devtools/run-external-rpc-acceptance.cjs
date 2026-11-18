'use strict';
// Explicit, isolated, real backend acceptance on one revalidated loopback emulator.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {AppRegistry}=require('../foreman/src/app-registry');
const {TaskStore}=require('../foreman/src/tasks');
const {SessionService}=require('../foreman/src/session-service');
const {ForemanClient,snapshot}=require('../foreman/src/client');
const {createWorkspaceApi}=require('../foreman/src/workspace-api');
const {loadPipelineConfig}=require('../foreman/src/pipeline-adapters');

const root=path.resolve(__dirname,'../../..');
const inputDir=path.join(root,'local/state/external-acceptance-20261104');
const outputRoot=path.join(root,'local/state/external-rpc-acceptance-20261104');
const upgradeRun=path.join(outputRoot,'run-2026-11-03T19-42-40-646Z-9b21eb09');
const fail=code=>Object.assign(new Error(code),{code});
function readJson(file){return JSON.parse(fs.readFileSync(file,'utf8'));}
function requireEmulator(emulator){
  if(typeof emulator?.hdc!=='string'||!path.isAbsolute(emulator.hdc)||
      emulator.target!=='127.0.0.1:15551'||!fs.statSync(emulator.hdc).isFile()) throw fail('E_ACCEPTANCE_TARGET');
  const shell=(...args)=>{
    const response=spawnSync(emulator.hdc,['-t',emulator.target,'shell',...args],
      {encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:1024*1024});
    if(response.status!==0)throw fail('E_ACCEPTANCE_TARGET');
    return response.stdout.trim();
  };
  if(!shell('param','get','const.product.cpu.abilist').split(',').includes('x86_64')||
      shell('param','get','const.ohos.apiversion')!=='24')throw fail('E_ACCEPTANCE_TARGET');
}
async function upgradeSuccessfulRun(){
  const context=readJson(path.join(inputDir,'context.json'));
  const emulator=readJson(path.join(inputDir,'emulator.json'));
  if(context.project?.repository!=='https://github.com/yuyudifiesh/arkts-h5app-example.git'||
      context.project.commit!=='f16730c130863711660e054f37eaee1a439bce7a'||
      context.project.subPath!=='')throw fail('E_ACCEPTANCE_SOURCE');
  if(path.resolve(upgradeRun)!==upgradeRun||!fs.realpathSync(upgradeRun).startsWith(fs.realpathSync(outputRoot)+path.sep)||
      fs.existsSync(path.join(upgradeRun,'upgrade-receipt.json')))throw fail('E_ACCEPTANCE_UPGRADE_STATE');
  const receipt=readJson(path.join(upgradeRun,'receipt.json'));
  if(receipt.verified!==true||receipt.versionCode!==1000001||receipt.persistedState!=='succeeded'||
      receipt.commit!==context.project.commit||receipt.emulator!=='loopback-x86_64-api24')throw fail('E_ACCEPTANCE_UPGRADE_STATE');
  requireEmulator(emulator);
  const base=loadPipelineConfig(path.join(root,'local/config/pipeline.json'));
  const config={...base,identities:{},deviceTransport:'local',hdcExecutable:emulator.hdc,hdcTarget:emulator.target};
  const store=new TaskStore(path.join(upgradeRun,'tasks'));
  let client,taskId;const stages=[];
  try{
    const originals=store.data.tasks;
    if(originals.length!==1||originals[0].state!=='succeeded'||originals[0].kind!=='external_install'||
        originals[0].result?.versionCode!==1000001||
        originals[0].sourceRef?.repository!==context.project.repository||
        originals[0].sourceRef?.commit!==context.project.commit||
        originals[0].sourceRef?.subPath!==context.project.subPath||
        originals[0].artifact?.installationPossible!==true||
        originals[0].result?.appId!==originals[0].appId||store.pending().length)
      throw fail('E_ACCEPTANCE_UPGRADE_STATE');
    const original=originals[0],actor={ownerId:original.ownerId,deviceId:original.deviceId};
    if(!/^rpc-acceptance-[a-f0-9]{12}$/.test(actor.ownerId)||
        !/^rpc-emulator-[a-f0-9]{12}$/.test(actor.deviceId))throw fail('E_ACCEPTANCE_UPGRADE_STATE');
    const profile={version:2,role:'foreman',host:'localhost',port:1,serverName:'localhost',
      ca:'-----BEGIN CERTIFICATE-----\nacceptance',serverCertSha256:'0'.repeat(64),
      credentialId:'isolated-acceptance',token:crypto.randomBytes(24).toString('hex'),...actor};
    const sessions=new SessionService({directory:store.directory,store});
    const env={HARMONY_EXTERNAL_INSTALL_ENABLED:'1',HARMONY_SANDBOX_TRANSPORT:'ssh',
      FACTORY_DELIVERY_ENV_FILE:process.env.FACTORY_DELIVERY_ENV_FILE};
    const api=createWorkspaceApi({store,profile,sessionService:sessions,env,configLoader:()=>config,
      registryFactory:options=>new AppRegistry({...options,legacyIdentities:{},legacyScope:null})});
    const request=(op,args,requestId)=>({op,args,requestId,...actor});
    const project=await api.handle(request('projects.get',{id:original.sourceRef.id},'upgrade-project-get'));
    if(project.repository!==context.project.repository||project.commit!==context.project.commit||
        project.subPath!==context.project.subPath||project.inspection?.commit!==context.project.commit||
        project.inspection?.checks?.scope?.complete!==true||
        project.inspection.checks.issues.some(issue=>issue.severity==='blocker'))throw fail('E_ACCEPTANCE_UPGRADE_STATE');
    const registry=api.getRegistry();
    const before=registry.scoped(original.appId,actor);
    const baseline={certSha256:before.certSha256,externalBaseline:structuredClone(before.externalBaseline)};
    const existing=registry.get(original.appId,actor);
    if(existing.versionCode!==1000001||existing.lastTaskId!==original.taskId||existing.origin!=='external'||
        existing.sourceAvailable!==false)throw fail('E_ACCEPTANCE_UPGRADE_STATE');
    const queued=await api.handle(request('projects.install',{id:project.id},'install-upgrade-20261104'));
    taskId=queued.taskId;
    if(queued.appId!==original.appId||store.get(taskId,actor.ownerId,actor.deviceId).state!=='queued'||
        store.list(actor.ownerId,actor.deviceId).length!==2)throw fail('E_ACCEPTANCE_UPGRADE_STATE');
    client=new ForemanClient({profile,store,provider:null,workspaceApi:api,sessionService:sessions});
    client.authenticated=true;
    client.sendTask=task=>{const view=snapshot(task,profile.token,false,store);stages.push(view.stage);
      console.log(JSON.stringify({stage:view.stage,state:view.state}));};
    await client.pump();
    const done=store.get(taskId,actor.ownerId,actor.deviceId);
    if(done.state!=='succeeded')throw fail(done.error?.code||'E_ACCEPTANCE_TASK_FAILED');
    if(!['building','signing','transferring','installing','verifying','succeeded'].every(stage=>stages.includes(stage))||
        done.result?.versionCode!==1000002||done.result?.appId!==original.appId||
        done.result?.bundleName!==original.result.bundleName)throw fail('E_ACCEPTANCE_UPGRADE_RESULT');
    const after=registry.scoped(original.appId,actor);
    if(after.certSha256!==baseline.certSha256||
        JSON.stringify(after.externalBaseline)!==JSON.stringify(baseline.externalBaseline))throw fail('E_ACCEPTANCE_UPGRADE_IDENTITY');
    const same=await api.handle(request('projects.install',{id:project.id},'install-upgrade-20261104'));
    if(same.taskId!==taskId||same.appId!==original.appId||store.list(actor.ownerId,actor.deviceId).length!==2||
        store.pending().length!==0||registry.get(original.appId,actor).versionCode!==1000002)
      throw fail('E_ACCEPTANCE_UPGRADE_IDEMPOTENCY');
    await client.stop();client=null;store.close();
    const reopened=new TaskStore(path.join(upgradeRun,'tasks'));
    let latest,appView,taskView,versions;
    try{
      latest=reopened.get(taskId,actor.ownerId,actor.deviceId);
      const reopenedSessions=new SessionService({directory:reopened.directory,store:reopened});
      const reopenedApi=createWorkspaceApi({store:reopened,profile,sessionService:reopenedSessions,env,
        configLoader:()=>config,
        registryFactory:options=>new AppRegistry({...options,legacyIdentities:{},legacyScope:null})});
      appView=(await reopenedApi.handle(request('apps.get',{appId:original.appId},'upgrade-app-get'))).app;
      taskView=(await reopenedApi.handle(request('tasks.get',{taskId},'upgrade-task-get'))).task;
      versions=await reopenedApi.handle(request('apps.versions',{appId:original.appId},'upgrade-versions'));
    }finally{reopened.close();}
    if(latest.state!=='succeeded'||latest.result?.versionCode!==1000002||
        appView.versionCode!==1000002||appView.lastTaskId!==taskId||appView.origin!=='external'||
        taskView.origin!=='external'||appView.sourceAvailable!==false||taskView.canImprove!==false||
        appView.sourceRef?.commit!==context.project.commit||taskView.sourceRef?.commit!==context.project.commit||
        versions.items.length!==2||versions.items[0].versionCode!==1000001||
        versions.items[1].versionCode!==1000002)throw fail('E_ACCEPTANCE_UPGRADE_PERSISTENCE');
    const upgradeReceipt={checkedAt:new Date().toISOString(),verified:true,
      sameSourceCommit:true,sameAppIdentity:true,emulator:'loopback-x86_64-api24',
      productionPhone:false,productionFlagChanged:false,versionBefore:1000001,versionAfter:1000002,
      stages,idempotentRequest:true,persistedState:latest.state,
      appOrigin:appView.origin,taskOrigin:taskView.origin,sourceAvailable:appView.sourceAvailable};
    fs.writeFileSync(path.join(upgradeRun,'upgrade-receipt.json'),JSON.stringify(upgradeReceipt,null,2),{flag:'wx',mode:0o600});
    console.log(JSON.stringify({verified:true,versionCode:1000002,idempotentRequest:true,
      persistedState:latest.state,appOrigin:appView.origin,taskOrigin:taskView.origin}));
  }catch(error){
    const code=/^E_[A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'E_ACCEPTANCE_FAILURE';
    fs.writeFileSync(path.join(upgradeRun,'upgrade-failure.json'),JSON.stringify({checkedAt:new Date().toISOString(),
      code,taskState:taskId&&!store.closed?store.data.tasks.find(t=>t.taskId===taskId)?.state:null,stages},null,2),
    {mode:0o600});
    throw fail(code);
  }finally{await client?.stop();store.close();}
}
async function main(){
  if(process.argv.slice(2).join(' ')==='--upgrade-successful-run')return upgradeSuccessfulRun();
  if(process.argv.slice(2).join(' ')!=='--install-to-emulator')throw fail('E_ACCEPTANCE_ARGUMENT');
  const context=readJson(path.join(inputDir,'context.json'));
  const emulator=readJson(path.join(inputDir,'emulator.json'));
  if(context.version!==1||!context.project||
      context.project.repository!=='https://github.com/yuyudifiesh/arkts-h5app-example.git'||
      context.project.commit!=='f16730c130863711660e054f37eaee1a439bce7a'||
      context.project.subPath!=='')throw fail('E_ACCEPTANCE_SOURCE');
  requireEmulator(emulator);
  const base=loadPipelineConfig(path.join(root,'local/config/pipeline.json'));
  const config={...base,identities:{},deviceTransport:'local',hdcExecutable:emulator.hdc,hdcTarget:emulator.target};
  const runDir=path.join(outputRoot,'run-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(runDir,{recursive:true,mode:0o700});
  const suffix=crypto.randomBytes(6).toString('hex');
  const actor={ownerId:'rpc-acceptance-'+suffix,deviceId:'rpc-emulator-'+suffix};
  const profile={version:2,role:'foreman',host:'localhost',port:1,serverName:'localhost',
    ca:'-----BEGIN CERTIFICATE-----\nacceptance',serverCertSha256:'0'.repeat(64),
    credentialId:'isolated-acceptance',token:crypto.randomBytes(24).toString('hex'),...actor};
  const store=new TaskStore(path.join(runDir,'tasks'));
  let taskId,client;
  const stages=[];
  try{
    const sessions=new SessionService({directory:store.directory,store});
    const env={HARMONY_EXTERNAL_INSTALL_ENABLED:'1',HARMONY_SANDBOX_TRANSPORT:'ssh',
      FACTORY_DELIVERY_ENV_FILE:process.env.FACTORY_DELIVERY_ENV_FILE};
    const api=createWorkspaceApi({store,profile,sessionService:sessions,env,
      configLoader:()=>config,
      registryFactory:options=>new AppRegistry({...options,legacyIdentities:{},legacyScope:null})});
    const request=(op,args,requestId)=>({op,args,requestId,...actor});
    const project=await api.handle(request('projects.add',
      {name:'开源 H5 模板 RPC 验收',repository:context.project.repository,
        commit:context.project.commit,subPath:context.project.subPath},'add'));
    let inspection;
    for(let attempt=0;attempt<2;attempt++){
      try{inspection=await api.handle(request('projects.inspect',{id:project.id},'inspect-'+attempt));break;}
      catch(error){if(error.code!=='E_SANDBOX_COMMAND'||attempt===1)throw error;
        console.log(JSON.stringify({stage:'inspect_retry',reason:'E_SANDBOX_COMMAND'}));}
    }
    if(inspection.commit!==context.project.commit||inspection.checks?.scope?.complete!==true||
        inspection.checks.issues.some(issue=>issue.severity==='blocker'))throw fail('E_ACCEPTANCE_REVIEW');
    console.log(JSON.stringify({stage:'inspected',complete:true}));
    const queued=await api.handle(request('projects.install',{id:project.id},'install'));
    taskId=queued.taskId;
    if(store.get(taskId,actor.ownerId,actor.deviceId).state!=='queued')throw fail('E_ACCEPTANCE_TASK_STATE');
    const frames=[];
    client=new ForemanClient({profile,store,provider:null,workspaceApi:api,sessionService:sessions});
    client.authenticated=true;
    client.sendTask=task=>{const view=snapshot(task,profile.token,false,store);
      frames.push(view);stages.push(view.stage);
      console.log(JSON.stringify({stage:view.stage,state:view.state}));};
    await client.pump();
    const current=store.get(taskId,actor.ownerId,actor.deviceId);
    if(current.state!=='succeeded')throw fail(current.error?.code||'E_ACCEPTANCE_TASK_FAILED');
    if(!['building','signing','transferring','installing','verifying','succeeded'].every(stage=>stages.includes(stage)))
      throw fail('E_ACCEPTANCE_STAGES');
    const app=api.getRegistry().get(queued.appId,actor);
    if(app.lastTaskId!==taskId||app.versionCode!==current.result?.versionCode||
        app.bundleName!==current.result?.bundleName||app.sourceAvailable!==false)throw fail('E_ACCEPTANCE_APP');
    store.close();
    const reopened=new TaskStore(path.join(runDir,'tasks'));
    let persisted,taskView,appView;
    try{
      persisted=reopened.get(taskId,actor.ownerId,actor.deviceId);
      const reopenedSessions=new SessionService({directory:reopened.directory,store:reopened});
      const reopenedApi=createWorkspaceApi({store:reopened,profile,sessionService:reopenedSessions,env,
        configLoader:()=>config,
        registryFactory:options=>new AppRegistry({...options,legacyIdentities:{},legacyScope:null})});
      taskView=(await reopenedApi.handle(request('tasks.get',{taskId},'task-get'))).task;
      appView=(await reopenedApi.handle(request('apps.get',{appId:queued.appId},'app-get'))).app;
    }finally{reopened.close();}
    if(persisted.state!=='succeeded'||persisted.kind!=='external_install'||
        persisted.sourceRef.commit!==context.project.commit||taskView.origin!=='external'||
        appView.origin!=='external'||taskView.sourceRef?.commit!==context.project.commit||
        appView.sourceRef?.commit!==context.project.commit)throw fail('E_ACCEPTANCE_PERSISTENCE');
    const receipt={checkedAt:new Date().toISOString(),verified:true,entry:'workspace-api+ForemanClient.pump',
      isolatedActor:true,emulator:'loopback-x86_64-api24',productionPhone:false,
      productionFlagChanged:false,commit:context.project.commit,stages,
      persistedState:persisted.state,versionCode:persisted.result.versionCode,
      registryInstalled:true,sourceAvailable:app.sourceAvailable,
      taskOrigin:taskView.origin||null,appOrigin:appView.origin||null,
      cleanupPending:taskView.cleanupPending===true};
    fs.writeFileSync(path.join(runDir,'receipt.json'),JSON.stringify(receipt,null,2),{mode:0o600});
    console.log(JSON.stringify({verified:true,persistedState:receipt.persistedState,
      versionCode:receipt.versionCode,registryInstalled:true,
      taskOrigin:receipt.taskOrigin,appOrigin:receipt.appOrigin}));
  }catch(error){
    const code=/^E_[A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'E_ACCEPTANCE_FAILURE';
    fs.writeFileSync(path.join(runDir,'failure.json'),JSON.stringify({checkedAt:new Date().toISOString(),code,
      taskState:taskId&&!store.closed?store.get(taskId,actor.ownerId,actor.deviceId).state:null,stages},null,2),{mode:0o600});
    throw fail(code);
  }finally{client?.stop();store.close();}
}
main().catch(error=>{console.error(/^E_[A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'E_ACCEPTANCE_FAILURE');process.exitCode=1;});
