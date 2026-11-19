'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createServer}=require('../src/server.cjs');

const browserOrigin='https://node.example:9443', mobileOrigin='https://node.example';
const token='owner-test-token-12345678901234567890';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const close=server=>new Promise(resolve=>server.close(resolve));
function get(server,host,headers) {
  return new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:server.address().port,
      path:'/console/api/v1/tools',headers:{host,...headers}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(body)}));
    });
    req.on('error',reject);req.end();
  });
}
async function fixture(t,registry,probeExecutor) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-tools-fanout-'));
  const app=createServer({stateDir:dir,token,origin:mobileOrigin,browserOrigin},
    {tools:registry,probeExecutor});
  await listen(app.server);await listen(app.mobileServer);
  t.after(async()=>{await Promise.all([close(app.server),close(app.mobileServer)]);
    fs.rmSync(dir,{recursive:true,force:true});});
  const owner={'x-node-session':app.auth.login(token).sessionToken};
  const grant={authorization:'Bearer '+app.auth.issue(['read'],1).token};
  return {privateGet:()=>get(app.server,'node.example:9443',owner),
    mobileGet:()=>get(app.mobileServer,'node.example',grant),
    privateAccepted:()=>new Promise(resolve=>app.server.once('request',resolve)),
    mobileAccepted:()=>new Promise(resolve=>app.mobileServer.once('request',resolve))};
}

test('tool reads share one flight across ingresses and never run more than two probes',async t=>{
  const catalog=Array.from({length:6},(_,index)=>({id:'tool'+index,supportTier:'installed_recipe'}));
  let listings=0,calls=0,active=0,maximum=0,notifyStarted;
  const started=new Promise(resolve=>notifyStarted=resolve);
  let release;const gate=new Promise(resolve=>release=resolve);
  const f=await fixture(t,{listTools:()=>{listings++;return catalog;}},
    async({toolId})=>{calls++;active++;maximum=Math.max(maximum,active);
      if(calls===2)notifyStarted();
      await gate;active--;
      return toolId==='tool2'?{status:'installed_not_authorized',version:'1.2.3'}:{status:'absent'};
    });
  const accepted=f.mobileAccepted(),first=f.privateGet(),second=f.mobileGet();
  await Promise.all([started,accepted]);
  assert.equal(calls,2);assert.equal(listings,1);
  release();
  const results=await Promise.all([first,second]);
  assert.deepEqual(results.map(result=>result.status),[200,200]);
  assert.deepEqual(results[0].body,results[1].body);
  assert.equal(results[0].body.tools.length,6);
  assert.equal(results[0].body.tools[2].nodeInstalled,true);
  assert.equal(maximum,2);assert.equal(calls,6);assert.equal(listings,1);
  const next=await f.privateGet();
  assert.equal(next.status,200);assert.equal(calls,12);assert.equal(listings,2);
});

test('failed tool listing releases the flight for the next independent read',async t=>{
  let listings=0,notifyStarted;const started=new Promise(resolve=>notifyStarted=resolve);
  let rejectFirst;const firstGate=new Promise((_,reject)=>rejectFirst=reject);
  const f=await fixture(t,{listTools:()=>{
    listings++;
    if(listings===1){notifyStarted();return firstGate;}
    return [{id:'tool0',supportTier:'installed_recipe'}];
  }},async()=>({status:'absent'}));
  const accepted=f.mobileAccepted(),first=f.privateGet(),second=f.mobileGet();
  await Promise.all([started,accepted]);assert.equal(listings,1);
  rejectFirst(Error('injected listing error'));
  const failed=await Promise.all([first,second]);
  assert.deepEqual(failed.map(result=>result.status),[400,400]);
  assert.equal(listings,1);
  const recovered=await f.privateGet();
  assert.equal(recovered.status,200);
  assert.equal(recovered.body.tools.length,1);
  assert.equal(listings,2);
});

test('separate server instances never share a tools flight or catalog',async t=>{
  let listings=0,probes=0,release,notifyBothStarted;
  const bothStarted=new Promise(resolve=>notifyBothStarted=resolve);
  const gate=new Promise(resolve=>release=resolve);
  const registry=id=>({listTools:()=>{listings++;return [{id,supportTier:'installed_recipe'}];}});
  const probe=async()=>{if(++probes===2)notifyBothStarted();await gate;return {status:'absent'};};
  const first=await fixture(t,registry('first'),probe);
  const second=await fixture(t,registry('second'),probe);
  const accepted=[first.privateAccepted(),second.privateAccepted()];
  const responses=[first.privateGet(),second.privateGet()];
  let timer;
  try {
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Independent probes did not start')),5000);});
    await Promise.race([Promise.all([...accepted,bothStarted]),deadline]);
  } finally {clearTimeout(timer);release();}
  assert.equal(listings,2);assert.equal(probes,2);
  const [a,b]=await Promise.all(responses);
  assert.equal(a.status,200);assert.equal(b.status,200);
  assert.equal(a.body.tools[0].id,'first');assert.equal(b.body.tools[0].id,'second');
});

test('mobile and Web share the preferred tool order without changing the source catalog',async t=>{
  const ids=['codex','codebuddy','qwen','deepseek_harness','codearts','claude'];
  const catalog=ids.map(id=>({id,supportTier:'installed_recipe'}));
  const f=await fixture(t,{listTools:()=>catalog},async()=>({status:'absent'}));
  for(const read of [f.privateGet,f.mobileGet]){
    const result=await read();assert.equal(result.status,200);
    assert.deepEqual(result.body.tools.map(tool=>tool.id),['codearts','deepseek_harness','codebuddy','codex','qwen','claude']);
  }
  assert.deepEqual(catalog.map(tool=>tool.id),ids);
});
