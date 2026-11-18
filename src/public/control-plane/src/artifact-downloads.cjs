'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hex=/^[a-f0-9]{64}$/;
function close(fd){if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
function missing(res){res.writeHead(404,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end();}
function regular(file,max){const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||!Number.isSafeInteger(before.size)||before.size<1||before.size>max||(process.platform!=='win32'&&(before.mode&0o027)!==0))throw Error();const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.dev!==before.dev||s.ino!==before.ino||s.size!==before.size)throw Error();return {fd,stat:s};}catch(e){close(fd);throw e;}}
function directory(file){const st=fs.lstatSync(file);if(!st.isDirectory()||st.isSymbolicLink()||(process.platform!=='win32'&&(st.mode&0o027)!==0))throw Error();return st;}
function range(value,size){const m=/^bytes=(\d*)-(\d*)$/.exec(value);if(!m||(!m[1]&&!m[2]))return null;let start,end;if(!m[1]){const n=Number(m[2]);if(!Number.isSafeInteger(n)||n<1)return null;start=Math.max(0,size-n);end=size-1;}else{start=Number(m[1]);end=m[2]?Number(m[2]):size-1;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||end<start)return null;end=Math.min(end,size-1);}return {start,end};}
function createArtifactDownloads({artifactRoot,nodeId,authorizeDevice,kind='package'}){
 if(typeof artifactRoot!=='string'||!path.isAbsolute(artifactRoot)||path.resolve(artifactRoot)!==artifactRoot||typeof nodeId!=='string'||!nodeId)throw Error('Invalid artifact download configuration');
 if(!['package','source'].includes(kind))throw Error('Invalid artifact kind');
 const payloadName=kind==='source'?'payload.zip':'payload.hap';
 let active=0;
 return async function serve(req,res,id){
  if(!hex.test(id)||!['GET','HEAD'].includes(req.method))return missing(res);
  const bearer=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'');if(!bearer)return missing(res);
  if(active>=16){res.writeHead(503,{'Retry-After':'2','Cache-Control':'no-store'});return res.end();}
  let manifestFile,payload;
  try{
   // Each path component is checked before opening; neither requests nor manifests choose filenames.
   let cursor=path.parse(artifactRoot).root;for(const part of artifactRoot.slice(cursor.length).split(path.sep).filter(Boolean)){cursor=path.join(cursor,part);const st=fs.lstatSync(cursor);if(!st.isDirectory()||st.isSymbolicLink())throw Error();}
   directory(artifactRoot);const dir=path.join(artifactRoot,id);directory(dir);
   manifestFile=regular(path.join(dir,'manifest.json'),16384);const raw=fs.readFileSync(manifestFile.fd,'utf8'),m=JSON.parse(raw);close(manifestFile.fd);manifestFile=null;
   if(!m||Array.isArray(m)||Object.keys(m).sort().join(',')!==(m.version===2?'bytes,clientDeviceId,expiresAt,id,nodeId,sha256,tokenSha256,version':'bytes,expiresAt,id,nodeId,sha256,tokenSha256,version')||![1,2].includes(m.version)||m.id!==id||m.nodeId!==nodeId||!hex.test(m.sha256||'')||!hex.test(m.tokenSha256||'')||!Number.isSafeInteger(m.bytes)||m.bytes<1||!Number.isSafeInteger(m.expiresAt)||m.expiresAt<=Date.now()||m.expiresAt>Date.now()+7*24*60*60*1000)throw Error();
   if(kind==='source'&&(m.version!==2||m.bytes>10*1024*1024))throw Error();
   if(m.version===2&&(!authorizeDevice||typeof m.clientDeviceId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(m.clientDeviceId)))throw Error();
   const supplied=crypto.createHash('sha256').update(bearer[1],'utf8').digest();if(!crypto.timingSafeEqual(supplied,Buffer.from(m.tokenSha256,'hex')))throw Error();
   if(authorizeDevice&&!await authorizeDevice({clientDeviceId:m.clientDeviceId||'legacy'}))throw Error();
   payload=regular(path.join(dir,payloadName),kind==='source'?10*1024*1024:Number.MAX_SAFE_INTEGER);if(payload.stat.size!==m.bytes)throw Error();
   const etag='"'+m.sha256+'"',headers={'Content-Type':'application/octet-stream','Accept-Ranges':'bytes','ETag':etag,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
   let selected=null;if(req.headers.range&&(!req.headers['if-range']||req.headers['if-range']===etag)){selected=range(req.headers.range,m.bytes);if(!selected){close(payload.fd);payload=null;res.writeHead(416,{...headers,'Content-Range':'bytes */'+m.bytes,'Content-Length':'0'});return res.end();}}
   const start=selected?selected.start:0,end=selected?selected.end:m.bytes-1;headers['Content-Length']=String(end-start+1);if(selected)headers['Content-Range']=`bytes ${start}-${end}/${m.bytes}`;
   if(req.method==='HEAD'){close(payload.fd);payload=null;res.writeHead(selected?206:200,headers);return res.end();}
   const stream=fs.createReadStream(null,{fd:payload.fd,autoClose:true,start,end});payload=null;active++;let done=false,checking=false;const recheck=authorizeDevice?setInterval(async()=>{if(done||checking)return;checking=true;try{if(!await authorizeDevice({clientDeviceId:m.clientDeviceId||'legacy'}))throw Error();}catch{stream.destroy();res.destroy();}finally{checking=false;}},5000):null;recheck?.unref();const release=()=>{if(!done){done=true;if(recheck)clearInterval(recheck);active--;}};
   stream.once('error',()=>{release();res.destroy();});stream.once('close',release);res.once('close',()=>stream.destroy());res.writeHead(selected?206:200,headers);stream.pipe(res);
  }catch{close(manifestFile?.fd);close(payload?.fd);if(!res.headersSent)return missing(res);res.destroy();}
 };
}
module.exports={createArtifactDownloads};
