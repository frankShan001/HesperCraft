'use strict';
const path=require('node:path');const {spawnSync}=require('node:child_process');
const {securePath}=require('./relay-enrollment.cjs');
const fail=code=>Object.assign(Error(code),{code});
function access(c,input){
 if(!['devices.resolve','devices.observe','devices.list','devices.signing'].includes(input?.op)||Object.keys(input).some(k=>!['op','clientDeviceId','udid','type'].includes(k))||
  typeof input.clientDeviceId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(input.clientDeviceId))throw fail('E_HELPER_INPUT');
 const r=c.relayEnrollment;if(!r||typeof c.repoRoot!=='string')throw fail('E_DEVICE_REGISTRY');
 const script=path.join(c.repoRoot,'src/public/relay/scripts/device-registry.cjs');securePath(script);
 const request={...input,op:input.op.slice('devices.'.length),ownerId:r.ownerId,deviceId:r.deviceId,clientDeviceId:input.clientDeviceId==='legacy'?r.deviceId:input.clientDeviceId};
 const result=spawnSync('/usr/sbin/runuser',['-u','harmony-relay','--',process.execPath,script],{input:JSON.stringify(request),encoding:'utf8',timeout:15000,maxBuffer:65536,shell:false,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
 if(result.status!==0)throw fail(/^E_[A-Z_]+$/.test(result.stderr?.trim()||'')?result.stderr.trim():'E_DEVICE_REGISTRY');
 try{return JSON.parse(result.stdout);}catch{throw fail('E_DEVICE_REGISTRY');}
}
module.exports={access};
