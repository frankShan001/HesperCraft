'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {SourceHttpExports}=require('../../foreman/src/source-http-exports');
const {createArtifactDownloads}=require('../../control-plane/src/artifact-downloads.cjs');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
test('source HTTPS enforces device, token, Range, digest, quota and expiry independently of HAPs',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'source-http-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const publisher=new SourceHttpExports({artifactRoot:root,nodeId:'test-node',origin:'https://node.example'});
 const bytes=crypto.randomBytes(2*1024*1024),token=crypto.randomBytes(32).toString('hex'),info={totalBytes:bytes.length,sha256:digest(bytes),expires:Date.now()+3600000};
 const previousMask=process.umask(0o077);let result;
 try{result=await publisher.publish({token,bytes,info,clientDeviceId:'phone'});}finally{process.umask(previousMask);}
 if(process.platform!=='win32'){
  assert.equal((await fs.stat(path.join(root,'source-exports'))).mode&0o7777,0o2750);
  assert.equal((await fs.stat(path.join(root,'source-exports',result.id))).mode&0o7777,0o2750);
 }
 assert(result.expiresAt<=Date.now()+900000);
 let allowed=true;
 const serve=createArtifactDownloads({artifactRoot:path.join(root,'source-exports'),nodeId:'test-node',kind:'source',authorizeDevice:async v=>allowed&&v.clientDeviceId==='phone'});
 const server=http.createServer((req,res)=>serve(req,res,result.id));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const address='http://127.0.0.1:'+server.address().port;
 const get=(headers={},method='GET')=>fetch(address,{headers:{Authorization:'Bearer '+token,...headers},method});
 let response=await get();assert.equal(response.status,200);assert.equal(digest(Buffer.from(await response.arrayBuffer())),info.sha256);assert.equal(response.headers.get('cache-control'),'private, no-store');
 response=await get({Range:'bytes=200-899'});assert.equal(response.status,206);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes.subarray(200,900));
 response=await get({Range:'bytes=999999999-'});assert.equal(response.status,416);
 response=await get({},'HEAD');assert.equal(response.status,200);assert.equal(response.headers.get('content-length'),String(bytes.length));
 response=await get({Authorization:'Bearer '+'0'.repeat(64)});assert.equal(response.status,404);
 allowed=false;assert.equal((await get()).status,404);allowed=true;
 const manifestPath=path.join(root,'source-exports',result.id,'manifest.json'),manifest=JSON.parse(await fs.readFile(manifestPath));
 await fs.writeFile(manifestPath,JSON.stringify({...manifest,clientDeviceId:'other'}));assert.equal((await get()).status,404);
 await fs.writeFile(manifestPath,JSON.stringify({...manifest,expiresAt:Date.now()-1}));assert.equal((await get()).status,404);
 const next=await publisher.publish({token:crypto.randomBytes(32).toString('hex'),bytes,info,clientDeviceId:'phone'});
 await assert.rejects(fs.stat(path.dirname(manifestPath)),{code:'ENOENT'});assert(next.id!==result.id);
 await assert.rejects(publisher.publish({token,bytes,info:{...info,sha256:'0'.repeat(64)},clientDeviceId:'phone'}),{code:'E_EXPORT_STORAGE'});
 await fs.writeFile(path.join(root,'source-exports','unknown'),'keep');
 await assert.rejects(publisher.publish({token,bytes,info,clientDeviceId:'phone'}),{code:'E_EXPORT_STORAGE'});assert.equal(await fs.readFile(path.join(root,'source-exports','unknown'),'utf8'),'keep');
});
