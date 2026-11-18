const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createServer}=require('../src/server.cjs');
async function fixture(t,overrides={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'console-web-'));const app=createServer({stateDir:dir,token:'owner-fixture-for-console-tests',origin:'http://127.0.0.1:8765'},overrides);await new Promise(r=>app.server.listen(0,'127.0.0.1',r));await new Promise(r=>app.mobileServer.listen(0,'127.0.0.1',r));t.after(async()=>{await Promise.all([new Promise(r=>app.server.close(r)),new Promise(r=>app.mobileServer.close(r))]);fs.rmSync(dir,{recursive:true,force:true});});return {app,origin:`http://127.0.0.1:${app.server.address().port}`,mobile:`http://127.0.0.1:${app.mobileServer.address().port}`};}
test('management shell exposes daily work pages and serves local modular assets under CSP',async t=>{
 const {origin}=await fixture(t);const response=await fetch(origin+'/console/'),html=await response.text();assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/img-src 'self' data:/);
 for(const name of ['overview','applications','sessions','logs','tools','settings'])assert(html.includes(`data-page="${name}"`));
 assert(!html.includes('data-page="tasks"'));assert(!html.includes('onboarding.js'));assert(!html.includes('准备节点，连接 AI'));
 for(const asset of ['app.js','workspace.js','tools.js','settings.js','styles.css','qrcode-generator.js']){
  const file=await fetch(origin+'/console/'+asset);assert.equal(file.status,200,asset);assert.equal(file.headers.get('cache-control'),'no-store');const text=await file.text();if(asset!=='qrcode-generator.js'&&asset.endsWith('.js')){assert(!text.includes('.innerHTML'));assert(!/eval\s*\(/.test(text));}
 }
});
test('factory data is owner-only, validates the query, and remains unavailable on the mobile ingress',async t=>{
 const inputs=[];const {app,origin,mobile}=await fixture(t,{consoleExecutor:async value=>{inputs.push(value);return {items:[],total:0,page:1,pageSize:20,hasMore:false};}});
 const base=origin+'/console/api/v1';const session=app.auth.login('owner-fixture-for-console-tests'),owner={'X-Node-Session':session.sessionToken};
 assert.equal((await fetch(base+'/factory/tasks')).status,401);
 const bearer={Authorization:'Bearer '+app.auth.issue(['read','manage'],1).token};assert.equal((await fetch(base+'/factory/summary',{headers:bearer})).status,403);
 assert.equal((await fetch(base+'/factory/tasks?unknown=1',{headers:owner})).status,400);
 const result=await fetch(base+'/factory/tasks/task-1/logs?page=2&pageSize=40&ownerId=owner&deviceId=phone',{headers:owner});assert.equal(result.status,200);assert.deepEqual(inputs[0],{kind:'task-log',id:'task-1',page:2,pageSize:40,ownerId:'owner',deviceId:'phone'});
 const mobileStatus=await new Promise((resolve,reject)=>{const req=require('node:http').get(mobile+'/console/api/v1/factory/summary',{headers:{...bearer,Host:'127.0.0.1:8765'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);});assert.equal(mobileStatus,404);
 assert.equal((await fetch(base+'/factory/tasks',{method:'POST',headers:{...owner,Origin:'http://127.0.0.1:8765','X-CSRF-Token':session.csrf}})).status,405);
});
