'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {check,origins} = require('./live-node-isolation.cjs');

test('isolation probe revokes its grant and session and reports no secrets',async()=>{
  const calls=[];
  const owner='o'.repeat(43), center='c'.repeat(43), session='s'.repeat(43), csrf='x'.repeat(43), grant='g'.repeat(43);
  const id='00000000-0000-0000-0000-000000000001';
  const send=async (origin,route,options={})=>{
    calls.push([route,options.method||'GET']);
    const base='/console/api/v1';
    if(route==='/admin/api/login')return {status:401};
    if(route===base+'/session' && options.method==='POST') {
      if(origin.endsWith(':9443'))return options.body.token===owner ? {status:200,hasCookie:false,data:{sessionToken:session,csrf}} : {status:401};
      return {status:404};
    }
    if(route===base+'/session' && options.method==='DELETE')return {status:200};
    if(route===base+'/session')return {status:403};
    if(route===base+'/grants' && options.method==='POST')return {status:201,data:{grant:{id,token:grant}}};
    if(route===base+'/grants/'+id && options.method==='DELETE')return {status:200};
    if(options.headers?.cookie)return {status:origin.endsWith(':9443')?401:403};
    if(!origin.endsWith(':9443') && options.headers?.['x-node-session'])return {status:403};
    if(options.headers?.authorization==='Bearer '+owner)return {status:401};
    return {status:200};
  };
  const result=await check(origins('node.example'),owner,center,send);
  assert.equal(result.incomplete,false);
  assert.ok(Object.values(result.checks).every(v=>v.pass));
  assert.ok(calls.some(([route,method])=>route.endsWith(id)&&method==='DELETE'));
  assert.ok(calls.some(([route,method])=>route.endsWith('/session')&&method==='DELETE'));
  for(const secret of [owner,center,session,csrf,grant,id])assert.equal(JSON.stringify(result).includes(secret),false);
});

test('TLS origins reject scheme, paths and ports',()=>{
  for(const host of ['https://node.example','node.example:443','node.example/path','user@node.example'])assert.throws(()=>origins(host));
});

test('transport failure identifies its step and closes the session',async()=>{
  const owner='o'.repeat(43),center='c'.repeat(43),session='s'.repeat(43),csrf='x'.repeat(43);
  let closed=false;
  const send=async(origin,route,options={})=>{
    if(route==='/admin/api/login')return {status:401};
    if(route.endsWith('/session') && options.method==='POST')return options.body.token===owner?{status:200,data:{sessionToken:session,csrf}}:{status:401};
    if(route.endsWith('/session') && options.method==='DELETE'){closed=true;return {status:200};}
    if(route.endsWith('/tools'))throw Error('network failure');
    return {status:200};
  };
  const result=await check(origins('node.example'),owner,center,send);
  assert.deepEqual(result.checks.privateTools,{status:0,pass:false});
  assert.equal(result.checks.sessionClosed.pass,true);
  assert.equal(closed,true);
});
