import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const source=fs.readFileSync(new URL('../entry/src/main/ets/service/NodeManagementService.ets',import.meta.url),'utf8')
 .replace(/^import[\s\S]*?;\r?\n/gm,'');
const mock="const NODE_API_BASE='https://test.invalid/api';let handler; export const setHttpHandler=value=>{handler=value}; const http={RequestMethod:{GET:'GET'},createHttp:()=>({request:(url,options)=>handler(url,options),destroy(){}})}; const validGitStatus=value=>!!value&&Array.isArray(value.providers); const checkedAgcStatus=value=>value;\n";
const {NodeManagementService,setHttpHandler}=await import('data:text/javascript;base64,'+Buffer.from(mock+stripTypeScriptTypes(source)+'\n//# sourceURL=courier-management-under-test.mjs').toString('base64'));

test('management snapshot shares simultaneous readers and runs independent HTTP reads concurrently',async()=>{
 const service=new NodeManagementService({});service.withGrant=run=>run('test-grant');
 let active=0,maxActive=0,calls=0;
 service.request=async path=>{calls++;active++;maxActive=Math.max(maxActive,active);await new Promise(r=>setTimeout(r,10));active--;
  if(path==='/signing/agc')throw Error('optional unavailable');
  return JSON.stringify(path==='/health'?{status:'healthy'}:path==='/tools'?{tools:[]}:path==='/jobs'?{jobs:[]}:{});};
 const [a,b]=await Promise.all([service.snapshot(),service.snapshot()]);
 assert.deepEqual(a,b);assert.equal(calls,7);assert.equal(maxActive,7);assert.equal(a.health,'healthy');assert.equal(a.agc,undefined);
 await service.snapshot();assert.equal(calls,14);
});

test('cancelling a parallel management snapshot closes every active request',()=>{
 const service=new NodeManagementService({});let closed=0;
 for(let i=0;i<7;i++)service.activeRequests.add({destroy(){closed++;}});
 service.cancel();assert.equal(closed,7);assert.equal(service.activeRequests.size,0);
});

test('a failed required management read cancels the rest of its snapshot',async()=>{
 const service=new NodeManagementService({});service.withGrant=run=>run('test-grant');let closed=0;
 service.request=path=>{
  service.activeRequests.add({destroy(){closed++;}});
  return path==='/health'?Promise.reject(Error('network unavailable')):new Promise(resolve=>setTimeout(()=>resolve('{}'),5));
 };
 await assert.rejects(service.snapshot(),/network unavailable/);assert.equal(closed,7);assert.equal(service.activeRequests.size,0);
});


test('Git status opt-in passes the transport guard and arbitrary query strings stay blocked',async()=>{
 const service=new NodeManagementService({});service.withGrant=run=>run('test-grant');service.apiBase='https://test.invalid/api';
 setHttpHandler(async(url,options)=>{assert.equal(url,'https://test.invalid/api/git/status?includeGitee=1');assert.equal(options.header.Authorization,'Bearer test-grant');return {responseCode:200,result:JSON.stringify({providers:['gitcode','github','gitee'].map(platform=>({platform,configured:false,accounts:[]}))})};});
 assert.equal((await service.gitStatus()).providers.length,3);
 for(const path of ['/git/status?includeGitee=1&token=x','/git/status?redirect=https://elsewhere.invalid']) {
  await assert.rejects(service.request(path,'GET'),/E_NODE_PATH/);
 }
});

test('Star distinguishes missing GitHub access, a network failure and an explicit repository-page response',async()=>{
 const source=fs.readFileSync(new URL('../entry/src/main/ets/components/repository/RepositoryStar.ets',import.meta.url),'utf8');
 const method=source.slice(source.indexOf('  private async received()'),source.indexOf('  build()'));
 const Star=Function('return ('+stripTypeScriptTypes('class Star {'+method+'}')+')')();
 const seen=[],screen=Object.assign(new Star(),{generation:1,responseContext:'repo',contextKey:()=>'repo',repository:'https://github.com/a/b',
   theme:{secondary:'gray',blue:'blue'},onAccounts:()=>seen.push('accounts'),onWeb:()=>seen.push('web'),
   getUIContext:()=>({getPromptAction:()=>({showDialog:async d=>{seen.push(d);return {index:1};},showToast:v=>seen.push(v.message)})})});
 async function receive(value){screen.phase='status';screen.response=JSON.stringify(value);await screen.received();}
 await receive({errorCode:'E_REPOSITORY_FORBIDDEN'});
 assert.match(seen[0].message,/Metadata.*Starring.*Read and write/);assert.equal(seen[1],'accounts');
 await receive({errorCode:'E_REPOSITORY_NETWORK'});assert.match(seen[2],/网络/);assert(!seen.includes('web'));
 await receive({web:true});assert.equal(seen.at(-1),'web');
});
