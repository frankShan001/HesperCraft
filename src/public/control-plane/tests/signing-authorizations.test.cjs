const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {SigningAuthorizations,officialSigningUrl,callbackInput}=require('../src/signing-authorizations.cjs');
const {invocation}=require('../scripts/signing-authorization.cjs');
const url='https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=34567&appid=1009&code='+'a'.repeat(32);
function fixture(execute){const store={data:{},save(){},audit(){}};return {store,service:new SigningAuthorizations(store,execute)};}
test('only exact official CLI callback binding is accepted',()=>{
  assert.equal(officialSigningUrl(url,34567),url);
  for(const bad of [url.replace('huawei.com','huawei.com.evil.test'),url+'&returnUrl=https://evil.test',url+'#fragment',url.replace('1009','1008'),url.replace('port=34567','port=34568')])assert.throws(()=>officialSigningUrl(bad,34567));
  assert.deepEqual(callbackInput({code:'a'.repeat(32),tempToken:'fixture-token',siteId:1}),{code:'a'.repeat(32),tempToken:'fixture-token',siteId:'1'});
  for(const bad of [{code:'a'.repeat(32),tempToken:'fixture-token',siteId:2},{code:'a'.repeat(32),tempToken:'fixture-token',siteId:1,url:'http://evil.test'},{code:'a'.repeat(32),tempToken:'\n',siteId:1}])assert.throws(()=>callbackInput(bad));
});
test('official URL is transient, terminal status cannot resurrect and callbacks bind session',async()=>{
  let entered,release;const gate=new Promise(r=>release=r);
  const f=fixture(async(op,p)=>{entered=p;if(op==='start'){await gate;return {id:p.id,state:'waiting',authorizationUrl:url,port:34567};}return {id:p.id,state:op==='cancel'?'cancelled':'authorized'};});
  const started=await f.service.start();assert.equal(started.state,'starting');assert.ok(!JSON.stringify(f.store.data).includes('code='));
  release();await new Promise(r=>setImmediate(r));
  assert.equal(f.store.data.signingAuthorizations[0].state,'waiting');assert.ok(!JSON.stringify(f.store.data).includes('code='));
  const done=await f.service.callback(started.id,{code:'a'.repeat(32),tempToken:'fixture-token',siteId:'1'});
  assert.equal(done.state,'authorized');assert.equal(entered.id,started.id);assert.ok(!JSON.stringify(f.store.data).includes('fixture-token'));
  await assert.rejects(f.service.callback(started.id,{code:'a'.repeat(32),tempToken:'fixture-token',siteId:'1'}),{code:'E_SIGNING_AUTH_EXPIRED'});
  assert.ok(!(await f.service.status(started.id)).authorizationUrl);
  await assert.rejects(f.service.status(crypto.randomUUID()),{code:'E_SIGNING_AUTH_NOT_FOUND'});
});
test('runtime identity and destinations are root config only, never HTTP input',()=>{
  const c={repoRoot:'/opt/node',trustedNodeBin:'/opt/runtime/bin',foremanPython:'/opt/venv/bin/python3',foremanHome:'/var/lib/foreman',sdkHome:'/opt/sdk',devecoCliPackageRoot:'/opt/tools/node_modules/@deveco/deveco-cli',signingAuthDir:'/var/lib/foreman/signing-auth',foremanUid:1001,foremanGid:1001,aiUid:1002,installerUid:1003};
  const id=crypto.randomUUID(),spec=invocation(c,'start',{id});assert.equal(spec.options.uid,1001);assert.equal(spec.options.gid,1001);assert.equal(spec.options.shell,false);assert.deepEqual(spec.input,{op:'start',id});
  assert.throws(()=>invocation(c,'start',{id,home:'/root'}),{code:'E_SIGNING_AUTH_INPUT'});
  assert.throws(()=>invocation({...c,foremanUid:0},'start',{id}),{code:'E_SIGNING_AUTH_UNAVAILABLE'});
  assert.throws(()=>invocation({...c,foremanUid:1002},'start',{id}),{code:'E_SIGNING_AUTH_UNAVAILABLE'});
});
