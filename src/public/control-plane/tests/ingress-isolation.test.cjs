'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createInterface}=require('node:readline');
const {createServer}=require('../src/server.cjs');

const privateOrigin='https://node.example:9443';
const mobileOrigin='https://node.example';
const ownerToken='owner-fixture-token-12345678901234567890';
const base='/console/api/v1';
const json={'content-type':'application/json'};
const close=server=>new Promise(resolve=>server.close(resolve));
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
function request(server,route,options={}) {
  const headers={...options.headers};
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:route,method:options.method||'GET',headers},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{const body=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,headers:{get:name=>{const value=res.headers[name.toLowerCase()];return Array.isArray(value)?value.join(', '):value||null;}},text:async()=>body,json:async()=>JSON.parse(body)});});
    });
    req.on('error',reject);req.end(options.body);
  });
}

test('private owner session and public mobile grant stay on separate listeners',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-ingress-'));
  const app=createServer({stateDir:dir,token:ownerToken,origin:mobileOrigin,browserOrigin:privateOrigin});
  await listen(app.server);await listen(app.mobileServer);
  t.after(async()=>{await Promise.all([close(app.server),close(app.mobileServer)]);fs.rmSync(dir,{recursive:true,force:true});});
  const browser=(route,options={})=>request(app.server,route,{...options,headers:{host:'node.example:9443',...options.headers}});
  const phone=(route,options={})=>request(app.mobileServer,route,{...options,headers:{host:'node.example',...options.headers}});

  const login=await browser(base+'/session',{method:'POST',headers:{...json,origin:privateOrigin},body:JSON.stringify({token:ownerToken})});
  assert.equal(login.status,200);
  assert.equal(login.headers.get('set-cookie'),null);
  const {csrf,sessionToken}=await login.json();
  assert.match(sessionToken,/^[A-Za-z0-9_-]{43}$/);
  const session={'x-node-session':sessionToken};
  const oldCookie=`__Host-node_session=${sessionToken}; node_session=${sessionToken}`;
  assert.equal((await browser(base+'/status',{headers:session})).status,200);
  assert.equal((await browser(base+'/session',{headers:session})).status,200);
  assert.equal((await browser(base+'/session',{headers:{cookie:oldCookie}})).status,401);
  assert.equal((await browser(base+'/status',{headers:{cookie:oldCookie}})).status,401);
  assert.equal((await browser(base+'/status',{headers:{...session,origin:mobileOrigin}})).status,403);
  assert.equal((await browser(base+'/status',{headers:{...session,'sec-fetch-site':'same-site'}})).status,403);
  assert.equal((await browser(base+'/status',{headers:{...session,host:'node.example'}})).status,403);
  for(const site of ['none','same-site']) {
    const page=await browser('/console/',{headers:{'sec-fetch-site':site}});
    assert.equal(page.status,200);
    assert.match(page.headers.get('set-cookie'),/__Host-node_session=; Path=\/;.*Max-Age=0; Secure/);
  }

  assert.equal((await phone(base+'/status',{headers:{cookie:oldCookie}})).status,403);
  assert.equal((await phone(base+'/status',{headers:session})).status,403);
  assert.equal((await phone(base+'/status',{headers:{authorization:'Bearer '+ownerToken}})).status,401);
  assert.equal((await phone(base+'/session',{method:'POST',headers:{...json,origin:privateOrigin},body:JSON.stringify({token:ownerToken})})).status,404);
  assert.equal((await phone(base+'/profiles',{headers:session})).status,403);
  const oldPage=await phone('/console/');
  assert.equal(oldPage.status,200);
  assert.match(await oldPage.text(),/https:\/\/node\.example:9443\/console\//);
  assert.equal(oldPage.headers.get('set-cookie'),null);
  assert.equal((await phone('/console/app.js')).status,404);

  const grantResponse=await browser(base+'/grants',{method:'POST',headers:{...json,origin:privateOrigin,...session,'x-csrf-token':csrf},body:JSON.stringify({scopes:['read','manage'],minutes:1})});
  assert.equal(grantResponse.status,201);
  const {grant}=await grantResponse.json();
  const bearer={authorization:'Bearer '+grant.token};
  assert.equal((await phone(base+'/status',{headers:bearer})).status,200);
  assert.equal((await phone(base+'/tools',{headers:bearer})).status,200);
  assert.equal((await browser(base+'/session',{headers:bearer})).status,403);
  assert.equal((await phone(base+'/grants',{headers:bearer})).status,404);
  assert.equal((await phone(base+'/tools/qwen/configuration',{method:'POST',headers:{...json,...bearer},body:'{}'})).status,404);
  assert.equal((await phone(base+'/status',{headers:{...bearer,host:'node.example:9443'}})).status,403);
  assert.equal((await phone(base+'/status',{headers:{...bearer,origin:'https://evil.example'}})).status,200);
  assert.equal((await phone(base+'/status',{headers:{...bearer,origin:'https://evil.example'}})).headers.get('access-control-allow-origin'),null);

  const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:3072});
  const enrollment={publicKeyPem:publicKey.export({type:'spki',format:'pem'}),deviceLabel:'Fixture phone',clientNonce:crypto.randomBytes(32).toString('hex')};
  const requested=await phone(base+'/device-requests',{method:'POST',headers:json,body:JSON.stringify(enrollment)});
  assert.equal(requested.status,201);
  const pending=await requested.json();
  const approval=await browser(base+'/device-requests/'+pending.requestId+'/approve',{method:'POST',headers:{origin:privateOrigin,...session,'x-csrf-token':csrf}});
  assert.equal(approval.status,200);
  const claimed=await phone(base+'/device-requests/claim',{method:'POST',headers:json,body:JSON.stringify({requestId:pending.requestId,claimToken:pending.claimToken})});
  assert.equal(claimed.status,200);
  const envelope=JSON.parse(crypto.privateDecrypt({key:privateKey,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from((await claimed.json()).ciphertext,'base64')).toString('utf8'));
  assert.equal(envelope.apiBase,mobileOrigin+base);
  const logout=await browser(base+'/session',{method:'DELETE',headers:{origin:privateOrigin,...session,'x-csrf-token':csrf}});
  assert.equal(logout.status,200);
  assert.match(logout.headers.get('set-cookie'),/node_session=; Path=\/console/);
  assert.equal((await browser(base+'/session',{headers:session})).status,401);
});

test('CLI closes private listener when mobile listener cannot bind',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'control-ingress-cli-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  // Node listeners enable address reuse. Reserve a genuinely unavailable TCP port.
  const reservation=spawn(process.platform==='win32'?'py':'python3',['-c',[
    'import socket, sys',
    'with socket.socket() as server:',
    '    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):',
    '        server.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)',
    '    server.bind(("127.0.0.1", 0))',
    '    server.listen()',
    '    print(server.getsockname()[1], flush=True)',
    '    sys.stdin.read()',
  ].join('\n')],{stdio:['pipe','pipe','inherit']});
  t.after(()=>reservation.stdin.end());
  await once(reservation,'spawn');
  let mobilePort;
  for await (const line of createInterface({input:reservation.stdout})) {
    mobilePort=Number(line);
    break;
  }
  assert.ok(Number.isInteger(mobilePort) && mobilePort>0 && mobilePort<=65535);
  const probe=net.createServer();await listen(probe);const port=probe.address().port;await close(probe);
  const config={schema:1,host:'127.0.0.1',port,mobilePort,origin:mobileOrigin,browserOrigin:privateOrigin};
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify(config),{mode:0o600});
  fs.writeFileSync(path.join(dir,'owner-token'),ownerToken+'\n',{mode:0o600});
  const child=spawn(process.execPath,[path.join(__dirname,'../src/cli.js'),'serve','--state-dir',dir],{stdio:['ignore','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  let output='';child.stderr.on('data',chunk=>output+=chunk.toString());
  let timer;const exit=await Promise.race([new Promise(resolve=>child.on('exit',resolve)),new Promise((_,reject)=>{timer=setTimeout(()=>{child.kill();reject(Error('CLI did not exit after bind failure'));},5000);})]).finally(()=>clearTimeout(timer));
  assert.equal(exit,1);assert.match(output,/listener startup failed/);
  const attempt=net.connect(port,'127.0.0.1');
  await assert.rejects(new Promise((resolve,reject)=>{attempt.once('connect',resolve);attempt.once('error',reject);}),{code:'ECONNREFUSED'});
});
test('public callback reaches only its one-shot route on private listener',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'git-public-callback-'));
  const {GitAccounts}=require('../src/git-accounts.cjs');
  const fake=async url=>({ok:true,json:async()=>url.includes('/access_token')?{access_token:'hidden'}:{id:7,login:'alice'}});
  const gitAccounts=new GitAccounts(dir,{fetchImpl:fake});
  gitAccounts.configure('github',{clientId:'id',clientSecret:'secret',appSlug:'test-app',redirectUri:mobileOrigin+base+'/git/callback/github'},[mobileOrigin,privateOrigin]);
  const started=gitAccounts.start({platform:'github',ownerId:'owner',requestId:'request'}),state=new URL(started.authorizationUrl).searchParams.get('state');
  const app=createServer({stateDir:dir,token:ownerToken,origin:mobileOrigin,browserOrigin:privateOrigin},{gitAccounts,gitIdentityExecutor:async()=>({ownerId:'owner'})});
  await listen(app.server);await listen(app.mobileServer);t.after(async()=>{await Promise.all([close(app.server),close(app.mobileServer)]);fs.rmSync(dir,{recursive:true,force:true});});
  const callback=base+'/git/callback/github?state='+encodeURIComponent(state)+'&code=code';
  const external={host:'node.example','sec-fetch-site':'cross-site'};
  assert.equal((await request(app.server,callback,{headers:external})).status,200);
  assert.equal(gitAccounts.query('owner',started.id).status,'authorized');
  assert.equal((await request(app.server,callback,{headers:external})).status,400);
  assert.equal((await request(app.server,base+'/status',{headers:external})).status,403);
  assert.equal((await request(app.mobileServer,callback,{headers:external})).status,404);
});
