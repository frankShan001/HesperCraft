const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createServer}=require('../src/server.cjs');
const agc=require('../scripts/agc-signing.cjs');
const {runAction,authorizeCaller}=require('../scripts/node-helper.cjs');

const origin='http://127.0.0.1:8765',token='a'.repeat(43);
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agc-control-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function mobileCall(url,{method='GET',headers={},body}={}){return new Promise((resolve,reject)=>{const req=http.request(url,{method,headers},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode,text}));});req.on('error',reject);req.end(body);});}
async function fixture(t,executor){
  const dir=temp(t),app=createServer({stateDir:dir,token,origin},{agcExecutor:executor});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  await new Promise(resolve=>app.mobileServer.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await Promise.all([new Promise(resolve=>app.server.close(resolve)),new Promise(resolve=>app.mobileServer.close(resolve))]);});
  const base=`http://127.0.0.1:${app.server.address().port}/console/api/v1`;
  const mobile=`http://127.0.0.1:${app.mobileServer.address().port}/console/api/v1`;
  const call=(route,options={})=>fetch(base+route,options);
  const login=await call('/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token})});
  const {csrf,sessionToken}=await login.json();
  return {app,dir,call,mobile,headers:{origin,'x-node-session':sessionToken,'x-csrf-token':csrf,'content-type':'application/json'}};
}

test('AGC helper stores credentials privately, supports project selection, and never returns them',async t=>{
  const dir=temp(t),file=path.join(dir,'agc-signing.json'),c={foremanUid:802,foremanGid:802};
  const opts={agc:{file,deviceFingerprint:async()=> 'a'.repeat(64),runCheck:async(_c,config)=>({status:config.projectId?'ready':'selection_required',projects:[{projectId:'project-1',name:'Example'}]})}};
  const privateValue='fixture-secret-never-echo';
  const saved=await runAction({op:'agc.save',config:{version:1,clientId:'fixture-id',clientSecret:privateValue,projectId:''}},c,opts);
  assert.equal(saved.configured,true);
  assert.ok(!JSON.stringify(saved).includes(privateValue));
  assert.deepEqual(await runAction({op:'agc.status'},c,opts),{configured:true,state:'configured_unchecked',projectSelected:false,allowDeviceRegistration:false});
  await runAction({op:'agc.save',config:{allowDeviceRegistration:true}},c,opts);
  assert.equal((await runAction({op:'agc.status'},c,opts)).allowDeviceRegistration,true);
  const first=await runAction({op:'agc.check'},c,opts);assert.equal(first.status,'selection_required');
  assert.equal((await runAction({op:'agc.status'},c,opts)).state,'selection_required');
  await runAction({op:'agc.save',config:{projectId:'project-1'}},c,opts);
  assert.equal((await runAction({op:'agc.status'},c,opts)).allowDeviceRegistration,false);
  await runAction({op:'agc.save',config:{allowDeviceRegistration:true}},c,opts);
  assert.equal((await runAction({op:'agc.status'},c,opts)).allowDeviceRegistration,true);
  assert.equal((await runAction({op:'agc.status'},c,opts)).state,'configured_unchecked');
  const selected=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(selected.clientSecret,privateValue);assert.equal(selected.projectId,'project-1');
  assert.equal((await runAction({op:'agc.check'},c,opts)).status,'ready');
  assert.equal((await runAction({op:'agc.status'},c,opts)).state,'ready');
  assert.ok(!JSON.stringify(await runAction({op:'agc.status'},c,opts)).includes(privateValue));
  assert.ok(!JSON.stringify(await runAction({op:'agc.status'},c,opts)).includes('a'.repeat(64)));
  assert.ok(!JSON.stringify(first).includes(privateValue));
  if(process.platform==='linux'){const stat=fs.statSync(file);assert.equal(stat.mode&0o777,0o600);assert.equal(stat.uid,c.foremanUid);}
});

test('a failed check revokes persisted ready state without exposing credentials',async t=>{
  const dir=temp(t),file=path.join(dir,'agc-signing.json'),c={foremanUid:process.getuid?.()??802,foremanGid:process.getgid?.()??802};
  await runAction({op:'agc.save',config:{version:1,clientId:'id',clientSecret:'private',projectId:'project-1'}},c,{agc:{file}});
  await runAction({op:'agc.check'},c,{agc:{file,runCheck:async()=>({status:'ready',projects:[]})}});
  assert.equal((await runAction({op:'agc.status'},c,{agc:{file}})).state,'ready');
  await assert.rejects(runAction({op:'agc.check'},c,{agc:{file,runCheck:async()=>{throw Object.assign(Error('raw secret'),{code:'E_AGC_AUTH'});}}}),{code:'E_AGC_AUTH'});
  const status=await runAction({op:'agc.status'},c,{agc:{file}});
  assert.equal(status.state,'check_failed');assert.equal(status.code,'E_AGC_AUTH');assert.ok(!JSON.stringify(status).includes('private'));
});

test('AGC helper rejects unsafe files and unwanted input fields',async t=>{
  const dir=temp(t),file=path.join(dir,'agc-signing.json'),c={foremanUid:802,foremanGid:802};
  assert.throws(()=>agc.validate({version:1,clientId:'id',clientSecret:'secret\n',projectId:''}),{code:'E_AGC_CONFIG'});
  await assert.rejects(runAction({op:'agc.save',config:{version:1,clientId:'id',clientSecret:'secret',projectId:''},path:'outside'},c,{agc:{file}}),{code:'E_HELPER_INPUT'});
  await assert.rejects(runAction({op:'agc.check',config:{}},c,{agc:{file}}),{code:'E_HELPER_INPUT'});
  fs.writeFileSync(file,'{}',{mode:0o600});const extra=path.join(dir,'extra');fs.linkSync(file,extra);
  assert.throws(()=>agc.status(c,{file}),{code:'E_AGC_FILE'});
});

test('device consent requires a live trusted identity and cannot be supplied by the browser',async t=>{
  const dir=temp(t),file=path.join(dir,'agc.json'),c={foremanUid:802,foremanGid:802},opts={agc:{file}};
  await runAction({op:'agc.save',config:{version:1,clientId:'id',clientSecret:'private',projectId:'p'}},c,opts);
  await assert.rejects(runAction({op:'agc.save',config:{allowDeviceRegistration:true}},c,{agc:{file,deviceFingerprint:async()=>{throw Object.assign(Error(),{code:'E_DEVICE_OFFLINE'});}}}),{code:'E_DEVICE_OFFLINE'});
  assert.equal((await runAction({op:'agc.status'},c,opts)).allowDeviceRegistration,false);
  await assert.rejects(runAction({op:'agc.save',config:{version:1,clientId:'id',clientSecret:'private',projectId:'p',allowDeviceRegistration:true,allowedDeviceSha256:'a'.repeat(64)}},c,opts),{code:'E_AGC_CONFIG'});
});

test('AGC operations are control-only; Web owner CSRF is required; phone receives redacted status',async t=>{
  const c={controlUid:801,foremanUid:802};
  for(const op of ['agc.save','agc.check','agc.status']){
    assert.equal(authorizeCaller(op,c,{SUDO_UID:'801'}),'control');
    assert.throws(()=>authorizeCaller(op,c,{SUDO_UID:'802'}),{code:'E_HELPER_CALLER'});
  }
  const secret='fixture-secret-never-echo',calls=[];
  const f=await fixture(t,async(op,payload)=>{
    calls.push(op);if(op==='status')return {configured:true,projectSelected:false,clientSecret:secret};
    if(op==='save'){assert.ok(payload.config.clientSecret===secret||payload.config.projectId==='project-1');return {configured:true,projectSelected:payload.config.projectId==='project-1',clientSecret:secret};}
    return {status:'selection_required',projects:[{projectId:'project-1',name:'Example'}],clientSecret:secret};
  });
  const data={version:1,clientId:'fixture',clientSecret:secret,projectId:''};
  const noCsrf=await f.call('/signing/agc',{method:'PUT',headers:{...f.headers,'x-csrf-token':'wrong'},body:JSON.stringify(data)});assert.equal(noCsrf.status,401);
  const wrongOrigin=await f.call('/signing/agc',{method:'PUT',headers:{...f.headers,origin:'http://evil.example'},body:JSON.stringify(data)});assert.equal(wrongOrigin.status,403);
  const saved=await f.call('/signing/agc',{method:'PUT',headers:f.headers,body:JSON.stringify(data)});assert.equal(saved.status,200);assert.ok(!(await saved.text()).includes(secret));
  const selected=await f.call('/signing/agc',{method:'PUT',headers:f.headers,body:JSON.stringify({projectId:'project-1'})});assert.equal(selected.status,200);assert.ok(!(await selected.text()).includes(secret));
  const checked=await f.call('/signing/agc/check',{method:'POST',headers:f.headers,body:'{}'});assert.equal(checked.status,200);assert.ok(!(await checked.text()).includes(secret));
  const {grant}=await (await f.call('/grants',{method:'POST',headers:f.headers,body:JSON.stringify({scopes:['read','manage'],minutes:1})})).json();
  const phoneHeaders={host:'127.0.0.1:8765',authorization:'Bearer '+grant.token,'content-type':'application/json'};
  const phoneStatus=await mobileCall(f.mobile+'/signing/agc',{headers:phoneHeaders});assert.equal(phoneStatus.status,200,phoneStatus.text);
  const status=JSON.parse(phoneStatus.text);assert.deepEqual(Object.keys(status).sort(),['configured','projectSelected','state','webUrl']);
  assert.ok(!JSON.stringify(status).includes(secret));
  const phoneSave=await mobileCall(f.mobile+'/signing/agc',{method:'PUT',headers:phoneHeaders,body:JSON.stringify(data)});assert.equal(phoneSave.status,404);
  const phoneCheck=await mobileCall(f.mobile+'/signing/agc/check',{method:'POST',headers:phoneHeaders,body:'{}'});assert.equal(phoneCheck.status,404);
  assert.deepEqual(calls,['save','save','check','status']);
});

test('AGC endpoints fail closed without a configured executor',async t=>{
  const f=await fixture(t,undefined),config={version:1,clientId:'id',clientSecret:'secret',projectId:''};
  const status=await (await f.call('/signing/agc',{headers:f.headers})).json();assert.equal(status.state,'executor_unavailable');
  const saved=await f.call('/signing/agc',{method:'PUT',headers:f.headers,body:JSON.stringify(config)});assert.equal(saved.status,503);
  const checked=await f.call('/signing/agc/check',{method:'POST',headers:f.headers,body:'{}'});assert.equal(checked.status,503);
});

test('concurrent configuration changes cannot race a pending device authorization',async t=>{
  let release,started;
  const ready=new Promise(resolve=>{started=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,async(op)=>{if(op==='save'){started();await gate;return {configured:true};}return {configured:true};});
  const first=f.call('/signing/agc',{method:'PUT',headers:f.headers,body:JSON.stringify({allowDeviceRegistration:true})});
  await ready;
  const second=await f.call('/signing/agc',{method:'PUT',headers:f.headers,body:JSON.stringify({allowDeviceRegistration:false})});
  assert.equal(second.status,409);
  release();assert.equal((await first).status,200);
});
