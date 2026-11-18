'use strict';
// Isolated simulated phones with real registry disk I/O, envelope crypto and loopback TLS.
// The privileged runuser boundary, AI, signing, HDC and physical devices are not exercised.
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');
const path=require('node:path');const os=require('node:os');const crypto=require('node:crypto');const tls=require('node:tls');
const {spawnSync}=require('node:child_process');const {once}=require('node:events');
const {Store}=require('../../control-plane/src/store.cjs');const {DeviceRequests}=require('../../control-plane/src/device-requests.cjs');
const {enroll}=require('../../control-plane/scripts/relay-enrollment.cjs');const {createRelay}=require('../../relay/src/server');
const python=process.env.PYTHON||(process.platform==='win32'?'py':'python3');
const pairing=path.resolve(__dirname,'../../relay/scripts/pairing.py');const mutator=path.resolve(__dirname,'../../relay/scripts/registry_mutate.py');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const pythonCode="import importlib.util,json,sys;from pathlib import Path;s=importlib.util.spec_from_file_location('m',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.mutate(Path(sys.argv[2]),json.load(sys.stdin))";
function mutate(dir,request){if(request.op==='enroll_device')return new (require('../../relay/src/auth').Registry)(path.join(dir,'relay-state.json')).enrollDevice(request);const result=spawnSync(python,['-c',pythonCode,mutator,dir],{input:JSON.stringify(request),encoding:'utf8',timeout:30000});
 if(result.status!==0){if(result.stderr?.includes('E_REGISTRY_COURIER_EXISTS'))throw Object.assign(Error(),{code:'E_NODE_PAIRING_EXISTS'});throw Error('isolated registry mutation failed');}}
function openEnvelope(e,key){const aes=crypto.privateDecrypt({key,oaepHash:'sha256'},Buffer.from(e.keyCiphertext,'base64'));const dec=crypto.createDecipheriv('aes-256-gcm',aes,Buffer.from(e.iv,'base64'));dec.setAuthTag(Buffer.from(e.tag,'base64'));return JSON.parse(Buffer.concat([dec.update(Buffer.from(e.ciphertext,'base64')),dec.final()]));}
async function authenticate(port,trust,credential,sockets){
 const sock=tls.connect({host:'127.0.0.1',port,servername:trust.serverName,ca:trust.ca,rejectUnauthorized:true});sockets.push(sock);
 const timeout=setTimeout(()=>sock.destroy(Error('TLS authentication timeout')),5000);
 try{await once(sock,'secureConnect');assert.equal(crypto.createHash('sha256').update(sock.getPeerCertificate(true).raw).digest('hex'),trust.serverCertSha256);
 const response=new Promise((resolve,reject)=>{let buf='';sock.on('data',chunk=>{buf+=chunk.toString('utf8');while(buf.includes('\n')){const i=buf.indexOf('\n'),line=buf.slice(0,i);buf=buf.slice(i+1);if(line==='PING'){sock.write('PONG\n');continue;}if(line.startsWith('AUTH_OK '))return resolve(JSON.parse(line.slice(8)));if(line.startsWith('ERROR '))return reject(Error('relay rejected auth'));}});sock.once('error',reject);sock.once('close',()=>reject(Error('relay closed before authentication')));});
 sock.write('AUTH '+JSON.stringify({version:2,credentialId:credential.credentialId,token:credential.token})+'\n');return await response;
 }finally{clearTimeout(timeout);}
}
test('owner-approved enrollment signs in simulated phone and retains Foreman over real TLS', {skip:process.platform!=='win32'&&process.geteuid?.()!==0?'helper journal requires root-owned files on Linux':false},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'node-onboarding-integration-'));let relay;const sockets=[];
 t.after(()=>{for(const sock of sockets)sock.destroy();if(relay)relay.close();const parent=path.resolve(os.tmpdir());assert.equal(path.dirname(path.resolve(root)),parent);assert(path.basename(root).startsWith('node-onboarding-integration-'));fs.rmSync(root,{recursive:true,force:true});});
 const pair=path.join(root,'pair'),out=spawnSync(python,[pairing,'init','--directory',pair,'--host','127.0.0.1','--port','1'],{stdio:'ignore',timeout:30000});assert.equal(out.status,0,'isolated pairing requires Python cryptography');
 const stateFile=path.join(pair,'relay-state.json'),before=read(stateFile),foreman=read(path.join(pair,'foreman-pairing.json')),trust=read(path.join(pair,'trust.json'));
 const store=new Store(path.join(root,'control')),journal=path.join(root,'journal');fs.mkdirSync(journal,{mode:0o700});
 const config={relayEnrollment:{directory:'/opt/harmony-factory/relay/private',journalDir:journal,nodeId:store.data.nodeId,ownerId:before.proxy.ownerId,deviceId:before.proxy.deviceId}};
 let count=0;const deps={securePath(){},mutate(_c,request){count++;mutate(pair,request);}};
 const devices=new DeviceRequests(store,'https://example.test',payload=>enroll(config,{op:'relay.enroll',...payload},deps));
 const keys=crypto.generateKeyPairSync('rsa',{modulusLength:3072});const request=devices.create({publicKeyPem:keys.publicKey.export({type:'spki',format:'pem'}),deviceLabel:'Phone',clientNonce:crypto.randomBytes(32).toString('hex'),relayPairing:true},'test');
 devices.approve(request.requestId);const claim={requestId:request.requestId,claimToken:request.claimToken};const first=await devices.relayClaim(claim,'test'),again=await devices.relayClaim(claim,'test');assert.deepEqual(first,again);assert.equal(count,1);
 const payload=openEnvelope(first.envelope,keys.privateKey);assert.equal(payload.nodeId,store.data.nodeId);assert.equal(payload.requestId,request.requestId);assert.equal(payload.fingerprint,request.fingerprint);
 const after=read(stateFile);assert.equal(after.credentials.filter(c=>c.role==='courier'&&c.revoked===false).length,1);assert.deepEqual(after.credentials.find(c=>c.role==='foreman'),before.credentials.find(c=>c.role==='foreman'));
 const otherJournal=path.join(root,'other-journal');fs.mkdirSync(otherJournal,{mode:0o700});const other=crypto.generateKeyPairSync('rsa',{modulusLength:3072});const pem=other.publicKey.export({type:'spki',format:'pem'}),fp='SHA256:'+crypto.createHash('sha256').update(other.publicKey.export({type:'spki',format:'der'})).digest('base64url');
 // Once multi-device state is written, a legacy single-device initializer is fenced out.
 assert.throws(()=>enroll({relayEnrollment:{...config.relayEnrollment,journalDir:otherJournal}},{op:'relay.enroll',requestId:crypto.randomUUID(),nodeId:store.data.nodeId,publicKeyPem:pem,fingerprint:fp},deps),{code:'E_NODE_PAIRING_UNCERTAIN'});
 assert.deepEqual(read(stateFile),after);
 const secondRequest=devices.create({publicKeyPem:pem,deviceLabel:'Second phone',clientNonce:crypto.randomBytes(32).toString('hex'),relayPairing:true},'second');devices.approve(secondRequest.requestId);
 const secondClaim=await devices.relayClaim({requestId:secondRequest.requestId,claimToken:secondRequest.claimToken},'second'),secondPayload=openEnvelope(secondClaim.envelope,other.privateKey);
 const multiple=read(stateFile);assert.equal(multiple.credentials.filter(c=>c.role==='courier'&&c.revoked===false).length,2);assert.deepEqual(multiple.credentials.find(c=>c.credentialId===payload.credential.credentialId),after.credentials.find(c=>c.credentialId===payload.credential.credentialId));
 relay=createRelay({stateFile,certFile:path.join(pair,'server-cert.pem'),keyFile:path.join(pair,'server-key.pem')});relay.listen(0,0,'127.0.0.1');await Promise.all([once(relay.server,'listening'),once(relay.proxy,'listening')]);
 const port=relay.server.address().port,foremanAuth=await authenticate(port,trust,foreman,sockets),phoneAuth=await authenticate(port,trust,payload.credential,sockets);
 assert.equal(foremanAuth.role,'foreman');assert.equal(phoneAuth.role,'courier');assert.equal(phoneAuth.foremanReady,true);
 const secondAuth=await authenticate(port,trust,secondPayload.credential,sockets);assert.notEqual(secondAuth.clientDeviceId,phoneAuth.clientDeviceId);assert.equal(sockets[1].destroyed,false);
 const registry=new (require('../../relay/src/auth').Registry)(stateFile);registry.removeDevice(secondAuth,phoneAuth.clientDeviceId);
 const renewed=devices.create({publicKeyPem:keys.publicKey.export({type:'spki',format:'pem'}),deviceLabel:'Phone again',clientNonce:crypto.randomBytes(32).toString('hex'),relayPairing:true},'renewed');devices.approve(renewed.requestId);
 const renewedEnvelope=await devices.relayClaim({requestId:renewed.requestId,claimToken:renewed.claimToken},'renewed'),renewedPayload=openEnvelope(renewedEnvelope.envelope,keys.privateKey);
 assert.notEqual(renewedPayload.credential.clientDeviceId,phoneAuth.clientDeviceId);assert.throws(()=>registry.authenticate({version:2,credentialId:payload.credential.credentialId,token:payload.credential.token}),{code:'E_AUTH_INVALID'});
 assert.throws(()=>registry.resolveDevice(phoneAuth),{code:'E_AUTH_REVOKED'});assert.equal((await authenticate(port,trust,renewedPayload.credential,sockets)).role,'courier');
});
