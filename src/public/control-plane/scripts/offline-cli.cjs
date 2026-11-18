'use strict';
// Root-controlled offline CLI material; no caller may supply filesystem paths or commands.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const {spawnSync}=require('node:child_process');
const tools=require('../src/tools/index.cjs');
const ROOT='/var/lib/harmony-node/offline-cli';const WORK='/var/lib/harmony-node/offline-cli-work';const SUPPORTED=new Set(['codex','claude','gemini','qwen','codebuddy','deepseek_harness']);
const fail=code=>Object.assign(Error(code),{code});
function regular(file,limit){
 for(let current=file;;current=path.dirname(current)){const s=fs.lstatSync(current);if(s.isSymbolicLink()||s.uid!==0||(s.mode&0o022))throw fail('E_OFFLINE_PATH');if(path.dirname(current)===current)break;}
 const s=fs.lstatSync(file);if(!s.isFile()||s.nlink!==1||s.size>limit)throw fail('E_OFFLINE_PATH');return s;
}
function safeExtractDirectory(directory,work=WORK) {
 if(typeof directory!=='string'||path.dirname(directory)!==work||!/^\.extract-[A-Za-z0-9_]+$/.test(path.basename(directory)))return false;
 try {
  for(let current=work;;current=path.dirname(current)){const s=fs.lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o022))return false;if(path.dirname(current)===current)break;}
  const ws=fs.lstatSync(work),s=fs.lstatSync(directory);
  return !(ws.mode&0o077)&&s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&!(s.mode&0o077);
 }catch{return false;}
}
function plan(c,toolId,version,options={}){
 if(!SUPPORTED.has(toolId))return null;
 if(c.offlineCliManifestSha256===undefined)return null;
 if(!/^[a-f0-9]{64}$/.test(c.offlineCliManifestSha256||''))throw fail('E_OFFLINE_UNAVAILABLE');
 const root=options.root||ROOT,file=path.join(root,'manifest.json');(options.regular||regular)(file,16384);const data=fs.readFileSync(file);
 if(crypto.createHash('sha256').update(data).digest('hex')!==c.offlineCliManifestSha256)throw fail('E_OFFLINE_HASH');
 const manifest=JSON.parse(data),items=manifest?.bundles?.filter(item=>item?.tool===toolId);
 if(manifest?.version!==1||!Array.isArray(manifest.bundles)||items.length!==1)throw fail('E_OFFLINE_UNAVAILABLE');
 const item=items[0],filename=toolId+'-linux-x64-npm-cache.tar';
 if(item.file!==filename||item.platform!=='linux-x64-glibc'||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(item.version||'')||!/^[a-f0-9]{64}$/.test(item.sha256||'')||(version!==undefined&&version!==item.version))throw fail('E_OFFLINE_MANIFEST');
 (options.regular||regular)(path.join(root,filename),1024**3);
 const tool=tools.listTools().find(t=>t.id===toolId);
 if(!tool)throw fail('E_OFFLINE_MANIFEST');
 return {toolId,version:item.version,packageName:tool.packageName,executable:tool.executable,
  integrity:'sha256-'+Buffer.from(item.sha256,'hex').toString('base64'),sources:tool.sources,platform:'linux',arch:'x64',offline:true};
}
async function install(c,toolId,version,integrity){
 const entry=plan(c,toolId,version);if(!entry||entry.integrity!==integrity)throw fail('E_PLAN_CHANGED');
 const sha=Buffer.from(integrity.slice(7),'base64').toString('hex');let directory,uncertain=false;
 try{
  const result=spawnSync('/usr/bin/python3',[path.join(__dirname,'offline-cli-extract.py'),toolId,sha],{encoding:'utf8',timeout:120000,stdio:['ignore','pipe','ignore'],env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
  directory=result.stdout?.trim();if(result.error?.code==='ETIMEDOUT'){uncertain=true;throw fail('E_OFFLINE_TIMEOUT');}
  if(result.status!==0||!safeExtractDirectory(directory))throw fail('E_OFFLINE_EXTRACT');
  const helper=require('./node-helper.cjs');
  const context={installRoot:c.installRoot,installerUid:c.installerUid,installerGid:c.installerGid,trustedNodeBin:c.trustedNodeBin,installTimeoutMs:300000,
    verifyCandidate:(id,v)=>helper.verifyToolSandbox(c,id,v)};
  const resultInstall=await tools.installOfflineTool({toolId,version,bundleDir:directory,integrity},context);
  await helper.enableInstalledTool(c,toolId,version,{probe:async()=>({status:'installed_not_authorized',version})});
  return {...resultInstall,versionVerified:true,offline:true};
 }catch(error){if(/TIMEOUT|CANCELLED|OUTPUT_LIMIT/.test(error.code||''))uncertain=true;throw error;}
 finally{if(!uncertain&&safeExtractDirectory(directory))fs.rmSync(directory,{recursive:true,force:true});}
}
async function main(){
 if(process.platform!=='linux'||process.getuid()!==0||process.argv.length!==3||!SUPPORTED.has(process.argv[2]))throw fail('E_OFFLINE_INPUT');
 const helper=require('./node-helper.cjs'),c=helper.loadConfig(),entry=plan(c,process.argv[2]);if(!entry)throw fail('E_OFFLINE_UNAVAILABLE');
 const lock=path.join(c.installRoot,'.install.lock');let fd,token=crypto.randomBytes(24).toString('hex'),uncertain=false;
 try{fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,token}));fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;}catch{throw fail('E_NODE_BUSY');}
 try{const result=await install(c,entry.toolId,entry.version,entry.integrity);process.stdout.write(JSON.stringify({ok:true,...result,authenticated:false,modelVerified:false}));}
 catch(error){if(/TIMEOUT|CANCELLED|OUTPUT_LIMIT/.test(error.code||''))uncertain=true;throw error;}
 finally{if(!uncertain)try{const value=JSON.parse(fs.readFileSync(lock));if(value.token===token)fs.unlinkSync(lock);}catch{}}
}
if(require.main===module)main().catch(error=>{const code=/^E_[A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'E_OFFLINE_FAILED';process.stdout.write(JSON.stringify({ok:false,error:{code}}));process.exitCode=1;});
module.exports={regular,plan,install,safeExtractDirectory};
