'use strict';
// Real TLS, persisted registry and task store; no physical device, AGC or AI calls.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),tls=require('node:tls');
const {once}=require('node:events'),{spawnSync}=require('node:child_process');
const {Registry}=require('../../relay/src/auth'),{createRelay}=require('../../relay/src/server');
const {TaskStore}=require('../../foreman/src/tasks'),{ForemanClient}=require('../../foreman/src/client');
const {createWorkspaceApi}=require('../../foreman/src/workspace-api');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<150;i++){const result=fn();if(result)return result;await delay(20);}throw Error('fixture response timeout');}
async function phone(port,trust,credential){
 const socket=tls.connect({host:'127.0.0.1',port,servername:trust.serverName,ca:trust.ca,rejectUnauthorized:true});
 const frames=[];let buffer='';socket.on('error',()=>{});socket.on('data',chunk=>{buffer+=chunk.toString();while(buffer.includes('\n')){const n=buffer.indexOf('\n'),line=buffer.slice(0,n);buffer=buffer.slice(n+1);if(line==='PING'){socket.write('PONG\n');continue;}const at=line.indexOf(' ');try{frames.push({type:line.slice(0,at),value:JSON.parse(line.slice(at+1))});}catch{frames.push({type:line});}}});
 await once(socket,'secureConnect');const send=(type,value)=>socket.write(type+' '+JSON.stringify(value)+'\n');
 send('AUTH',{version:2,credentialId:credential.credentialId,token:credential.token});await until(()=>frames.find(x=>x.type==='AUTH_OK'));
 return {socket,frames,send,wait:(type,requestId)=>until(()=>frames.find(x=>x.type===type&&(!requestId||x.value?.requestId===requestId)))};
}
test('two TLS clients share sessions and tasks, isolate replies and ACKs, and revoke one without disturbing the original',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'multi-device-integration-')),pair=path.join(root,'relay');let relay,client,store;const phones=[];
 t.after(()=>{for(const p of phones)p.socket.destroy();client?.stop();relay?.close();store?.close();assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('multi-device-integration-'));fs.rmSync(root,{recursive:true,force:true});});
 const init=spawnSync(process.env.PYTHON||(process.platform==='win32'?'py':'python3'),[path.resolve(__dirname,'../../relay/scripts/pairing.py'),'init','--directory',pair,'--host','127.0.0.1','--port','1'],{stdio:'ignore',timeout:30000});assert.equal(init.status,0,'requires Python cryptography');
 const read=name=>JSON.parse(fs.readFileSync(path.join(pair,name),'utf8')),stateFile=path.join(pair,'relay-state.json'),state=read('relay-state.json'),foreman=read('foreman-pairing.json'),trust=read('trust.json');
 const original={credentialId:'original-phone',token:crypto.randomBytes(32).toString('hex')};state.credentials.push({...state.proxy,credentialId:original.credentialId,role:'courier',tokenHash:hash(original.token),revoked:false});fs.writeFileSync(stateFile,JSON.stringify(state));
 const registry=new Registry(stateFile),second={credentialId:'second-phone',token:crypto.randomBytes(32).toString('hex')};registry.enrollDevice({...state.proxy,clientDeviceId:'second',credentialId:second.credentialId,hash:hash(second.token),label:'Second'});
 relay=createRelay({stateFile,certFile:path.join(pair,'server-cert.pem'),keyFile:path.join(pair,'server-key.pem')});relay.listen(0,0,'127.0.0.1');await Promise.all([once(relay.server,'listening'),once(relay.proxy,'listening')]);
 const port=relay.server.address().port,profile={...foreman,...trust,host:'127.0.0.1',port};
 store=new TaskStore(path.join(root,'tasks'));client=new ForemanClient({profile,store,provider:{name:'cli',call:(_text,done)=>done(null,'shared answer')},log:()=>{},onFatal:code=>{throw Error(code);}});
 client.workspaceApi=createWorkspaceApi({store,profile,sessionService:client.sessionService,env:{}});client.start();await until(()=>client.authenticated);
 const a=await phone(port,trust,original),b=await phone(port,trust,second);phones.push(a,b);assert.equal(a.socket.destroyed,false);
 const call=(p,id,op,args={})=>p.send('WORKSPACE',{version:1,requestId:id,op,args});
 call(a,'new-session','sessions.new',{});const created=(await a.wait('WORKSPACE_RESULT','new-session')).value;assert(created.ok,created.error?.code);const sessionId=created.data.session.sessionId;
 call(a,'same-rpc','sessions.list');call(b,'same-rpc','sessions.list');const ar=(await a.wait('WORKSPACE_RESULT','same-rpc')).value,br=(await b.wait('WORKSPACE_RESULT','same-rpc')).value;assert.deepEqual(ar.data,br.data);assert(br.data.items.some(x=>x.sessionId===sessionId));
 a.send('CHAT',{version:2,requestId:'same-chat',sessionId,text:'from A',kind:'chat'});await until(()=>store.list(profile.ownerId,profile.deviceId).some(x=>x.state==='succeeded'));
 b.send('CHAT',{version:2,requestId:'same-chat',sessionId,text:'from B',kind:'chat'});await until(()=>store.list(profile.ownerId,profile.deviceId).filter(x=>x.state==='succeeded').length===2);
 const tasks=store.list(profile.ownerId,profile.deviceId);assert.equal(tasks.length,2);assert.notEqual(tasks[0].requestId,tasks[1].requestId);
 await until(()=>a.frames.filter(x=>x.type==='TASK'&&x.value.state==='succeeded').length>=2&&b.frames.filter(x=>x.type==='TASK'&&x.value.state==='succeeded').length>=2);
 assert(a.frames.some(x=>x.type==='TASK'&&x.value.text==='from A'&&x.value.requestId==='same-chat'));assert(b.frames.some(x=>x.type==='TASK'&&x.value.text==='from A'&&x.value.requestId.startsWith('shared-')));
 a.send('SYNC',{version:1,afterSeq:0});b.send('SYNC',{version:1,afterSeq:0});await a.wait('SYNC_DONE');await b.wait('SYNC_DONE');
 call(b,'self','devices.remove',{deviceId:'second'});assert.equal((await b.wait('WORKSPACE_RESULT','self')).value.error.code,'E_DEVICE_SELF');
 const before=fs.readFileSync(store.filePath);call(a,'remove','devices.remove',{deviceId:'second'});assert((await a.wait('WORKSPACE_RESULT','remove')).value.ok);await until(()=>b.socket.destroyed);
 assert.equal(a.socket.destroyed,false);assert.deepEqual(fs.readFileSync(store.filePath),before);assert.deepEqual(registry.read().credentials[0],state.credentials[0]);
 call(a,'remaining','devices.list');const remaining=(await a.wait('WORKSPACE_RESULT','remaining')).value;assert.equal(remaining.data.devices.length,1);assert.equal(remaining.data.devices[0].current,true);
});
