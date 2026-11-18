'use strict';
// Private worker store: only fixed IDs cross the bridge; paths are never supplied by callers.
const fs=require('node:fs'); const fsp=require('node:fs/promises'); const path=require('node:path'); const crypto=require('node:crypto');
const {checkedProvenance}=require('./remote_identity');
const CHUNK=24*1024, LIMIT=8, TTL=3600000;
const fail=code=>Object.assign(new Error(code),{code});
function id(value){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw fail('E_SANDBOX_REQUEST');return value;}
async function rootCheck(root) {
  if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root)throw fail('E_SANDBOX_STORAGE');
  let p=path.parse(root).root;
  for(const part of root.slice(p.length).split(path.sep).filter(Boolean)){p=path.join(p,part);const s=await fsp.lstat(p);if(s.isSymbolicLink()||!s.isDirectory()||(process.platform!=='win32'&&(s.mode&0o022)))throw fail('E_SANDBOX_STORAGE');}
  const s=await fsp.lstat(root);
  if(process.platform!=='win32'&&((s.mode&0o077)||s.uid!==process.getuid()))throw fail('E_SANDBOX_STORAGE');
}
async function gate(root,fn) {
  await rootCheck(root);const lock=path.join(root,'.gate');
  try {await fsp.mkdir(lock,{mode:0o700});}catch{throw fail('E_SANDBOX_BUSY');}
  const token=crypto.randomBytes(32).toString('hex'), marker=path.join(lock,'owner');
  await fsp.writeFile(marker,token,{flag:'wx',mode:0o600});
  try {return await fn();} finally {
    try {const s=await fsp.lstat(marker);if(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size===64&&(await fsp.readFile(marker,'utf8'))===token){await fsp.unlink(marker);await fsp.rmdir(lock);}}catch{}
  }
}
async function openRegular(file,max) {
  const before=await fsp.lstat(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>max)throw fail('E_SANDBOX_STORAGE');
  const h=await fsp.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  const s=await h.stat();
  if(!s.isFile()||s.nlink!==1||s.size!==before.size||s.ino!==before.ino||s.dev!==before.dev){await h.close();throw fail('E_SANDBOX_STORAGE');}
  return {h,s};
}
async function inspect(root,value,verifyHash=true) {
  const dir=path.join(root,id(value));const st=await fsp.lstat(dir);
  if(st.isSymbolicLink()||!st.isDirectory()||(process.platform!=='win32'&&((st.mode&0o077)||st.uid!==process.getuid())))throw fail('E_SANDBOX_STORAGE');
  const names=(await fsp.readdir(dir)).sort();if(names.join(',')!=='artifact.hap,manifest.json')throw fail('E_SANDBOX_STORAGE');
  const m=await openRegular(path.join(dir,'manifest.json'),1024);let meta;
  try {meta=JSON.parse(await m.h.readFile('utf8'));}finally{await m.h.close();}
  if(!meta||!['bytes,created,sha256','bytes,created,provenance,sha256'].includes(Object.keys(meta).sort().join(','))||!Number.isSafeInteger(meta.bytes)||meta.bytes<22||!Number.isSafeInteger(meta.created)||meta.created<0||meta.created>Date.now()+60000||!/^[a-f0-9]{64}$/.test(meta.sha256||''))throw fail('E_SANDBOX_STORAGE');
  if(meta.provenance!==undefined)checkedProvenance(meta.provenance);
  const file=await openRegular(path.join(dir,'artifact.hap'),Number.MAX_SAFE_INTEGER);
  try {
    if(file.s.size!==meta.bytes)throw fail('E_SANDBOX_STORAGE');
    if(verifyHash){const hash=crypto.createHash('sha256');let offset=0;const b=Buffer.alloc(65536);
      while(offset<meta.bytes){const part=await file.h.read(b,0,Math.min(b.length,meta.bytes-offset),offset);if(!part.bytesRead)throw fail('E_SANDBOX_STORAGE');hash.update(b.subarray(0,part.bytesRead));offset+=part.bytesRead;}
      const after=await file.h.stat();if(after.size!==file.s.size||after.mtimeMs!==file.s.mtimeMs||hash.digest('hex')!==meta.sha256)throw fail('E_SANDBOX_STORAGE');}
  }finally{await file.h.close();}
  return {dir,meta};
}
async function cleanup(root, exclude) {
  const entries=await fsp.readdir(root);let count=0,total=0;
  for(const entry of entries){
    if(entry==='.gate')continue;
    if(!/^[a-f0-9]{64}$/.test(entry))throw fail('E_SANDBOX_STORAGE');
    if(entry===exclude)continue;
    const item=await inspect(root,entry,false);
    if(Date.now()-item.meta.created>=TTL){await inspect(root,entry);await fsp.rm(item.dir,{recursive:true,force:false});continue;}
    count++;total+=item.meta.bytes;
  }
  if(count>LIMIT||!Number.isSafeInteger(total))throw fail('E_SANDBOX_CAPACITY');
  return {count,total};
}
async function retainedBuild(root, build) {
  return gate(root,async()=>{
    const usage=await cleanup(root);if(usage.count>=LIMIT)throw fail('E_SANDBOX_CAPACITY');
    const artifactId=crypto.randomBytes(32).toString('hex');let dir=path.join(root,artifactId);
    await fsp.mkdir(dir,{mode:0o700});
    try {
      const result=await build(dir), a=result?.artifacts?.[0];
      if(!result?.built||result.installed!==false||!Array.isArray(result.artifacts)||result.artifacts.length!==1||a?.name!=='entry-default-unsigned.hap'||!Number.isSafeInteger(a.bytes)||a.bytes<22||!/^[a-f0-9]{64}$/.test(a.sha256||''))throw fail('E_SANDBOX_OUTPUT');
      const source=path.resolve(result.artifactPath||'');
      if(path.dirname(path.dirname(source))!==dir||path.basename(source)!=='entry-default-unsigned.hap'||!/^build-[A-Za-z0-9]+$/.test(path.basename(path.dirname(source))))throw fail('E_SANDBOX_OUTPUT');
      const before=await fsp.lstat(source);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==a.bytes)throw fail('E_SANDBOX_OUTPUT');
      await fsp.rename(source,path.join(dir,'artifact.hap'));await fsp.rmdir(path.dirname(source));
      const provenance=result.provenance===undefined?undefined:checkedProvenance(result.provenance);
      if(provenance&&provenance.commit!==result.commit)throw fail('E_SANDBOX_IDENTITY');
      await fsp.writeFile(path.join(dir,'manifest.json'),JSON.stringify({bytes:a.bytes,sha256:a.sha256,created:Date.now(),...(provenance?{provenance}:{})}),{flag:'wx',mode:0o600});
      await inspect(root,artifactId);
      const {artifactPath,...safe}=result;dir=undefined;return {...safe,artifactId};
    }finally{if(dir)await fsp.rm(dir,{recursive:true,force:true}).catch(()=>{});}
  });
}
async function read(root,{artifactId,offset,length}) {
  id(artifactId);
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<1||length>CHUNK)throw fail('E_SANDBOX_REQUEST');
  return gate(root,async()=>{
    const first=await inspect(root,artifactId,false);
    if(Date.now()-first.meta.created>=TTL){await cleanup(root);throw fail('E_SANDBOX_EXPIRED');}
    await cleanup(root);const {dir,meta}=await inspect(root,artifactId,false);
    if(offset+length>meta.bytes)throw fail('E_SANDBOX_REQUEST');
    const {h}=await openRegular(path.join(dir,'artifact.hap'),Number.MAX_SAFE_INTEGER);
    try {const b=Buffer.alloc(length);let done=0;while(done<length){const v=await h.read(b,done,length-done,offset+done);if(!v.bytesRead)throw fail('E_SANDBOX_STORAGE');done+=v.bytesRead;}return {offset,data:b.toString('base64')};}finally{await h.close();}
  });
}
// The gate remains held through the final hash and output frame. No project code
// runs here; a disconnected consumer causes write() to reject and releases it.
async function stream(root,artifactId,write) {
  id(artifactId);
  if(typeof write!=='function')throw fail('E_SANDBOX_REQUEST');
  return gate(root,async()=>{
    const first=await inspect(root,artifactId,false);
    if(Date.now()-first.meta.created>=TTL){await cleanup(root);throw fail('E_SANDBOX_EXPIRED');}
    await cleanup(root);
    const {dir,meta}=await inspect(root,artifactId,false);
    const {h,s}=await openRegular(path.join(dir,'artifact.hap'),Number.MAX_SAFE_INTEGER);
    try {
      await write({type:'header',bytes:meta.bytes,sha256:meta.sha256,...(meta.provenance?{provenance:meta.provenance}:{})});
      const hash=crypto.createHash('sha256');let offset=0;
      while(offset<meta.bytes){
        const b=Buffer.alloc(Math.min(CHUNK,meta.bytes-offset));let got=0;
        while(got<b.length){const part=await h.read(b,got,b.length-got,offset+got);if(!part.bytesRead)throw fail('E_SANDBOX_STORAGE');got+=part.bytesRead;}
        hash.update(b);await write({type:'chunk',offset,data:b.toString('base64')});offset+=got;
      }
      const after=await h.stat();const digest=hash.digest('hex');
      if(after.size!==s.size||after.mtimeMs!==s.mtimeMs||digest!==meta.sha256)throw fail('E_SANDBOX_STORAGE');
      await write({type:'done',bytes:meta.bytes,sha256:digest});
    }finally{await h.close();}
  });
}
async function remove(root,value){id(value);return gate(root,async()=>{await cleanup(root,value);const item=await inspect(root,value);await fsp.rm(item.dir,{recursive:true,force:false});return {deleted:true};});}
module.exports={retainedBuild,read,stream,remove};
