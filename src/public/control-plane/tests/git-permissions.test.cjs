'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {GitAccounts}=require('../src/git-accounts.cjs');
const {grantedScopes,initialReport,inspectPermissions}=require('../src/git-permissions.cjs');
const {createServer}=require('../src/server.cjs');
function fixture(t,fetchImpl){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hc-git-perm-'));t.after(()=>{assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(dir).startsWith('hc-git-perm-'));fs.rmSync(dir,{recursive:true,force:true});});return new GitAccounts(dir,{fetchImpl});}
const identity=(headers={})=>new Response('{"id":42,"login":"fixture-user"}',{headers});

test('granted scope evidence distinguishes empty, unavailable and accepted scopes',()=>{
 const no=grantedScopes(identity({'x-accepted-oauth-scopes':'repo'}),'fixture-token');assert.equal(no.known,false);
 const empty=grantedScopes(identity({'x-oauth-scopes':''}),'fixture-token');assert.equal(empty.known,true);assert.deepEqual(empty.scopes,[]);
 const yes=grantedScopes(identity({'x-oauth-scopes':'workflow,repo,repo'}),'fixture-token');assert.deepEqual(yes.scopes,['repo','workflow']);
 assert.equal(initialReport('github',yes,1000).capabilities.privateRepository,'declared');assert.equal(initialReport('github',empty,1000).capabilities.publicRepository,'not_granted');
 assert.equal(grantedScopes(identity({'x-oauth-scopes':'fixture-token'}),'fixture-token').known,false);
 assert.equal(grantedScopes(identity({'x-oauth-scopes':'ghp_private-value'}),'x').known,false);
 assert.equal(grantedScopes(identity({'x-oauth-scopes':'x'.repeat(8193)}),'x').known,false);
});

test('connecting captures scope declarations immediately and permission probes are read-only',async t=>{
 const calls=[],g=fixture(t,async(url,options)=>{calls.push({url,method:options.method||'GET'});return url.includes('/user/repos')?new Response('[]'):identity({'x-oauth-scopes':'repo, workflow, read:user'});});
 const a=await g.connectToken('github','owner','fixture-token');assert.equal(calls.length,1);
 let current=g.status('owner').providers.find(p=>p.platform==='github').accounts[0];assert.equal(current.permissions.phase,'identity');assert.equal(current.permissions.capabilities.privateRepository,'declared');
 const checked=await g.checkPermissions('owner',a.id);assert.equal(checked.permissions.checks.repositories.status,'verified');assert.equal(checked.permissions.phase,'complete');assert.equal(checked.permissions.capabilities.sourcePush,'declared');
 assert(calls.every(c=>c.method==='GET'));assert(calls.every(c=>c.url.startsWith('https://api.github.com/')));assert.equal(calls.filter(c=>c.url.includes('/user/repos')).length,1);
 assert.equal(JSON.stringify(g.status('owner')).includes('fixture-token'),false);assert.equal(g.status('other').providers.find(p=>p.platform==='github').accounts.length,0);await assert.rejects(g.checkPermissions('other',a.id),{code:'E_GIT_ACCOUNT'});
});

test('fine-grained and other-provider missing scope headers remain unknown',async()=>{
 for(const platform of ['github','gitcode','gitee']){const value=await inspectPermissions({platform,token:'fixture-token',remoteUserId:'42',fetchImpl:async u=>u.includes('/user/repos')?new Response('[]'):identity()});assert.equal(value.checks.identity.status,'verified');assert.equal(value.checks.repositories.status,'verified');assert.equal(value.scopes.known,false);assert.equal(value.capabilities.sourcePush,'unknown');}
});

test('denial, quota, malformed data and invalid authentication are distinct',async()=>{
 for(const [status,headers,expected] of [[403,{},'denied'],[403,{'x-ratelimit-remaining':'0'},'unknown'],[429,{},'unknown'],[401,{},'invalid']]){
  const p=await inspectPermissions({platform:'github',token:'fixture-token',remoteUserId:'42',fetchImpl:async u=>u.includes('/user/repos')?new Response('{}',{status,headers}):identity({'x-oauth-scopes':'repo'})});assert.equal(p.checks.repositories.status,expected);assert.equal(p.authenticationInvalid,false);
 }
 const invalid=await inspectPermissions({platform:'github',token:'fixture-token',remoteUserId:'42',fetchImpl:async()=>new Response('{}',{status:401})});assert.equal(invalid.authenticationInvalid,true);assert.equal(invalid.scopes.known,false);
 const mismatch=await inspectPermissions({platform:'github',token:'fixture-token',remoteUserId:'99',fetchImpl:async u=>u.includes('/user/repos')?new Response('[]'):identity()});assert.equal(mismatch.authenticationInvalid,true);
 const bad=await inspectPermissions({platform:'github',token:'fixture-token',remoteUserId:'42',fetchImpl:async u=>u.includes('/user/repos')?new Response('{"message":"not an array"}'):identity()});assert.equal(bad.checks.repositories.code,'E_GIT_RESPONSE');
});

test('duplicate checks share one flight and token rotation fences late results',async t=>{
 let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);let held=false,reads=0;
 const g=fixture(t,async u=>{if(u.includes('/user/repos')){reads++;if(held){entered();await gate;}return new Response('[]');}return identity({'x-oauth-scopes':'repo'});});
 const a=await g.connectToken('github','owner','original');held=true;const first=g.checkPermissions('owner',a.id),second=g.checkPermissions('owner',a.id);await ready;
 const other=new GitAccounts(path.dirname(g.file),{fetchImpl:async()=>identity({'x-oauth-scopes':'public_repo'})});await other.connectToken('github','owner','replacement',{accountId:a.id});release();
 await assert.rejects(first,{code:'E_GIT_CREDENTIAL_CHANGED'});await assert.rejects(second,{code:'E_GIT_CREDENTIAL_CHANGED'});assert.equal(reads,1);const saved=other.status('owner').providers.find(p=>p.platform==='github').accounts[0];assert.equal(saved.permissions.phase,'identity');assert.deepEqual(saved.permissions.scopes.scopes,['public_repo']);
});

test('late check cannot restore an unlinked account',async t=>{
 let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);const g=fixture(t,async u=>{if(u.includes('/user/repos')){entered();await gate;return new Response('[]');}return identity();});const a=await g.connectToken('github','owner','original');const flight=g.checkPermissions('owner',a.id);await ready;g.unlink('owner',a.id);release();await assert.rejects(flight,{code:'E_GIT_CREDENTIAL_CHANGED'});assert.equal(g.status('owner').providers.find(p=>p.platform==='github').accounts.length,0);
});

test('legacy accounts are checked without replacing credentials or pending authorization identity',async t=>{
 const g=fixture(t,async u=>u.includes('/access_token')?new Response('{"access_token":"oauth-replacement"}'):u.includes('/user/repos')?new Response('[]'):identity({'x-oauth-scopes':'public_repo'}));
 const a=await g.connectToken('github','owner','legacy-token');delete g.data.accounts[0].permissions;g.save();
 const original={...g.data.accounts[0]};g.configure('github',{kind:'oauth-app',clientId:'fixture-client',clientSecret:'fixture-secret',redirectUri:'https://node.example/console/api/v1/git/callback/github'},'https://node.example');
 const request=g.start({platform:'github',ownerId:'owner',requestId:'replace-with-oauth',accountId:a.id});
 await g.checkPermissions('owner',a.id);const {permissions,...retained}=g.data.accounts[0];assert.deepEqual(retained,original);assert.equal(permissions.phase,'complete');
 const done=await g.callback('github',{state:new URL(request.authorizationUrl).searchParams.get('state'),code:'fixture-code'});assert.equal(done.accountId,a.id);
});

test('HTTP permission checks require the private owner session and reject extra parameters',async t=>{
 const g=fixture(t,async u=>u.includes('/user/repos')?new Response('[]'):identity({'x-oauth-scopes':'repo'}));const a=await g.connectToken('github','owner','fixture-token');
 const app=createServer({stateDir:path.dirname(g.file),origin:'http://127.0.0.1:8765',token:'fixture-admin'},{gitAccounts:g,gitIdentityExecutor:async()=>({ownerId:'owner'})});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));await new Promise(r=>app.mobileServer.listen(0,'127.0.0.1',r));t.after(async()=>{await Promise.all([new Promise(r=>app.server.close(r)),new Promise(r=>app.mobileServer.close(r))]);});
 const origin='http://127.0.0.1:'+app.server.address().port,url=origin+'/console/api/v1/git/accounts/'+a.id+'/permissions/check',session=app.auth.login('fixture-admin');const headers={'X-Node-Session':session.sessionToken,'X-CSRF-Token':session.csrf,Origin:'http://127.0.0.1:8765','Content-Type':'application/json'};
 assert.equal((await fetch(url,{method:'POST',headers,body:'{"token":"never accepted"}'})).status,400);
 const result=await fetch(url,{method:'POST',headers,body:'{}'});assert.equal(result.status,200);assert.equal((await result.json()).permissions.checks.repositories.status,'verified');
 const grant={Authorization:'Bearer '+app.auth.issue(['read','manage'],1).token,Origin:'http://127.0.0.1:8765','Content-Type':'application/json'};assert.equal((await fetch(url,{method:'POST',headers:grant,body:'{}'})).status,403);
 assert.notEqual((await fetch(url,{method:'POST',headers:{...headers,'X-CSRF-Token':'wrong'},body:'{}'})).status,200);
 const mobile='http://127.0.0.1:'+app.mobileServer.address().port+'/console/api/v1/git/accounts/'+a.id+'/permissions/check';const mobileStatus=await new Promise((resolve,reject)=>{const req=require('node:http').request(mobile,{method:'POST',headers:{...grant,Host:'127.0.0.1:8765'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end('{}');});assert.equal(mobileStatus,404);
});
