const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {GitAccounts}=require('../src/git-accounts.cjs');
const {gitAuthReturn}=require('../src/git-auth-return.cjs');
const {createServer}=require('../src/server.cjs');
function fixture(t,options={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'github-auth-'));
  t.after(()=>{assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(dir).startsWith('github-auth-'));fs.rmSync(dir,{recursive:true,force:true});});
  let exchanges=0;
  const g=new GitAccounts(dir,{...options,fetchImpl:options.fetchImpl||(async(url)=>{
    if(url.includes('/access_token')){exchanges++;return new Response(JSON.stringify({access_token:'server-only-access',refresh_token:'server-only-refresh',expires_in:28800,scope:'repo'}));}
    return new Response(JSON.stringify({id:42,login:'fixture-user'}));
  })});
  g.configure('github',{kind:'oauth-app',clientId:'client-id',clientSecret:'server-only-secret',redirectUri:'https://node.example/console/api/v1/git/callback/github'},'https://node.example');
  return {g,dir,exchanges:()=>exchanges};
}
test('OAuth App supports repository scopes, PKCE and fixed app return without App-installation requirements',async t=>{
  const {g}=fixture(t);const status=g.status('owner').providers.find(p=>p.platform==='github');
  assert.equal(status.authorizationKind,'oauth-app');assert.equal(status.oauthConfigured,true);assert.equal(status.installUrl,null);
  const request=g.start({platform:'github',ownerId:'owner',requestId:'request',returnTo:'app'}),u=new URL(request.authorizationUrl);
  assert.equal(u.searchParams.get('scope'),'repo offline_access');assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('code_challenge').length,43);
  assert.equal(g.callbackRequest('github',u.searchParams.get('state')).id,request.id);
  const value=await g.callback('github',{state:u.searchParams.get('state'),code:'server-only-code'});
  assert.equal(value.status,'authorized');assert.equal(value.returnTo,'app');assert.equal(g.callbackRequest('github',u.searchParams.get('state')),null);
  assert.equal((await g.installations('owner',value.accountId)).authorizationKind,'oauth-app');
  for(const secret of ['server-only-secret','server-only-access','server-only-refresh'])assert(!JSON.stringify(g.status('owner')).includes(secret));
});
test('return destinations are enumerated and idempotency cannot change an accepted destination',t=>{
  const {g}=fixture(t);
  assert.throws(()=>g.start({platform:'github',ownerId:'owner',requestId:'bad',returnTo:'https://evil.test'}),{code:'E_GIT_INPUT'});
  const request=g.start({platform:'github',ownerId:'owner',requestId:'same',returnTo:'app'});
  assert.equal(g.start({platform:'github',ownerId:'owner',requestId:'same',returnTo:'app'}).id,request.id);
  assert.throws(()=>g.start({platform:'github',ownerId:'owner',requestId:'same',returnTo:'web'}),{code:'E_GIT_REQUEST_CONFLICT'});
  assert.throws(()=>g.cancel('other-owner',request.id),{code:'E_GIT_REQUEST'});
});
test('cancelling during code exchange prevents a late token from connecting an account',async t=>{
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const {g}=fixture(t,{fetchImpl:async url=>{if(url.includes('/access_token')){await gate;return new Response('{"access_token":"late-token"}');}return new Response('{"id":42,"login":"fixture-user"}');}});
  const r=g.start({platform:'github',ownerId:'owner',requestId:'cancel',returnTo:'app'});
  const completion=g.callback('github',{state:new URL(r.authorizationUrl).searchParams.get('state'),code:'code'});
  assert.equal(g.cancel('owner',r.id).status,'cancelled');release();await assert.rejects(completion,{code:'E_GIT_STATE'});
  assert.equal(g.query('owner',r.id).status,'cancelled');assert.equal(g.status('owner').providers.find(p=>p.platform==='github').accounts.length,0);
});
test('changing authorization scope invalidates the pending request before exchanging its code',async t=>{
  const {g,exchanges}=fixture(t);const r=g.start({platform:'github',ownerId:'owner',requestId:'scope'});
  g.configure('github',{kind:'oauth-app',clientId:'client-id',redirectUri:'https://node.example/console/api/v1/git/callback/github',scope:'public_repo offline_access'},'https://node.example');
  await assert.rejects(g.callback('github',{state:new URL(r.authorizationUrl).searchParams.get('state'),code:'code'}),{code:'E_GIT_CONFIG_CHANGED'});assert.equal(exchanges(),0);
});
test('return pages use fixed destinations, nonce CSP and never include the OAuth code or tokens',()=>{
  const r={id:'17d80b66-f393-4d15-b77a-b3703469c92d',platform:'github',returnTo:'app',access_token:'never-return-this'};
  const page=gitAuthReturn(r);assert.match(page.body,/hespercraft:\/\/git-auth\/callback\?requestId=17d80b66/);
  assert(!page.body.includes('never-return-this'));assert.match(page.headers['Content-Security-Policy'],/script-src 'nonce-/);assert.equal(page.headers['Referrer-Policy'],'no-referrer');
  assert.match(page.body,/history.replaceState/);assert.match(gitAuthReturn({...r,returnTo:'https://evil.test'}).body,/href="\/console\/\?settings=git#settings"/);
});
test('HTTP callback returns to the app after success or denial, rejects replay and scopes cancellation',async t=>{
  const {g,dir}=fixture(t);const app=createServer({stateDir:dir,origin:'http://127.0.0.1:8765',token:'fixture-admin'},{gitAccounts:g,gitIdentityExecutor:async()=>({ownerId:'owner'})});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>app.server.close(resolve)));
  const origin='http://127.0.0.1:'+app.server.address().port;
  for(const denial of [false,true]){
    const r=g.start({platform:'github',ownerId:'owner',requestId:'http-'+denial,returnTo:'app'}),state=new URL(r.authorizationUrl).searchParams.get('state');
    const route=origin+'/console/api/v1/git/callback/github?state='+state+(denial?'&error=access_denied':'&code=private-code');
    const response=await fetch(route),body=await response.text();assert.equal(response.status,200);assert(body.includes('requestId='+r.id));assert(!body.includes(state));assert(!body.includes('private-code'));
    assert.equal(g.query('owner',r.id).status,denial?'failed':'authorized');assert.equal((await fetch(route)).status,400);
  }
  const r=g.start({platform:'github',ownerId:'owner',requestId:'http-cancel',returnTo:'app'});
  assert.equal((await fetch(origin+'/console/api/v1/git/authorizations/'+r.id,{method:'DELETE'})).status,401);
  assert.equal(g.query('owner',r.id).status,'pending');
  const session=app.auth.login('fixture-admin');
  const cancelled=await fetch(origin+'/console/api/v1/git/authorizations/'+r.id,{method:'DELETE',headers:{'X-Node-Session':session.sessionToken,'X-CSRF-Token':session.csrf,Origin:'http://127.0.0.1:8765'}});assert.equal(cancelled.status,200);assert.equal((await cancelled.json()).status,'cancelled');
});
