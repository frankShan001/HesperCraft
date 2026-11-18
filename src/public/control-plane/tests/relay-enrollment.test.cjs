'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const helper=require('../scripts/node-helper.cjs');const {enroll}=require('../scripts/relay-enrollment.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-enroll-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:3072});
 const pem=publicKey.export({type:'spki',format:'pem'}),nodeId=crypto.randomUUID(),requestId=crypto.randomUUID();
 const fingerprint='SHA256:'+crypto.createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('base64url');
 const input={op:'relay.enroll',nodeId,requestId,publicKeyPem:pem,fingerprint};
 const c={relayEnrollment:{directory:'/opt/harmony-factory/relay/private',journalDir:dir,ownerId:'owner',deviceId:'device',nodeId}};
 const deps={securePath(){},mutate(){}};return {dir,input,c,deps,privateKey};
}
function decrypt(envelope,key){const aes=crypto.privateDecrypt({key,oaepHash:'sha256'},Buffer.from(envelope.keyCiphertext,'base64'));const dec=crypto.createDecipheriv('aes-256-gcm',aes,Buffer.from(envelope.iv,'base64'));dec.setAuthTag(Buffer.from(envelope.tag,'base64'));return JSON.parse(Buffer.concat([dec.update(Buffer.from(envelope.ciphertext,'base64')),dec.final()]));}
test('envelope is bound to scoped request and lost response retries same credential',t=>{
 const {dir,input,c,deps,privateKey}=fixture(t);let saved,attempts=0;
 deps.mutate=(_c,request)=>{attempts++;if(saved)assert.deepEqual(request,saved);else saved=request;if(attempts===1)throw Error('lost response');};
 assert.throws(()=>enroll(c,input,deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
 const out=enroll(c,input,deps),again=enroll(c,input,deps);assert.deepEqual(out,again);assert.equal(attempts,3);
 const payload=decrypt(out.envelope,privateKey);assert.equal(payload.nodeId,input.nodeId);assert.equal(payload.requestId,input.requestId);assert.equal(payload.fingerprint,input.fingerprint);
 assert.equal(saved.hash,crypto.createHash('sha256').update(payload.credential.token).digest('hex'));assert.equal(saved.credentialId,payload.credential.credentialId);
 assert.equal(payload.credential.role,'courier');assert.equal(payload.credential.version,2);
 const journal=fs.readFileSync(path.join(dir,input.requestId+'.json'),'utf8');assert(!journal.includes(payload.credential.token));
});
test('node helper accepts only the request-bound multi-device enrollment fields',async t=>{
 const {input,c,deps,privateKey}=fixture(t),spki=crypto.createPublicKey(input.publicKeyPem).export({type:'spki',format:'der'});
 const clientDeviceId='device-'+crypto.createHash('sha256').update(Buffer.concat([spki,Buffer.from('\0'+input.requestId)])).digest('hex').slice(0,32);
 const multi={...input,clientDeviceId,deviceLabel:'Second phone'};
 const value=await helper.runAction(multi,c,{relayEnrollment:deps});assert.equal(decrypt(value.envelope,privateKey).credential.clientDeviceId,clientDeviceId);
 await assert.rejects(helper.runAction({...multi,command:'no'},c,{relayEnrollment:deps}),{code:'E_HELPER_INPUT'});
});
test('bad scope, altered key or journal fails closed',t=>{
 const {dir,input,c,deps}=fixture(t);assert.throws(()=>enroll({},input,deps),{code:'E_NODE_PAIRING_UNAVAILABLE'});
 assert.throws(()=>enroll({...c,relayEnrollment:{...c.relayEnrollment,nodeId:crypto.randomUUID()}},input,deps),{code:'E_NODE_PAIRING_UNAVAILABLE'});
 assert.throws(()=>enroll(c,{...input,fingerprint:'SHA256:'+'a'.repeat(43)},deps),{code:'E_HELPER_INPUT'});
 assert.throws(()=>enroll(c,{...input,command:'test'},deps),{code:'E_HELPER_INPUT'});
 enroll(c,input,deps);const file=path.join(dir,input.requestId+'.json');const journal=JSON.parse(fs.readFileSync(file));journal.data.hash='b'.repeat(64);fs.writeFileSync(file,JSON.stringify(journal));
 assert.throws(()=>enroll(c,input,deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
});
test('only control may call enrollment and unknown active courier remains explicit',async t=>{
 const {input,c,deps}=fixture(t);deps.mutate=()=>{throw Object.assign(Error(),{code:'E_NODE_PAIRING_EXISTS'});};
 assert.equal(helper.authorizeCaller('relay.enroll',{controlUid:100,foremanUid:101},{SUDO_UID:'100'}),'control');
 assert.throws(()=>helper.authorizeCaller('relay.enroll',{controlUid:100,foremanUid:101},{SUDO_UID:'101'}),{code:'E_HELPER_CALLER'});
 await assert.rejects(helper.runAction(input,c,{relayEnrollment:deps}),{code:'E_NODE_PAIRING_EXISTS'});
});

test('a lost or expired claim cannot mint again under another request or missing journal',t=>{
 const {dir,input,c,deps}=fixture(t);let attempts=0;deps.mutate=()=>{attempts++;throw Error('lost');};
 assert.throws(()=>enroll(c,input,deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
 assert.throws(()=>enroll(c,{...input,requestId:crypto.randomUUID()},deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
 assert.equal(attempts,1);
 fs.unlinkSync(path.join(dir,input.requestId+'.json'));
 assert.throws(()=>enroll(c,input,deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
 assert.equal(attempts,1);
});
test('an unindexed or unknown journal prevents enrollment',t=>{
 const {dir,input,c,deps}=fixture(t);fs.writeFileSync(path.join(dir,crypto.randomUUID()+'.json'),'{}');
 assert.throws(()=>enroll(c,input,deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
});
test('concurrent requests for one actor cannot both mutate',async t=>{
 const {dir,input,c}=fixture(t);const child=require('node:child_process');
 const script=`const {enroll}=require(process.argv[1]); const {c,input,log}=JSON.parse(process.argv[2]);
 try{enroll(c,input,{securePath(){},mutate(_c,r){require('fs').appendFileSync(log,JSON.stringify(r)+'\\n')}});process.stdout.write('ok');}
 catch(e){process.stdout.write(e.code||'unknown');}`;
 const modulePath=path.resolve(__dirname,'../scripts/relay-enrollment.cjs'),log=path.join(dir,'calls');
 const launch=request=>new Promise((resolve,reject)=>{const p=child.spawn(process.execPath,['-e',script,modulePath,JSON.stringify({c,input:request,log})]);let out='';p.stdout.on('data',b=>out+=b);p.on('error',reject);p.on('close',()=>resolve(out));});
 const results=await Promise.all([launch(input),launch({...input,requestId:crypto.randomUUID()})]);
 assert.equal(results.filter(x=>x==='ok').length,1);assert.equal(results.filter(x=>x==='E_NODE_PAIRING_UNCERTAIN').length,1);
 assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,1);
});
