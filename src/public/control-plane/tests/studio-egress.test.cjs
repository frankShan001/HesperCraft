'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net'),os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {policy,publicAddress,startEgress,unixFetch}=require('../src/studio-egress.cjs');
test('egress is constrained by the trusted profile and public DNS, not an AI-selected URL',()=>{
 const allow=policy({toolId:'codebuddy'});assert(allow(new URL('https://api.codebuddy.cn/v1')));assert.equal(allow(new URL('https://api.codebuddy.cn.evil.test')),false);
 assert.equal(allow(new URL('http://api.codebuddy.cn')),false);assert.equal(allow(new URL('https://user:password@api.codebuddy.cn')),false);assert.equal(allow(new URL('https://api.codebuddy.cn:9443')),false);
 for(const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','172.16.0.1','192.168.1.1','::1','::ffff:127.0.0.1','fe80::1'])assert.equal(publicAddress(ip),false);
 assert(publicAddress('8.8.8.8'));
});
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
function socket(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-proxy-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return process.platform==='win32'?'\\\\.\\pipe\\studio-'+Math.random().toString(16).slice(2):path.join(root,'proxy.sock');}
test('a configured local model endpoint does not grant another local management port',async t=>{
 const target=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end('{"ok":true}');});await listen(target);t.after(()=>{target.closeAllConnections();target.close();});
 const endpoint='http://127.0.0.1:'+target.address().port,s=socket(t),proxy=await startEgress(s,{toolId:'codebuddy',endpoint});t.after(()=>proxy.close());
 function request(url){return new Promise((resolve,reject)=>{const r=http.request({socketPath:s,path:url},res=>{let text='';res.on('data',b=>text+=b);res.on('end',()=>resolve({status:res.statusCode,text}));});r.on('error',reject);r.end();});}
 assert.equal((await request(endpoint+'/v1')).status,200);assert.equal((await request('http://127.0.0.1:9443/admin')).status,403);
});
test('an official hostname resolving to a private address is denied before connecting',async t=>{
 let connections=0;const s=socket(t),proxy=await startEgress(s,{toolId:'codebuddy'},{lookup:async()=>[{address:'127.0.0.1',family:4}],connect:()=>{connections++;throw Error();}});t.after(()=>proxy.close());
 const response=await new Promise((resolve,reject)=>{const c=net.connect(s,()=>c.write('CONNECT api.codebuddy.cn:443 HTTP/1.1\r\nHost: api.codebuddy.cn\r\n\r\n'));let text='';c.on('data',b=>text+=b);c.on('end',()=>resolve(text));c.on('error',reject);});
 assert.match(response,/403/);assert.equal(connections,0);
});
test('CodeArts Unix transport preserves JSON and streaming event bytes without exposing a host TCP port',async t=>{
 const s=socket(t),server=http.createServer((req,res)=>{if(req.url==='/event'){res.setHeader('content-type','text/event-stream');res.end('data: {"text":"工作室"}\n\n');}else {res.setHeader('content-type','application/json');res.end('{"healthy":true}');}});
 await new Promise(resolve=>server.listen(s,resolve));t.after(()=>{server.closeAllConnections();server.close();});const fetch=unixFetch(s);
 assert.equal((await(await fetch('http://studio.internal/global/health')).json()).healthy,true);assert.match(await(await fetch('http://studio.internal/event')).text(),/工作室/);
});
