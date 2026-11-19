'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');

const AGC_FILE='/etc/harmony-node/agc-signing.json';
const AGC_STATUS_FILE='/etc/harmony-node/agc-signing-status.json';
const fail=code=>Object.assign(new Error(code),{code});

function validate(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['version','clientId','clientSecret','projectId','allowDeviceRegistration','allowedDeviceSha256'].includes(key))||value.version!==1)throw fail('E_AGC_CONFIG');
  const valid=(part,max)=>typeof part==='string'&&part.length>0&&Buffer.byteLength(part)<=max&&part===part.trim()&&!/[\x00-\x1f\x7f]/.test(part);
  if(!valid(value.clientId,256)||!valid(value.clientSecret,2048)||!(value.projectId===undefined||value.projectId===''||typeof value.projectId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.projectId))||!(value.allowDeviceRegistration===undefined||typeof value.allowDeviceRegistration==='boolean'))throw fail('E_AGC_CONFIG');
  if(value.allowDeviceRegistration===true&&!/^[a-f0-9]{64}$/.test(value.allowedDeviceSha256||''))throw fail('E_AGC_CONFIG');
  return {version:1,clientId:value.clientId,clientSecret:value.clientSecret,projectId:value.projectId||'',allowDeviceRegistration:value.allowDeviceRegistration===true,...(value.allowDeviceRegistration===true?{allowedDeviceSha256:value.allowedDeviceSha256}:{})};
}
function fileFor(deps){return deps.file||AGC_FILE;}
function statusFileFor(deps){return deps.statusFile||(deps.file?deps.file+'.status.json':AGC_STATUS_FILE);}
function revision(config){return crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex');}
function checked(file,c,allowMissing=false) {
  let s;try{s=fs.lstatSync(file);}catch(e){if(allowMissing&&e.code==='ENOENT')return null;throw fail('E_AGC_FILE');}
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>4096||
    (process.platform==='linux'&&(s.uid!==c.foremanUid||s.gid!==c.foremanGid||(s.mode&0o777)!==0o600)))throw fail('E_AGC_FILE');
  return s;
}
function checkedDir(file,allowTestOwner=false) {
  const dir=path.dirname(file),s=fs.lstatSync(dir);
  const expectedUid=allowTestOwner?process.geteuid?.():0;
  if(!s.isDirectory()||s.isSymbolicLink()||(process.platform==='linux'&&(s.uid!==expectedUid||(s.mode&0o022)!==0)))throw fail('E_AGC_FILE');
  return dir;
}
function read(file,c) {
  const original=checked(file,c),fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const opened=fs.fstatSync(fd);if(opened.dev!==original.dev||opened.ino!==original.ino||opened.size>4096)throw fail('E_AGC_FILE');return validate(JSON.parse(fs.readFileSync(fd,'utf8')));}
  catch(e){throw e.code==='E_AGC_FILE'||e.code==='E_AGC_CONFIG'?e:fail('E_AGC_FILE');}
  finally{fs.closeSync(fd);}
}
function readStatus(file){
  let s;try{s=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw fail('E_AGC_STATUS_FILE');}
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>1024||(process.platform==='linux'&&(s.uid!==process.geteuid()||(s.mode&0o777)!==0o600)))throw fail('E_AGC_STATUS_FILE');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const opened=fs.fstatSync(fd);if(opened.dev!==s.dev||opened.ino!==s.ino||opened.size>1024)throw fail('E_AGC_STATUS_FILE');return JSON.parse(fs.readFileSync(fd,'utf8'));}
  catch{throw fail('E_AGC_STATUS_FILE');}finally{fs.closeSync(fd);}
}
function writeStatus(file,value,deps={}){
  const dir=checkedDir(file,!!deps.file);readStatus(file);
  const temp=path.join(dir,'.agc-status-'+crypto.randomBytes(12).toString('hex'));
  let fd;try{fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;readStatus(file);fs.renameSync(temp,file);
    if(process.platform==='linux'){const dirFd=fs.openSync(dir,'r');try{fs.fsyncSync(dirFd);}finally{fs.closeSync(dirFd);}}
  }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
}
async function deviceFingerprint(c) {
  return new Promise((resolve,reject)=>{
    if(!Number.isSafeInteger(c.foremanUid)||!Number.isSafeInteger(c.foremanGid)||!path.isAbsolute(c.foremanPython||'')||!path.isAbsolute(c.repoRoot||''))return reject(fail('E_DEVICE_CONFIG'));
    const child=spawn(process.execPath,[path.join(c.repoRoot,'src/public/control-plane/scripts/agc-device-fingerprint.cjs'),c.foremanPython],{
      uid:c.foremanUid,gid:c.foremanGid,cwd:c.foremanHome||'/',shell:false,stdio:['ignore','pipe','ignore'],
      env:{PATH:'/usr/bin:/bin',HOME:c.foremanHome||'/'}});
    let output='',done=false;const finish=(err,result)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(result);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(fail('E_DEVICE_OFFLINE'));},100000);
    child.stdout.on('data',chunk=>{output+=chunk.toString();if(output.length>1024){child.kill();finish(fail('E_DEVICE_IDENTITY'));}});
    child.on('error',()=>finish(fail('E_DEVICE_OFFLINE')));
    child.on('close',code=>{let value;try{value=JSON.parse(output);}catch{return finish(fail('E_DEVICE_IDENTITY'));}
      if(code!==0||!/^[a-f0-9]{64}$/.test(value?.digest||''))return finish(fail('E_DEVICE_IDENTITY'));
      finish(null,value.digest);});
  });
}
async function save(c,value,deps={}) {
  const file=fileFor(deps),dir=checkedDir(file,!!deps.file);
  const selectionOnly=value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&(Object.hasOwn(value,'projectId')||Object.hasOwn(value,'allowDeviceRegistration'));
  let merged;
  if(selectionOnly) {
    const previous=read(file,c);
    if(Object.hasOwn(value,'allowDeviceRegistration')) {
      if(typeof value.allowDeviceRegistration!=='boolean')throw fail('E_AGC_CONFIG');
      merged={...previous,allowDeviceRegistration:value.allowDeviceRegistration};
      if(value.allowDeviceRegistration) merged.allowedDeviceSha256=await (deps.deviceFingerprint||deviceFingerprint)(c);
      else delete merged.allowedDeviceSha256;
    } else {
      merged={...previous,...value};
      if(value.projectId!==previous.projectId){merged.allowDeviceRegistration=false;delete merged.allowedDeviceSha256;}
    }
  } else {
    if(value?.allowDeviceRegistration!==undefined||value?.allowedDeviceSha256!==undefined)throw fail('E_AGC_CONFIG');
    merged=value;
  }
  const config=validate(merged);
  checked(file,c,true);
  const temp=path.join(dir,'.agc-signing-'+crypto.randomBytes(12).toString('hex'));
  let fd;
  try{
    fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(config)+'\n');
    if(process.platform==='linux'&&(c.foremanUid!==process.geteuid()||c.foremanGid!==process.getegid()))fs.fchownSync(fd,c.foremanUid,c.foremanGid);
    fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    checked(file,c,true);fs.renameSync(temp,file);
    if(process.platform==='linux'){const dirFd=fs.openSync(dir,'r');try{fs.fsyncSync(dirFd);}finally{fs.closeSync(dirFd);}}
  }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
  return {configured:true,state:'configured_unchecked',projectSelected:!!config.projectId,allowDeviceRegistration:config.allowDeviceRegistration};
}
function status(c,deps={}) {
  const file=fileFor(deps);
  if(!checked(file,c,true))return {configured:false,state:'not_configured',projectSelected:false};
  const config=read(file,c),last=readStatus(statusFileFor(deps));
  const matching=last&&last.revision===revision(config)&&['ready','selection_required','checking','check_failed'].includes(last.state);
  return {configured:true,state:matching?last.state:'configured_unchecked',projectSelected:!!config.projectId,allowDeviceRegistration:config.allowDeviceRegistration,
    ...(matching&&typeof last.checkedAt==='string'?{checkedAt:last.checkedAt}:{}),
    ...(matching&&last.state==='check_failed'&&/^E_[A-Z0-9_]{1,60}$/.test(last.code||'')?{code:last.code}:{})};
}
function phoneInstallAccount(c) {
  const config=read(AGC_FILE,c), last=readStatus(AGC_STATUS_FILE);
  if(!config.projectId||last?.state!=='ready'||last.revision!==revision(config))throw fail('E_AGC_NOT_VERIFIED');
  return config;
}
function runCheck(c,config) {
  return new Promise((resolve,reject)=>{
    if(!Number.isSafeInteger(c.foremanUid)||!Number.isSafeInteger(c.foremanGid)||typeof c.repoRoot!=='string'||!path.isAbsolute(c.repoRoot))return reject(fail('E_AGC_EXECUTOR_UNAVAILABLE'));
    // The read-only AGC check uses the standard library; fresh nodes need no DevEco CLI or Python wheel install for this step.
    const python=typeof c.foremanPython==='string'&&path.isAbsolute(c.foremanPython)&&fs.existsSync(c.foremanPython)?c.foremanPython:'/usr/bin/python3';
    const child=spawn(python,['-m','harmony_delivery.signing.agc_cli'],{
      cwd:c.foremanHome||'/',uid:c.foremanUid,gid:c.foremanGid,shell:false,
      stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',HOME:c.foremanHome||'/',PYTHONPATH:path.join(c.repoRoot,'src/public/delivery')}
    });
    let done=false,out='',size=0;
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(value);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(fail('E_AGC_CHECK_TIMEOUT'));},30000);
    child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{size+=Buffer.byteLength(chunk);if(size>32768){child.kill('SIGTERM');finish(fail('E_AGC_CHECK_OUTPUT'));}else out+=chunk;});
    child.on('error',()=>finish(fail('E_AGC_EXECUTOR_UNAVAILABLE')));
    child.on('close',code=>{if(done)return;let result;try{result=JSON.parse(out);}catch{return finish(fail('E_AGC_CHECK_OUTPUT'));}
      if(code!==0||result?.ok!==true){const errorCode=result?.code;return finish(fail(typeof errorCode==='string'&&/^E_[A-Z0-9_]{1,60}$/.test(errorCode)?errorCode:'E_AGC_CHECK_FAILED'));}
      const data=result.data;if(!data||!['ready','selection_required'].includes(data.status)||!Array.isArray(data.projects)||data.projects.length>100||data.projects.some(p=>!p||typeof p.projectId!=='string'||p.projectId.length>256||typeof p.name!=='string'||p.name.length>256))return finish(fail('E_AGC_CHECK_OUTPUT'));
      finish(null,{status:data.status,projects:data.projects.map(p=>({projectId:p.projectId,name:p.name}))});
    });
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({op:'check',clientId:config.clientId,clientSecret:config.clientSecret,...(config.projectId?{projectId:config.projectId}:{})}));
  });
}
async function check(c,deps={}) {
  const file=fileFor(deps);if(!checked(file,c,true))throw fail('E_AGC_NOT_CONFIGURED');
  const config=read(file,c),statusFile=statusFileFor(deps),hash=revision(config);
  writeStatus(statusFile,{revision:hash,state:'checking',checkedAt:new Date().toISOString()},deps);
  try{const result=await (deps.runCheck||runCheck)(c,config);
    if(!result||!['ready','selection_required'].includes(result.status)||!Array.isArray(result.projects))throw fail('E_AGC_CHECK_OUTPUT');
    writeStatus(statusFile,{revision:hash,state:result.status,checkedAt:new Date().toISOString()},deps);
    return result;
  }catch(error){const code=typeof error.code==='string'&&/^E_[A-Z0-9_]{1,60}$/.test(error.code)?error.code:'E_AGC_CHECK_FAILED';
    writeStatus(statusFile,{revision:hash,state:'check_failed',code,checkedAt:new Date().toISOString()},deps);
    throw fail(code);
  }
}
module.exports={AGC_FILE,AGC_STATUS_FILE,validate,phoneInstallAccount,save,status,check,runCheck};
