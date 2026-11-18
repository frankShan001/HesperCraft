'use strict';
// Explicit preparation of an isolated acceptance identity; never installs an app.
const fs=require('node:fs/promises');
const path=require('node:path');
const {AppRegistry}=require('../../foreman/src/app-registry');
const {loadPipelineConfig}=require('../../foreman/src/pipeline-adapters');
const root=path.resolve(__dirname,'../../../..');
async function main(){
 if(process.argv.slice(2).join(' ')!=='--prepare')throw Object.assign(Error(),{code:'E_ACCEPTANCE_ARGUMENT'});
 const directory=path.join(root,'local/state/external-acceptance-20261104');await fs.mkdir(directory,{recursive:true,mode:0o700});
 const config=loadPipelineConfig(path.join(root,'local/config/pipeline.json'));
 const registry=new AppRegistry({directory:path.join(directory,'registry'),workspaceRoot:path.join(root,'local/workspaces'),devEcoHome:config.devEcoHome});
 const actor={ownerId:'acceptance-owner',deviceId:'acceptance-emulator'};
 const app=await registry.create({...actor,name:'开源 H5 模板验收',requestId:'external-h5-source-20261104'});
 const identity=await registry.ensureExternalIdentity(app.appId,actor,async stage=>console.log(JSON.stringify({stage})));
 const context={version:1,createdAt:new Date().toISOString(),actor,appId:app.appId,
  project:{id:'acceptance-h5-template',repository:'https://github.com/yuyudifiesh/arkts-h5app-example.git',commit:'f16730c130863711660e054f37eaee1a439bce7a',subPath:''},
  identity:{bundleName:identity.bundleName,versionCode:identity.versionCode,versionName:identity.versionName,
   certSha256:identity.certSha256,baselineSha256:identity.baselineSha256}};
 const target=path.join(directory,'context.json'),temporary=target+'.tmp';await fs.writeFile(temporary,JSON.stringify(context,null,2),{mode:0o600});await fs.rename(temporary,target);
 console.log(JSON.stringify({prepared:true,baselineVerified:!!identity.baselineSha256,isolatedAcceptance:true}));
}
main().catch(error=>{console.error(/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_ACCEPTANCE_PREPARE');process.exitCode=1});
