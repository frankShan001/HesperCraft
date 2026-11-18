'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {createAgcSigningAdapter,privateJson}=require('../src/agc-signing');
const ROOT=path.resolve(__dirname,'../../../..');
const appId='app-0123456789abcdef';
const project=path.join(ROOT,'local/workspaces/apps',appId);
const input={project,appId,bundleName:'com.harmonyfactory.app.a0123456789abcdef',devecoHome:path.join(os.tmpdir(),'sdk')};
function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'foreman-agc-adapter-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const configPath=path.join(directory,'agc.json');
  fs.writeFileSync(configPath,JSON.stringify({version:1,clientId:'test-id',clientSecret:'private-test-secret',projectId:'1234'}),{mode:0o600});
  return {directory,configPath,config:{devEcoHome:input.devecoHome,deviceTransport:'ssh',pythonExecutable:'python-test'},
    env:{FACTORY_AGC_CONFIG:configPath,HOME:directory,FACTORY_DELIVERY_ENV_FILE:'/private/delivery.env',AI_API_KEY:'must-not-inherit'}};
}

test('missing configuration fails before device access and preserves an unsigned draft',async t=>{
  const f=fixture(t);let calls=0;
  const adapter=createAgcSigningAdapter(f.config,{env:{FACTORY_AGC_CONFIG:path.join(f.directory,'missing')},
    call:async()=>{calls++;}});
  assert.equal(adapter.isReady(),false);
  await assert.rejects(adapter(input),{code:'E_APP_SIGNING_NOT_READY',retryable:true});
  assert.equal(calls,0);
});

test('trusted target identity and configuration path go only over private stdin',async t=>{
  const f=fixture(t),calls=[];
  const adapter=createAgcSigningAdapter(f.config,{env:f.env,call:async(python,moduleName,body,options)=>{
    calls.push({python,moduleName,body,options});
    return body.op==='preflight'?{status:'configured'}:moduleName.endsWith('device_identity')?{udid:'A1'.repeat(32)}:
      {status:'prepared',buildProfilePath:path.join(project,'build-profile.json5')};
  }});
  assert.equal(adapter.isReady(),true);assert.equal((await adapter(input)).status,'prepared');
  assert.equal(calls[0].body.op,'preflight');
  assert.deepEqual(calls[1].body,{op:'identity',transport:'ssh'});
  assert.equal(calls[2].body.configPath,f.configPath);
  assert.deepEqual(calls[2].body.source,{kind:'created'});
  assert.equal(calls[2].body.encryptionConfigDir,path.join(ROOT,'local/signing/agc/crypto'));
  assert.equal(calls[2].body.deviceUdid,'A1'.repeat(32));
  assert.equal(calls[2].options.env.AI_API_KEY,undefined);
  assert(!JSON.stringify(calls).includes('private-test-secret'));
  await assert.rejects(adapter({...input,project:path.join(f.directory,'foreign')}),{code:'E_SIGNING_PROJECT'});
  assert.equal(calls.length,3);
});

test('new ordinary identity must match its app and cannot be an atomic provisional identity',async t=>{
  const f=fixture(t);const adapter=createAgcSigningAdapter(f.config,{env:f.env,call:async(_python,moduleName,body)=>body.op==='preflight'?{status:'configured'}:moduleName.endsWith('device_identity')?{udid:'A1'.repeat(32)}:{status:'prepared',buildProfilePath:path.join(project,'build-profile.json5')}});
  const bundleName='com.hespercraft.generated.a'+appId.slice(4);
  assert.equal((await adapter({...input,bundleName})).status,'prepared');
  await assert.rejects(adapter({...input,bundleName:'com.hespercraft.generated.a'+'f'.repeat(16)}),{code:'E_SIGNING_PROJECT'});
  await assert.rejects(adapter({...input,bundleName,bundleType:'atomicService'}),{code:'E_SIGNING_PROJECT'});
});

test('external source is sent unchanged to preparation and recovery',async t=>{
  const f=fixture(t),calls=[];const adapter=createAgcSigningAdapter(f.config,{env:f.env,call:async(_python,moduleName,body)=>{calls.push(body);return body.op==='preflight'?{status:'configured'}:moduleName.endsWith('device_identity')?{udid:'A1'.repeat(32)}:body.op==='recover'?{status:'resumable'}:{status:'prepared',buildProfilePath:path.join(project,'build-profile.json5')};}});
  const source={kind:'external',repository:'https://example.com/a.git',commit:'a'.repeat(40),subPath:'app'};
  await adapter({...input,source});await adapter.recover({...input,source});
  assert.deepEqual(calls.filter(x=>['prepare','recover'].includes(x.op)).map(x=>x.source),[source,source]);
});

test('offline device is retryable before signing; uncertain creation never becomes retryable',async t=>{
  const f=fixture(t);let phase='device';
  const adapter=createAgcSigningAdapter(f.config,{env:f.env,call:async(_python,moduleName,body)=>{
    if(body.op==='preflight')return {status:'configured'};
    if(phase==='device')throw Object.assign(new Error('private device details'),{code:'E_DEVICE_OFFLINE'});
    if(moduleName.endsWith('device_identity'))return {udid:'AB'.repeat(32)};
    throw Object.assign(new Error('private cloud details'),{code:'E_AGC_UNCERTAIN',retryable:false});
  }});
  await assert.rejects(adapter(input),error=>error.code==='E_DEVICE_OFFLINE'&&error.retryable===true&&!error.message.includes('private'));
  phase='signing';
  await assert.rejects(adapter(input),{code:'E_AGC_UNCERTAIN',retryable:false});
});

test('atomic adapter carries source type and checks AGC-assigned package on prepare',async t=>{
  const f=fixture(t),assigned='com.atomicservice.1234567890123456789';let prepares=0;
  const adapter=createAgcSigningAdapter(f.config,{env:f.env,call:async(_python,module,body)=>{
    if(body.op==='preflight')return {status:'configured'};
    if(module.endsWith('device_identity'))return {udid:'AB'.repeat(32)};
    prepares++;assert.equal(body.bundleType,'atomicService');
    return {status:'prepared',buildProfilePath:path.join(project,'build-profile.json5'),bundleName:assigned,bundleType:'atomicService'};
  }});
  const result=await adapter({...input,bundleType:'atomicService'});assert.equal(result.bundleName,assigned);
  await adapter({...input,bundleType:'atomicService',bundleName:assigned});assert.equal(prepares,2);
  await assert.rejects(adapter({...input,bundleType:'app',bundleName:assigned}),{code:'E_SIGNING_PROJECT'});
});

test('structured child IPC preserves Unicode and only returns safe error codes',async()=>{
  function childResponse(response,code){return (_python,args,options)=>{
    assert.deepEqual(args,['-m','harmony_delivery.signing.agc_cli']);assert.equal(options.shell,false);
    const child=new EventEmitter();child.stdout=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};
    queueMicrotask(()=>{const bytes=Buffer.from(JSON.stringify(response));
      child.stdout.emit('data',bytes.subarray(0,15));child.stdout.emit('data',bytes.subarray(15));child.emit('close',code);});
    return child;
  };}
  const value=await privateJson('python-test','harmony_delivery.signing.agc_cli',{op:'test'},
    {spawnProcess:childResponse({ok:true,data:{status:'中文'}},0)});
  assert.equal(value.status,'中文');
  await assert.rejects(privateJson('python-test','harmony_delivery.signing.agc_cli',{},
    {spawnProcess:childResponse({ok:false,code:'raw secret value',canRetry:false},1)}),
    error=>error.code==='E_APP_SIGNING_UNCERTAIN'&&!error.message.includes('raw'));
});
