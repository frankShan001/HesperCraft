'use strict';
// Root-only, fixed-version CodeArts installer. The vendor shell launcher is
// deliberately excluded: it disables TLS certificate verification.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const tools=require('../src/tools/index.cjs');
const ROOT='/var/lib/harmony-node/offline-native-cli';
const WORK='/var/lib/harmony-node/offline-cli-work';
const VERSION='26.11.1';
const FILE='codearts-cn-linux-x64-native.tar.gz';
const SHA='3542be848b3ffe5cf8b02a71e6689d47689f7e2634edcc3d74caed9869bd6615';
const ELF_SHA='51d763f7b937211c76648096b3c9c6607197cde5f92ff08616bfe844cb3ab299';
const fail=code=>Object.assign(Error(code),{code});
function regular(file,limit){
  for(let current=file;;current=path.dirname(current)){
    const s=fs.lstatSync(current);
    if(s.isSymbolicLink()||s.uid!==0||(s.mode&0o022))throw fail('E_OFFLINE_PATH');
    if(path.dirname(current)===current)break;
  }
  const s=fs.lstatSync(file);
  if(!s.isFile()||s.nlink!==1||s.size>limit)throw fail('E_OFFLINE_PATH');
  return s;
}
function plan(c,toolId,version,options={}){
  if(toolId!=='codearts')return null;
  if(version!==undefined&&version!==VERSION)throw fail('E_OFFLINE_UNAVAILABLE');
  if(c.codeartsOfflineSha256===undefined)return null;
  if(c.codeartsOfflineSha256!==SHA)throw fail('E_OFFLINE_HASH');
  const root=options.root||ROOT;
  const file=path.join(root,FILE);
  if((options.regular||regular)(file,76507661).size!==76507661)throw fail('E_OFFLINE_PATH');
  const tool=tools.listTools().find(entry=>entry.id==='codearts');
  return {planId:crypto.randomUUID(),toolId:'codearts',version:VERSION,packageName:null,
    executable:'codearts',integrity:'sha256-'+Buffer.from(SHA,'hex').toString('base64'),
    sources:tool.sources,platform:'linux',arch:'x64',offline:true};
}
function assertDirectory(directory,privateMode=false){
  const stat=fs.lstatSync(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==0||(stat.mode&0o022)||(privateMode&&(stat.mode&0o077)))throw fail('E_OFFLINE_PATH');
}
function createDirectory(directory,mode){
  try{fs.mkdirSync(directory,{mode});}catch(error){if(error.code!=='EEXIST')throw error;}
  assertDirectory(directory,mode===0o700);
}
function verifyBinary(file){
  const stat=regular(file,169646208);
  if(stat.size!==169646208)throw fail('E_OFFLINE_ARCHIVE');
  const hash=crypto.createHash('sha256'),fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const first=Buffer.alloc(20);if(fs.readSync(fd,first,0,20,0)!==20||first.subarray(0,6).toString('hex')!=='7f454c460201'||first.readUInt16LE(18)!==62)throw fail('E_OFFLINE_ARCHIVE');
    const chunk=Buffer.alloc(1024*1024);let n;while((n=fs.readSync(fd,chunk,0,chunk.length,null))>0)hash.update(chunk.subarray(0,n));
  }finally{fs.closeSync(fd);}
  if(hash.digest('hex')!==ELF_SHA)throw fail('E_OFFLINE_HASH');
}
function validateSandbox(c,version,runner=spawnSync){
  if(version!==VERSION||!/^(?:sha256:)?[a-f0-9]{64}$/.test(c.aiImage||''))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const image=c.aiImage.startsWith('sha256:')?c.aiImage:'sha256:'+c.aiImage;
  const args=['run','--pull=never','--rm','--network=none','--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--pids-limit=128',...require('../src/workload-budget.cjs').containerResources('probe'),'--cpus=1.5',
    '--user',`${c.aiUid}:${c.aiGid}`,'--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,
    '--tmpfs','/tmp:rw,nosuid,nodev,size=64m,mode=1777','--env','HOME=/tmp',
    '--env','JSC_numberOfGCMarkers=1',
    '--entrypoint',`/tools/codearts/versions/${VERSION}/bin/codearts`,image,'--version'];
  const result=runner('/usr/bin/podman',args,{encoding:'utf8',timeout:30000,maxBuffer:16384,shell:false,
    env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['ignore','pipe','ignore']});
  if(result.error||result.status!==0||String(result.stdout||'').trim()!==VERSION)throw fail('E_LOCAL_VALIDATION_REQUIRED');
}
function verifyFiles(c,version){
  if(version!==VERSION)throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const binary=path.join(c.installRoot,'codearts','versions',VERSION,'bin','codearts');
  try{verifyBinary(binary);}catch{throw fail('E_LOCAL_VALIDATION_REQUIRED');}
}
function verifyInstalled(c,version,runner=spawnSync){
  verifyFiles(c,version);validateSandbox(c,version,runner);
}
async function install(c,toolId,version,integrity,deps={}){
  const entry=plan(c,toolId,version,deps);
  if(!entry)throw fail('E_OFFLINE_UNAVAILABLE');
  if(entry.integrity!==integrity)throw fail('E_PLAN_CHANGED');
  if(process.platform!=='linux'||process.getuid()!==0)throw fail('E_OFFLINE_INPUT');
  const root=c.installRoot;assertDirectory(root);
  const toolDir=path.join(root,'codearts'),versions=path.join(toolDir,'versions'),target=path.join(versions,VERSION);
  createDirectory(toolDir,0o755);createDirectory(versions,0o755);
  let extracted;
  try{
    const extraction=(deps.runner||spawnSync)('/usr/bin/python3',[path.join(__dirname,'codearts-native-extract.py'),SHA],
      {encoding:'utf8',timeout:120000,maxBuffer:4096,stdio:['ignore','pipe','ignore'],
        env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
    extracted=String(extraction.stdout||'').trim();
    if(extraction.error||extraction.status!==0||path.dirname(extracted)!==WORK||!/\.extract-[A-Za-z0-9_]+$/.test(path.basename(extracted)))throw fail('E_OFFLINE_EXTRACT');
    assertDirectory(extracted,true);verifyBinary(path.join(extracted,'bin','codearts'));
    if(fs.existsSync(target)){
      verifyBinary(path.join(target,'bin','codearts'));
    }else{
      const stage=path.join(toolDir,`.staging-${crypto.randomUUID()}`);
      createDirectory(stage,0o700);createDirectory(path.join(stage,'bin'),0o755);
      fs.copyFileSync(path.join(extracted,'bin','codearts'),path.join(stage,'bin','codearts'),fs.constants.COPYFILE_EXCL);
      fs.chmodSync(path.join(stage,'bin','codearts'),0o555);
      verifyBinary(path.join(stage,'bin','codearts'));
      fs.chmodSync(stage,0o755);
      fs.renameSync(stage,target);
    }
    (deps.validate||validateSandbox)(c,VERSION);
    const next=path.join(toolDir,`.current-${crypto.randomUUID()}`);
    fs.symlinkSync(`versions/${VERSION}`,next,'dir');
    try{fs.renameSync(next,path.join(toolDir,'current'));}catch(error){fs.unlinkSync(next);throw error;}
    return {toolId:'codearts',status:'installed_not_authorized',version:VERSION,versionVerified:true,offline:true};
  }finally{
    if(extracted&&path.dirname(extracted)===WORK&&/^\.extract-[A-Za-z0-9_]+$/.test(path.basename(extracted)))
      fs.rmSync(extracted,{recursive:true,force:true});
  }
}
module.exports={VERSION,verifyBinary,verifyFiles,plan,install,regular,validateSandbox,verifyInstalled};
