'use strict';
// The historical deviceId is the account workspace key. Physical clients are
// independently authenticated by Relay; never obtain their identity from args.
const {AsyncLocalStorage}=require('node:async_hooks');
const context=new AsyncLocalStorage();
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const fail=code=>Object.assign(Error(code),{code});
function run(clientDeviceId,action){if(clientDeviceId!==undefined&&!id(clientDeviceId))throw fail('E_AUTH_IDENTITY');return context.run({clientDeviceId},action);}
function current(){return context.getStore()?.clientDeviceId;}
function requestId(request){const device=current();return device?'device-'+require('node:crypto').createHash('sha256').update(device+'\0'+request).digest('hex'):request;}
let execute;
async function access(op,clientDeviceId,extra={}){
 if(!id(clientDeviceId))throw fail('E_AUTH_IDENTITY');
 if(!execute){const {readExecutorConfig,createExecutor}=require('../../control-plane/src/executor.cjs');execute=createExecutor(readExecutorConfig('/etc/harmony-node/control-executor.json'),{timeoutMs:20000});}
 return execute(op,{clientDeviceId,...extra});
}
async function resolve(config,legacyDeviceId){
 const clientDeviceId=current();if(!clientDeviceId)return config;
 const record=await access('devices.resolve',clientDeviceId);
 if(record.deviceId!==clientDeviceId)throw fail('E_DEVICE_IDENTITY');
 if(record.legacy)return {...config,clientDeviceId};
 if(!/^127\.0\.0\.1:12(?:0\d\d|1[01]\d|12[0-7])$/.test(record.target||''))throw fail('E_DEVICE_TARGET');
 return {...config,clientDeviceId,hdcTarget:record.target,deviceTarget:record.target};
}
function configFor(config){return context.getStore()?.config||config;}
function observeIdentity(value){if(context.getStore())context.getStore().identity=value;}
function assertCompatible(proof){
 if(!current())return;
 const device=context.getStore()?.identity,compat=proof.compatibility;
 if(!device||!compat||!Number.isSafeInteger(device.apiVersion)||!Number.isSafeInteger(compat.minApi)||!compat.deviceTypes?.length)throw fail('E_DEVICE_COMPATIBILITY_UNKNOWN');
 if(device.apiVersion<compat.minApi)throw fail('E_DEVICE_API_UNSUPPORTED');
 if(!compat.deviceTypes.includes(device.deviceType))throw fail('E_DEVICE_TYPE_UNSUPPORTED');
 if(compat.nativeAbis?.length&&!compat.nativeAbis.some(abi=>device.abis?.includes(abi)))throw fail('E_DEVICE_ABI_UNSUPPORTED');
}
async function prepare(config){const value=await resolve(config);if(context.getStore())context.getStore().config=value;return value;}
module.exports={run,current,requestId,access,resolve,prepare,configFor,observeIdentity,assertCompatible};
