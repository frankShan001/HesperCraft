'use strict';
// Fixed-path, bounded service IPC. Never return credentials or accept file paths.
const {Registry}=require('../src/auth');
let data='';process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{data+=chunk;if(Buffer.byteLength(data)>8192)process.exit(1);});
process.stdin.on('end',()=>{try{const value=JSON.parse(data),registry=new Registry('/opt/harmony-factory/relay/private/relay-state.json');
 const fields={signing:['op','ownerId','deviceId','clientDeviceId'],list:['op','ownerId','deviceId','clientDeviceId'],resolve:['op','ownerId','deviceId','clientDeviceId'],
  observe:['op','ownerId','deviceId','clientDeviceId','udid','type'],enroll:['op','ownerId','deviceId','clientDeviceId','credentialId','hash','label']};
 if(!fields[value.op]||Object.keys(value).some(k=>!fields[value.op].includes(k)))throw Error();
 if(value.op==='signing')registry.resolveDevice(value);
 const result=value.op==='signing'?{devices:registry.deviceRows(registry.read()).filter(d=>d.status==='active').map(d=>({deviceId:d.id,type:d.type,...(d.udid?{udid:d.udid}:{})}))}:value.op==='enroll'?registry.enrollDevice(value):value.op==='observe'?registry.observeDevice(value,value):
  value.op==='resolve'?registry.resolveDevice(value):{devices:registry.devices(value)};
 process.stdout.write(JSON.stringify(result));
}catch(error){process.stderr.write(/^E_[A-Z_]+$/.test(error.code||'')?error.code:'E_DEVICE_REGISTRY');process.exitCode=1;}});
