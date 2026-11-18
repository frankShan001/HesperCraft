'use strict';
// Runs only as Foreman, reads the same fixed pipeline configuration and emits a digest.
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'../../../..');
const {loadPipelineConfig}=require('../../foreman/src/pipeline-adapters');
const {privateJson}=require('../../foreman/src/agc-signing');
(async()=>{
  const file=path.join(root,'local/config/pipeline.json');
  for(let p=file;;p=path.dirname(p)){
    if(fs.lstatSync(p).isSymbolicLink())throw Error();
    if(path.dirname(p)===p)break;
  }
  const config=loadPipelineConfig(file);
  const configured=p=>path.isAbsolute(p)?p:path.resolve(root,p);
  const query=config.deviceTransport==='ssh'?{op:'identity',transport:'ssh'}:{op:'identity',transport:'local',
    hdc:config.hdcExecutable?configured(config.hdcExecutable):path.join(configured(config.devEcoHome),'sdk/default/openharmony/toolchains/hdc'),target:config.hdcTarget};
  const env={PATH:process.env.PATH||'/usr/bin:/bin',HOME:process.env.HOME||'/',PYTHONPATH:path.join(root,'src/public/delivery'),PYTHONIOENCODING:'utf-8'};
  const value=await privateJson(process.argv[2], 'harmony_delivery.device_identity',query,{env,timeout:90000});
  if(!/^[A-Fa-f0-9]{8,128}$/.test(value?.udid||''))throw Error();
  process.stdout.write(JSON.stringify({digest:crypto.createHash('sha256').update(value.udid.toLowerCase()).digest('hex')}));
})().catch(()=>{process.stdout.write('{"error":"E_DEVICE_IDENTITY"}');process.exitCode=1;});
