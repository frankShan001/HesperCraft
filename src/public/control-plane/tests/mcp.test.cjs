'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createServer}=require('../src/server.cjs');
async function fixture(t){
 if(process.platform!=='win32'&&process.getuid?.()===0)t.mock.method(process,'getuid',()=>1000);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hc-mcp-'));let installs=0;const origin='http://127.0.0.1:8765';
 const app=createServer({stateDir:dir,token:'test-owner-mcp-password',origin},{
  tools:{listTools:()=>[{id:'demo'}],planInstall:async({toolId})=>({toolId,version:'1.2.3',packageName:'demo',sources:[]})},
  installExecutor:async()=>{installs++;return {status:'installed_not_authorized',version:'1.2.3'};},
  consoleExecutor:async a=>a.kind==='summary'?{counts:{applications:2,sessions:3,tasks:4},recentTasks:[]}:{items:[{taskId:'task-one'}],total:1},
 });await new Promise(r=>app.server.listen(0,'127.0.0.1',r));await new Promise(r=>app.mobileServer.listen(0,'127.0.0.1',r));
 t.after(async()=>{await Promise.all([new Promise(r=>app.server.close(r)),new Promise(r=>app.mobileServer.close(r))]);fs.rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${app.server.address().port}/console/api/v1`,session=app.auth.login('test-owner-mcp-password');const owner={Origin:origin,'X-Node-Session':session.sessionToken,'X-CSRF-Token':session.csrf,'Content-Type':'application/json'};
 const api=(route,method='GET',v,headers=owner)=>fetch(base+route,{method,headers,...(v===undefined?{}:{body:JSON.stringify(v)})});
 const create=async permission=>(await api('/mcp/clients','POST',{name:'My PC',permission,days:30})).json();let id=0;
 const rpc=async(token,method,params={},headers={})=>{const response=await fetch(base+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,Accept:'application/json, text/event-stream','Content-Type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});return {status:response.status,data:await response.json()};};
 return {dir,app,base,origin,api,owner,create,rpc,installs:()=>installs};
}
test('MCP uses separate hashed, durable, revocable access; read clients cannot mutate or call owner APIs',async t=>{
 const f=await fixture(t);assert.equal((await f.api('/mcp/clients','POST',{name:'PC',permission:'read',days:30},{...f.owner,'X-CSRF-Token':'wrong'})).status,401);
 const client=await f.create('read');assert.match(client.token,/^hc_mcp_/);assert(!fs.readFileSync(path.join(f.dir,'mcp-clients.json'),'utf8').includes(client.token));
 const init=await f.rpc(client.token,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}});assert.equal(init.data.result.protocolVersion,'2025-11-25');
 const list=await f.rpc(client.token,'tools/list');assert(list.data.result.tools.some(t=>t.name==='factory_detail'));assert(!list.data.result.tools.some(t=>t.name==='cli_install'));
 const overview=await f.rpc(client.token,'tools/call',{name:'node_overview',arguments:{}});assert.equal(overview.data.result.structuredContent.factory.counts.applications,2);
 const denied=await f.rpc(client.token,'tools/call',{name:'cli_install_plan',arguments:{toolId:'demo'}});assert.equal(denied.data.error.message,'E_MCP_SCOPE');assert.equal(f.installs(),0);
 assert.equal((await f.api('/factory/summary','GET',undefined,{Authorization:'Bearer '+client.token})).status,401);
 assert.equal((await f.rpc(client.token,'tools/list',{}, {Origin:'https://evil.example'})).status,403);
 assert.equal((await f.rpc(client.token,'tools/call',{name:'factory_list',arguments:{resource:'tasks',path:'/etc/passwd'}})).data.error.code,-32602);
 const listing=await (await f.api('/mcp/clients')).json();assert(!JSON.stringify(listing).includes(client.token));assert.equal(listing.audit[0].status,'denied');assert(!JSON.stringify(listing).includes('"hash"'));
 const restored=new (require('../src/mcp-access.cjs').McpAccess)(f.dir);assert(restored.authenticate({headers:{authorization:'Bearer '+client.token}}));
 assert.equal((await f.api('/mcp/clients/'+client.client.id,'DELETE')).status,200);assert.equal((await f.rpc(client.token,'tools/list')).status,401);
 const mobile=await new Promise((resolve,reject)=>{require('node:http').get(`http://127.0.0.1:${f.app.mobileServer.address().port}/console/api/v1/mcp`,{headers:{Host:'127.0.0.1:8765',Authorization:'Bearer '+client.token}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode));}).on('error',reject);});assert.equal(mobile,404);
});
test('MCP management reuses installation plans and idempotent jobs, requires explicit confirmation, and audits metadata only',async t=>{
 const f=await fixture(t),client=await f.create('manage');
 const plan=(await f.rpc(client.token,'tools/call',{name:'cli_install_plan',arguments:{toolId:'demo'}})).data.result.structuredContent;
 assert(plan.planId);const args={planId:plan.planId,idempotencyKey:'same-install-key',confirm:true};
 const missing=await f.rpc(client.token,'tools/call',{name:'cli_install',arguments:{...args,confirm:false}});assert.equal(missing.data.error.code,-32602);assert.equal(f.installs(),0);
 const call=()=>f.rpc(client.token,'tools/call',{name:'cli_install',arguments:args});
 const first=await call(),second=await call();assert.equal(first.data.result.structuredContent.job.id,second.data.result.structuredContent.job.id);
 await new Promise(r=>setTimeout(r,30));assert.equal(f.installs(),1);const job=await f.rpc(client.token,'tools/call',{name:'cli_jobs',arguments:{jobId:first.data.result.structuredContent.job.id}});assert.equal(job.data.result.structuredContent.job.state,'succeeded');
 const restartDir=fs.mkdtempSync(path.join(os.tmpdir(),'hc-mcp-restart-'));fs.cpSync(f.dir,restartDir,{recursive:true});
 const restarted=createServer({stateDir:restartDir,token:'test-owner-mcp-password',origin:f.origin});await new Promise(r=>restarted.server.listen(0,'127.0.0.1',r));
 try{const response=await fetch(`http://127.0.0.1:${restarted.server.address().port}/console/api/v1/mcp`,{method:'POST',headers:{Authorization:'Bearer '+client.token,Accept:'application/json, text/event-stream','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'cli_install',arguments:args}})});const replay=await response.json();assert.equal(replay.result.structuredContent.job.id,first.data.result.structuredContent.job.id);assert.equal(restarted.store.data.jobs.length,1);}
 finally{await new Promise(r=>restarted.server.close(r));fs.rmSync(restartDir,{recursive:true,force:true});}
 const model=await f.rpc(client.token,'tools/call',{name:'model_configure',arguments:{toolId:'unknown',model:'demo',apiKey:'test-key-not-for-audit',confirm:true}});assert.equal(model.data.result.isError,true);
 const text=fs.readFileSync(path.join(f.dir,'mcp-clients.json'),'utf8');assert(!text.includes('test-key-not-for-audit'));assert(!text.includes('same-install-key'));assert.equal(f.app.auth.sessions.size,1);
});
test('an audit completion write failure preserves a completed management result',async()=>{
 const {createMcp}=require('../src/mcp.cjs'),{Readable}=require('node:stream');let records=0,executions=0,status=0,response;
 const handler=createMcp({origin:'https://node.example',mustChangePassword:()=>false,access:{authenticate:()=>({id:'client',permission:'manage',expiresAt:null,revoked:false}),record:()=>{if(++records===2)throw Error('disk full');}},invoke:async()=>{executions++;return {planId:'completed-plan'};}});
 const req=Readable.from([Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'cli_install_plan',arguments:{toolId:'demo'}}}))]);Object.assign(req,{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json'}});
 await handler(req,{writeHead(s){status=s;},end(v){response=JSON.parse(v);}});
 assert.equal(status,200);assert.equal(executions,1);assert.equal(response.result.isError,false);assert.equal(response.result.structuredContent.planId,'completed-plan');assert.equal(response.result._meta.auditWarning,'E_MCP_AUDIT_WRITE');
});
