'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {Registry}=require('../src/auth');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devices-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'state.json');
 const original={version:2,proxy:{ownerId:'owner',deviceId:'workspace'},credentials:[{credentialId:'original',ownerId:'owner',deviceId:'workspace',role:'courier',tokenHash:hash('a'.repeat(40)),revoked:false}],invitations:[]};
 fs.writeFileSync(file,JSON.stringify(original));return {registry:new Registry(file),original,file};}
const actor={ownerId:'owner',deviceId:'workspace'};
test('a fresh factory does not create a phantom original phone',t=>{const {registry,file}=fixture(t),state=registry.read();state.credentials=[];fs.writeFileSync(file,JSON.stringify(state));add(registry);const second={...actor,clientDeviceId:'second'};assert.equal(registry.devices(second).length,1);assert.throws(()=>registry.removeDevice(second,'second'),{code:'E_DEVICE_SELF'});});
function add(registry,id='second'){registry.enrollDevice({...actor,clientDeviceId:id,credentialId:id,hash:hash('b'.repeat(40)),label:'第二台设备'});}
test('adding a device preserves original credentials and idempotently adds one isolated identity',t=>{
 const {registry,original}=fixture(t);add(registry);add(registry);
 assert.deepEqual(registry.read().credentials[0],original.credentials[0]);assert.equal(registry.read().credentials.length,2);
 const old=registry.authenticate({version:2,credentialId:'original',token:'a'.repeat(40)}),second=registry.authenticate({version:2,credentialId:'second',token:'b'.repeat(40)});
 assert.equal(old.clientDeviceId,'workspace');assert.equal(second.clientDeviceId,'second');assert.equal(second.deviceId,old.deviceId);
 assert.equal(registry.devices(actor).length,2);assert.equal(registry.devices(second).find(d=>d.current).deviceId,'second');
 assert.equal(registry.resolveDevice(second).target,'127.0.0.1:12000');
});
test('self removal and forged owner fail, removing another device revokes its live credential only',t=>{
 const {registry}=fixture(t);add(registry);const second=registry.authenticate({version:2,credentialId:'second',token:'b'.repeat(40)});
 assert.throws(()=>registry.removeDevice(second,'second'),{code:'E_DEVICE_SELF'});assert.throws(()=>registry.removeDevice({...second,ownerId:'other'},'workspace'),{code:'E_AUTH_ROLE'});
 registry.removeDevice(actor,'second');assert.equal(registry.active(second),false);assert.equal(registry.devices(actor).length,1);
 assert.throws(()=>registry.authenticate({version:2,credentialId:'second',token:'b'.repeat(40)}),{code:'E_AUTH_INVALID'});
 assert.deepEqual(registry.removeDevice(actor,'second'),{deviceId:'second',removed:true});assert.throws(()=>registry.removeDevice(second,'workspace'),{code:'E_AUTH_REVOKED'});
 assert.equal(registry.authenticate({version:2,credentialId:'original',token:'a'.repeat(40)}).credentialId,'original');
});
test('revoked devices and unknown registry rows cannot re-enroll using an old intent',t=>{
 const {registry,file}=fixture(t);add(registry);registry.removeDevice(actor,'second');assert.throws(()=>add(registry),{code:'E_AUTH_REVOKED'});
 const state=registry.read();state.devices=state.devices.filter(d=>d.id!=='second');state.credentials[1].revoked=false;fs.writeFileSync(file,JSON.stringify(state));
 assert.throws(()=>registry.authenticate({version:2,credentialId:'second',token:'b'.repeat(40)}),{code:'E_AUTH_INVALID'});
});

test('authenticated descriptions replace placeholder names while preserving custom labels and signing identities',t=>{
 const {registry,original}=fixture(t);add(registry);
 const self={...actor,role:'courier'};
 assert.equal(registry.devices(self).find(d=>d.current).name,'原有设备'); // Older clients retain their existing fallback.
 registry.observeDevice(self,{udid:'a'.repeat(32),type:'phone'});
 registry.describeDevice(self,{name:'HUAWEI Mate',model:'ABC-AL00'});
 const row=registry.devices(self).find(d=>d.current);
 assert.equal(row.name,'HUAWEI Mate');assert.equal(row.model,'ABC-AL00');
 registry.describeDevice({...self,clientDeviceId:'second'},{name:'SDK Emulator',model:'emulator'});
 assert.equal(registry.devices(self).find(d=>!d.current).name,'第二台设备');
 assert.equal(registry.resolveDevice(self).udid,'a'.repeat(32));
 assert.deepEqual(registry.read().credentials[0],original.credentials[0]);
});

test('invalid metadata, forged owners, revoked clients and executor roles cannot update device descriptions',t=>{
 const {registry,file}=fixture(t);add(registry);const self={...actor,role:'courier'},before=fs.readFileSync(file,'utf8');
 for(const info of [null,[],{name:'x',model:'y',deviceId:'second'},{name:'x\n',model:'y'},{name:'x\u202e',model:'y'},{name:'x'.repeat(81),model:''},{name:' ',model:''}])
   assert.throws(()=>registry.describeDevice(self,info),{code:'E_DEVICE_INPUT'});
 for(const who of [{...self,ownerId:'other'},{...self,role:'foreman'}])assert.throws(()=>registry.describeDevice(who,{name:'x',model:'y'}),{code:'E_AUTH_ROLE'});
 assert.equal(fs.readFileSync(file,'utf8'),before);
 registry.removeDevice(self,'second');
 assert.throws(()=>registry.describeDevice({...self,clientDeviceId:'second'},{name:'x',model:'y'}),{code:'E_AUTH_REVOKED'});
});
