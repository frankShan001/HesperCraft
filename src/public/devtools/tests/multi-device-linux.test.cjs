'use strict';
// This suite intentionally uses production fixed paths, inside an empty container only.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),tls=require('node:tls'),net=require('node:net');
const {spawnSync,spawn}=require('node:child_process'),{once}=require('node:events');
const root=path.resolve(__dirname,'../../../..'),helper=path.join(root,'src/public/control-plane/scripts/node-helper.cjs'),hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let n=0;n<200;n++){const v=fn();if(v)return v;await sleep(20);}throw Error('E_FIXTURE_TIMEOUT');}
function call(user,input,forged=false){const args=['-u',user,'--',...(forged?['/usr/bin/env','SUDO_UID=0']:[]),'/usr/bin/sudo','-n',process.execPath,helper];
 const result=spawnSync('/usr/sbin/runuser',args,{input:JSON.stringify(input)+'\n',encoding:'utf8',timeout:20000,env:{...process.env,PATH:path.dirname(process.execPath)+':/usr/sbin:/usr/bin:/sbin:/bin'}});
 let value;try{value=JSON.parse(result.stdout);}catch{assert.fail('E_HELPER_TRANSPORT '+result.status+' '+String(result.stderr).slice(0,300));}return value;
}
async function connectPhone(trust,credential){
 const socket=tls.connect({host:'127.0.0.1',port:19100,ca:trust.ca,servername:trust.serverName,rejectUnauthorized:true});let buffer=Buffer.alloc(0),pending=null;const frames=[],payloads=[];
 socket.on('error',()=>{});socket.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);for(;;){if(pending){if(buffer.length<pending.bytes)return;payloads.push({sid:pending.sid,data:buffer.subarray(0,pending.bytes)});buffer=buffer.subarray(pending.bytes);pending=null;continue;}const at=buffer.indexOf(10);if(at<0)return;const line=buffer.subarray(0,at).toString();buffer=buffer.subarray(at+1);if(line==='PING'){socket.write('PONG\n');continue;}if(line.startsWith('DATA ')){const [,sid,size]=line.split(' ');pending={sid,bytes:Number(size)};continue;}frames.push(line);}});
 await once(socket,'secureConnect');socket.write('AUTH '+JSON.stringify({version:2,credentialId:credential.credentialId,token:credential.token})+'\n');await until(()=>frames.some(v=>v.startsWith('AUTH_OK ')));
 return {socket,frames,payloads};
}
test('Linux service identities enforce enrollment, private device access, routing and revocation',{
 skip:process.env.HARMONY_DEVICE_LINUX_TEST!=='1'?'explicit empty-container validation only':false,timeout:60000
},async t=>{
 assert.equal(process.platform,'linux');assert.equal(process.getuid(),0);assert(fs.existsSync('/run/.containerenv'));assert(fs.existsSync('/run/harmony-device-validation'));assert(!fs.existsSync('/etc/harmony-node/executor.json'));
 const privateDir='/opt/harmony-factory/relay/private';assert(!fs.existsSync(privateDir));
 const init=spawnSync('/usr/bin/python3',[path.join(root,'src/public/relay/scripts/pairing.py'),'init','--directory',privateDir,'--host','127.0.0.1','--port','19100'],{encoding:'utf8',timeout:20000});assert.equal(init.status,0,init.stderr);
 const stateFile=path.join(privateDir,'relay-state.json'),state=JSON.parse(fs.readFileSync(stateFile)),original={credentialId:'original-phone',token:crypto.randomBytes(32).toString('hex')};
 state.credentials.push({...state.proxy,role:'courier',credentialId:original.credentialId,tokenHash:hash(original.token),revoked:false});fs.writeFileSync(stateFile,JSON.stringify(state));
 const originalRow=structuredClone(state.credentials.at(-1));for(const file of fs.readdirSync(privateDir)){fs.chownSync(path.join(privateDir,file),1103,1103);fs.chmodSync(path.join(privateDir,file),0o600);}fs.chownSync(privateDir,1103,1103);
 for(const dir of ['/etc/harmony-node','/var/lib/harmony-node/enrollment','/var/lib/harmony-node/tools','/var/lib/harmony-node/ai'])fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const nodeId=crypto.randomUUID(),config={repoRoot:root,installRoot:'/var/lib/harmony-node/tools',trustedNodeBin:path.dirname(process.execPath),aiHome:'/var/lib/harmony-node/ai',activeProfileFile:'/etc/harmony-node/active-profile.json',installerUid:1104,installerGid:1104,aiUid:1105,aiGid:1105,controlUid:1101,foremanUid:1102,relayEnrollment:{directory:privateDir,journalDir:'/var/lib/harmony-node/enrollment',nodeId,...state.proxy}};
 fs.writeFileSync('/etc/harmony-node/executor.json',JSON.stringify(config),{mode:0o600});
 const keys=crypto.generateKeyPairSync('rsa',{modulusLength:3072}),spki=keys.publicKey.export({type:'spki',format:'der'}),requestId=crypto.randomUUID(),clientDeviceId='device-'+hash(Buffer.concat([spki,Buffer.from('\0'+requestId)])).slice(0,32);
 const input={op:'relay.enroll',nodeId,requestId,publicKeyPem:keys.publicKey.export({type:'spki',format:'pem'}),fingerprint:'SHA256:'+crypto.createHash('sha256').update(spki).digest('base64url'),clientDeviceId,deviceLabel:'Linux isolated B'};
 assert.equal(call('harmony-foreman',input).error.code,'E_HELPER_CALLER');assert.equal(call('harmony-foreman',input,true).error.code,'E_HELPER_CALLER');
 const first=call('harmony-control',input);assert.equal(first.ok,true,first.error?.code);assert.deepEqual(call('harmony-control',input),first);
 const env=first.data.envelope,aes=crypto.privateDecrypt({key:keys.privateKey,oaepHash:'sha256'},Buffer.from(env.keyCiphertext,'base64')),dec=crypto.createDecipheriv('aes-256-gcm',aes,Buffer.from(env.iv,'base64'));dec.setAuthTag(Buffer.from(env.tag,'base64'));
 const payload=JSON.parse(Buffer.concat([dec.update(Buffer.from(env.ciphertext,'base64')),dec.final()]));assert.equal(payload.credential.clientDeviceId,clientDeviceId);
 const resolve=call('harmony-foreman',{op:'devices.resolve',clientDeviceId});assert.equal(resolve.ok,true);assert.equal(resolve.data.target,'127.0.0.1:12000');
 assert.equal(call('harmony-control',{op:'devices.signing',clientDeviceId}).error.code,'E_HELPER_CALLER');
 assert.equal(call('harmony-control',{op:'devices.observe',clientDeviceId,udid:'A'.repeat(64),type:'phone'}).error.code,'E_HELPER_CALLER');
 assert.equal(call('harmony-foreman',{op:'devices.observe',clientDeviceId,udid:'B'.repeat(64),type:'emulator'}).ok,true);
 const signing=call('harmony-foreman',{op:'devices.signing',clientDeviceId});assert.equal(signing.ok,true);assert(signing.data.devices.some(d=>d.deviceId===clientDeviceId&&d.udid==='B'.repeat(64)));
 const direct=spawnSync('/usr/sbin/runuser',['-u','harmony-foreman','--','/usr/bin/cat',stateFile],{encoding:'utf8'});assert.notEqual(direct.status,0);assert(!direct.stdout);
 const malformed=call('harmony-control',{op:'devices.resolve',clientDeviceId,command:'ignored'});assert.equal(malformed.error.code,'E_HELPER_INPUT');
 const server=spawn('/usr/sbin/runuser',['-u','harmony-relay','--',process.execPath,path.join(root,'src/public/relay/src/server.js')],{env:{...process.env,TLS_CERT_FILE:path.join(privateDir,'server-cert.pem'),TLS_KEY_FILE:path.join(privateDir,'server-key.pem'),RELAY_STATE_FILE:stateFile,REG_PORT:'19100',PROXY_PORT:'17101',REG_HOST:'127.0.0.1'},stdio:['ignore','pipe','pipe']});let ready=false;server.stdout.on('data',b=>{if(b.toString().includes('RELAY_READY'))ready=true;});server.stderr.on('data',()=>{});
 const sockets=[];t.after(()=>{for(const s of sockets)s.destroy();server.kill('SIGTERM');});await until(()=>ready);await sleep(100);
 const trust=JSON.parse(fs.readFileSync(path.join(privateDir,'trust.json'))),a=await connectPhone(trust,original),b=await connectPhone(trust,payload.credential);sockets.push(a.socket,b.socket);
 const proxy=net.connect(12000,'127.0.0.1');sockets.push(proxy);await once(proxy,'connect');const opened=await until(()=>b.frames.find(v=>v.startsWith('OPEN '))),sid=opened.split(' ')[1];assert(!a.frames.some(v=>v.startsWith('OPEN ')));b.socket.write('READY '+sid+'\n');proxy.write('device-B-only');await until(()=>b.payloads.some(v=>v.data.toString()==='device-B-only'));
 const received=[];proxy.on('data',data=>received.push(data));b.socket.write(Buffer.concat([Buffer.from('DATA '+sid+' 7\n'),Buffer.from('reply-B')]));await until(()=>Buffer.concat(received).toString()==='reply-B');
 a.socket.write('WORKSPACE '+JSON.stringify({version:1,op:'devices.remove',requestId:'remove-B',args:{deviceId:clientDeviceId}})+'\n');const removed=await until(()=>a.frames.find(v=>v.startsWith('WORKSPACE_RESULT ')&&JSON.parse(v.slice(17)).requestId==='remove-B'));assert.equal(JSON.parse(removed.slice(17)).ok,true);await until(()=>b.socket.destroyed&&proxy.destroyed);
 assert.equal(a.socket.destroyed,false);assert.equal(call('harmony-control',{op:'devices.resolve',clientDeviceId}).error.code,'E_AUTH_REVOKED');assert.equal(call('harmony-foreman',{op:'devices.signing',clientDeviceId}).error.code,'E_AUTH_REVOKED');
 const after=JSON.parse(fs.readFileSync(stateFile));assert.deepEqual(after.credentials.find(c=>c.credentialId===original.credentialId),originalRow);assert.equal(after.version,3);
 assert.equal(fs.statSync(stateFile).uid,1103);assert.equal(fs.statSync(stateFile).mode&0o777,0o600);
});
