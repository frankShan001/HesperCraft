'use strict';
// The container has no network interface other than loopback. Its HTTP proxy
// reaches this per-execution Unix socket; only root-selected destinations pass.
const http=require('node:http'),net=require('node:net'),dns=require('node:dns/promises');
const {Readable}=require('node:stream');
function publicAddress(address){
  if(net.isIPv4(address)){const [a,b]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&[0,168].includes(b)||a===100&&b>=64&&b<=127||a===198&&[18,19].includes(b));}
  if(net.isIPv6(address)){const a=address.toLowerCase();return !a.startsWith('::')&&!/^(?:f[cd]|fe[89ab])/.test(a);}
  return false;
}
function policy(profile,extra=[]){
  const suffixes=({codebuddy:['codebuddy.cn','codebuddy.ai','tencent.com'],codearts:['myhuaweicloud.com','huaweicloud.com'],qwen:['dashscope.aliyuncs.com'],gemini:['googleapis.com']})[profile.toolId]||[];
  const endpoint=profile.endpoint?new URL(profile.endpoint):null;
  return u=>{
    if(u.username||u.password||u.hash)return false;
    if(endpoint&&u.protocol===endpoint.protocol&&u.hostname===endpoint.hostname&&(u.port||({https:'443',http:'80'})[u.protocol.slice(0,-1)])===(endpoint.port||({https:'443',http:'80'})[endpoint.protocol.slice(0,-1)]))return {privateEndpoint:true};
    if(u.protocol!=='https:'||u.port&&u.port!=='443')return false;
    const host=u.hostname.toLowerCase();return suffixes.some(s=>host===s||host.endsWith('.'+s))||extra.includes(host)?{privateEndpoint:false}:false;
  };
}
async function startEgress(socketPath,profile,{extraHosts=[],lookup=dns.lookup,connect=net.connect,maxConnections=16,onDenied=()=>{}}={}){
  const allowed=policy(profile,extraHosts),sockets=new Set();let active=0;
  const endpoint=profile.endpoint?new URL(profile.endpoint):null;
  const resolveAlias=u=>{if(u.hostname!=='studio-model.internal')return u;
    if(!endpoint||endpoint.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname)||u.protocol!==endpoint.protocol||(u.port||'80')!==(endpoint.port||'80')||u.username||u.password)throw Error('E_STUDIO_NETWORK_DENIED');
    const mapped=new URL(endpoint);mapped.pathname=u.pathname;mapped.search=u.search;return mapped;};
  const denied=u=>{onDenied({host:u.hostname,port:u.port||'443',protocol:u.protocol});throw Error('E_STUDIO_NETWORK_DENIED');};
  const target=async u=>{const grant=allowed(u);if(!grant)return denied(u);
    const addresses=await lookup(u.hostname,{all:true});if(active>=maxConnections||!addresses.length||!grant.privateEndpoint&&addresses.some(v=>!publicAddress(v.address)))return denied(u);return addresses[0];};
  const server=http.createServer({maxHeaderSize:16384},async(req,res)=>{
    let upstream;
    try{if(active>=maxConnections)throw Error();const u=resolveAlias(new URL(req.url));if(u.protocol!=='http:')return denied(u);const grant=allowed(u);if(!grant?.privateEndpoint)return denied(u);const address=await target(u);active++;
      const headers={...req.headers,host:u.host};delete headers['proxy-authorization'];delete headers['proxy-connection'];
      upstream=http.request({host:address.address,family:address.family,port:u.port||80,path:u.pathname+u.search,method:req.method,headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
      upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});upstream.on('close',()=>{active--;});req.pipe(upstream);
    }catch{res.writeHead(403);res.end('E_STUDIO_NETWORK_DENIED');}
  });
  server.maxConnections=64;
  server.on('connect',async(req,client,head)=>{
    let upstream,admitted=false;
    try{if(active>=maxConnections)throw Error();let u=new URL('https://'+req.url);if(u.pathname!=='/'||u.search)throw Error();if(u.hostname==='studio-model.internal')u=resolveAlias(new URL('http://'+req.url));const address=await target(u);active++;admitted=true;
      upstream=connect({host:address.address,family:address.family,port:Number(u.port||443)});sockets.add(upstream);sockets.add(client);
      upstream.on('connect',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream);upstream.pipe(client);});
      upstream.on('error',()=>client.destroy());client.on('error',()=>upstream.destroy());
      upstream.setTimeout(600000,()=>upstream.destroy());client.on('close',()=>upstream.destroy());
      upstream.on('close',()=>{if(admitted){active--;admitted=false;}sockets.delete(upstream);sockets.delete(client);client.destroy();});
    }catch{if(admitted)active--;client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');}
  });
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
  return {close(){for(const s of sockets)s.destroy();server.close();}};
}
function unixFetch(socketPath){return async(url,options={})=>new Promise((resolve,reject)=>{
  const u=new URL(url),headers=Object.fromEntries(new Headers(options.headers||{}));
  const req=http.request({socketPath,path:u.pathname+u.search,method:options.method||'GET',headers},res=>{
    const out=new Headers();for(const [key,value]of Object.entries(res.headers))if(value!==undefined)out.set(key,Array.isArray(value)?value.join(', '):String(value));
    resolve(new Response([204,205,304].includes(res.statusCode)?null:Readable.toWeb(res),{status:res.statusCode,headers:out}));
  });
  const abort=()=>req.destroy(Error('E_STUDIO_ABORT'));options.signal?.addEventListener('abort',abort,{once:true});req.on('close',()=>options.signal?.removeEventListener('abort',abort));req.on('error',reject);if(options.signal?.aborted)return abort();req.end(options.body);
});}
module.exports={startEgress,publicAddress,policy,unixFetch};
