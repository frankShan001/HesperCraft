'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {StringDecoder}=require('node:string_decoder');
const REPO=path.resolve(__dirname,'../../../..');
const fail=(code,retryable=false)=>Object.assign(new Error(code==='E_AGC_SHARED_CERT_MISSING'?'工厂使用的调试证书已不在当前 AGC 账号中。请在工作室核对原证书与账号；已有应用和签名材料保留，不会自动重建证书。':'请在工作室管理台检查 AGC、设备与签名环境。'),{code,retryable});

/** Structured private IPC. No raw output, secrets or device identity enter errors/logs. */
function privateJson(python,moduleName,input,{env,timeout=900000,spawnProcess=spawn}={}) {
  return new Promise((resolve,reject)=>{
    let child,timer,finished=false,size=0,output='';const decoder=new StringDecoder('utf8');
    const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);error?reject(error):resolve(value);};
    try {child=spawnProcess(python,['-m',moduleName],{cwd:path.join(REPO,'src/public/delivery'),
      env,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});}
    catch {finish(fail('E_SIGNING_TOOL',true));return;}
    timer=setTimeout(()=>{child.kill();finish(fail('E_APP_SIGNING_UNCERTAIN'));},timeout);
    child.stdout.on('data',chunk=>{
      size+=chunk.length;
      if(size>16384){child.kill();finish(fail('E_APP_SIGNING_UNCERTAIN'));}
      else output+=decoder.write(chunk);
    });
    child.on('error',()=>finish(fail('E_SIGNING_TOOL',true)));
    child.on('close',code=>{
      if(finished)return;output+=decoder.end();let value;
      try{value=JSON.parse(output);}catch{finish(fail('E_APP_SIGNING_UNCERTAIN'));return;}
      if(code!==0||value?.ok!==true){
        const safe=/^E_[A-Z0-9_]{1,60}$/.test(value?.code||'')?value.code:'E_APP_SIGNING_UNCERTAIN';
        finish(fail(safe,value?.canRetry===true));return;
      }
      finish(null,value.data||value);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(input));
  });
}

function privateConfigPresent(filename) {
  try {
    if(!path.isAbsolute(filename))return false;
    for(let current=filename;;current=path.dirname(current)) {
      if(fs.lstatSync(current).isSymbolicLink())return false;
      if(path.dirname(current)===current)break;
    }
    const stat=fs.lstatSync(filename);
    return stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=16384&&
      (process.platform==='win32'||((stat.mode&0o777)===0o600&&stat.uid===process.getuid()));
  } catch {return false;}
}

function createAgcSigningAdapter(config,{env=process.env,call=privateJson}={}) {
  const configured=value=>path.isAbsolute(value)?value:path.join(REPO,value);
  const configPath=env.FACTORY_AGC_CONFIG|| (process.platform==='win32'?
    path.join(REPO,'local/config/agc-signing.json'):'/etc/harmony-node/agc-signing.json');
  const privateRoot=path.join(REPO,'local/signing/agc');
  const workspaceRoot=path.join(REPO,'local/workspaces');
  const childEnv={PYTHONPATH:path.join(REPO,'src/public/delivery'),PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',FACTORY_AGC_CONFIG:configPath};
  for(const key of ['PATH','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','LANG','HOME','USERPROFILE','JAVA_HOME','FACTORY_DELIVERY_ENV_FILE'])
    if(typeof env[key]==='string')childEnv[key]=env[key];
  const python=config.pythonExecutable||(process.platform==='win32'?'py':'python3');
  const hardware=async()=>{const devices=require('./device-context'),effective=devices.configFor(config);
    const query=effective.deviceTransport==='ssh'?{op:'identity',transport:'ssh',...(effective.deviceTarget?{target:effective.deviceTarget}:{})}:
      {op:'identity',transport:'local',hdc:effective.hdcExecutable?configured(effective.hdcExecutable):path.join(configured(effective.devEcoHome),'sdk/default/openharmony/toolchains',process.platform==='win32'?'hdc.exe':'hdc'),target:effective.hdcTarget};
    const identity=await call(python,'harmony_delivery.device_identity',query,{env:childEnv,timeout:90000});
    if(devices.current()){await devices.access('devices.observe',devices.current(),{udid:identity.udid,type:identity.type||'phone'});devices.observeIdentity(identity);}return identity;};
  const run=async ({project,devecoHome,appId,bundleName,bundleType='app',source={kind:'created'}},recover=false)=>{
    if(!prepare.isReady())throw fail('E_APP_SIGNING_NOT_READY',true);
    const bundleAllowed=bundleName==='com.harmonyfactory.app.a'+String(appId).slice(4)||
      bundleType==='app'&&bundleName==='com.hespercraft.generated.a'+String(appId).slice(4)||
      bundleType==='atomicService'&&/^com\.atomicservice\.[0-9]{8,32}$/.test(bundleName||'');
    if(!['app','atomicService'].includes(bundleType)||!/^app-[a-f0-9]{16}$/.test(appId||'')||!bundleAllowed||
      path.resolve(project)!==path.join(workspaceRoot,'apps',appId))throw fail('E_SIGNING_PROJECT',true);
    const preflight=await call(python,'harmony_delivery.signing.agc_cli',
      {op:'preflight',configPath,appId,privateRoot},{env:childEnv,timeout:30000});
    if(preflight?.status!=='configured')throw fail('E_APP_SIGNING_NOT_READY',true);
    let identity;
    try {
      identity=await hardware();
      if(identity.type==='emulator'&&require('./device-context').current()){const known=await require('./device-context').access('devices.signing',require('./device-context').current());const phone=known.devices.find(d=>d.type==='phone'&&d.udid);if(!phone)throw fail('E_DEVICE_SIGNING_REQUIRED',true);identity={...identity,udid:phone.udid};}
      if(typeof identity?.udid!=='string'||!/^[A-Fa-f0-9]{8,128}$/.test(identity.udid))throw fail('E_DEVICE_IDENTITY');
    } catch(error) {
      throw fail(/^E_DEVICE_[A-Z_]+$/.test(error.code||'')?error.code:'E_DEVICE_OFFLINE',true);
    }
    const result=await call(python,'harmony_delivery.signing.agc_cli',{op:recover?'recover':'prepare',project,appId,bundleName,
      configPath,deviceUdid:identity.udid,devecoHome,privateRoot,workspaceRoot,source,
      ...(bundleType==='atomicService'?{bundleType}:{}),
      ...(!recover?{encryptionConfigDir:path.join(privateRoot,'crypto'),...(require('./device-context').current()&&identity.type!=='emulator'?{authorizedDevices:[identity.udid]}:{})}:{})},{env:childEnv});
    if(recover) {
      if(!['fresh','resumable','prepared'].includes(result?.status))throw fail('E_APP_SIGNING_UNCERTAIN');
      return result;
    }
    if(result?.status!=='prepared'||result.buildProfilePath!==path.join(project,'build-profile.json5'))
      throw fail('E_APP_SIGNING_UNCERTAIN');
    if(bundleType==='atomicService'&&(result.bundleType!==bundleType||!/^com\.atomicservice\.[0-9]{8,32}$/.test(result.bundleName||'')))
      throw fail('E_APP_SIGNING_UNCERTAIN');
    return result;
  };
  const prepare=input=>run(input);
  prepare.hardware=hardware;
  prepare.recover=input=>run(input,true);
  prepare.expand=async({appId,devecoHome})=>{const devices=require('./device-context');if(!devices.current())return;
    const identity=await hardware(),known=await devices.access('devices.signing',devices.current());
    const udids=known.devices.filter(d=>d.type!=='emulator'&&typeof d.udid==='string').map(d=>d.udid);
    if(!udids.length)return;
    return call(python,'harmony_delivery.signing.agc_cli',{op:'expand',configPath,appId,privateRoot,deviceUdids:udids,devecoHome},{env:childEnv});
  };
  prepare.isReady=()=>privateConfigPresent(configPath);
  return prepare;
}
module.exports={createAgcSigningAdapter,privateJson};
