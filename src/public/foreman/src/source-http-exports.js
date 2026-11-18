'use strict';
// Short-lived, device-bound ZIP capabilities use the existing HTTPS front door.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const storage=require('./source-export-storage');
const fail=()=>Object.assign(Error('源码下载副本未能准备，请重试。'),{code:'E_EXPORT_STORAGE'});
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
async function directories(target){let cursor=path.parse(target).root;for(const part of target.slice(cursor.length).split(path.sep).filter(Boolean)){cursor=path.join(cursor,part);const st=await fs.lstat(cursor);if(!st.isDirectory()||st.isSymbolicLink())throw fail();}}
class SourceHttpExports {
 constructor(config){
  const u=new URL(config.origin);
  if(u.protocol!=='https:'||u.origin!==config.origin||u.username||u.password||u.pathname!=='/'||!path.isAbsolute(config.artifactRoot)||path.resolve(config.artifactRoot)!==config.artifactRoot||!config.nodeId)throw fail();
  this.config=config;this.root=path.join(config.artifactRoot,'source-exports');this.tail=Promise.resolve();
 }
 async sharedDirectory(target,gid){
  await directories(target);const st=await fs.lstat(target);
  if(process.platform!=='win32'){
   if(st.uid!==process.getuid()||st.gid!==gid||(st.mode&0o027)!==0)throw fail();
   // mkdir's requested group bits are masked by service umask 0077.
   await fs.chmod(target,0o2750);
  }
 }
 publish(input){const work=this.tail.then(()=>this.write(input));this.tail=work.catch(()=>{});return work;}
 async write({token,bytes,info,clientDeviceId}){
  if(!hex(token)||!Buffer.isBuffer(bytes)||bytes.length!==info.totalBytes||bytes.length>storage.ZIP_MAX||crypto.createHash('sha256').update(bytes).digest('hex')!==info.sha256||!hex(info.sha256)||!/^[A-Za-z0-9_-]{1,128}$/.test(clientDeviceId))throw fail();
  await directories(this.config.artifactRoot);
  await fs.mkdir(this.root,{mode:0o2750}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const parent=await fs.lstat(this.config.artifactRoot);await this.sharedDirectory(this.root,parent.gid);
  const rootStat=await fs.lstat(this.root);if(process.platform!=='win32'&&(rootStat.mode&0o027)!==0)throw fail();
  // A process-wide lock also excludes a second service instance. Unknown data is never removed.
  const lock=await storage.acquire(this.root);
  let dir,created=false;
  try{
   let count=0,total=0;
   for(const name of await fs.readdir(this.root)){
    if(name==='.source-export-gate.json')continue;
    if(!hex(name))throw fail();
    const folder=path.join(this.root,name);await directories(folder);
    const names=(await fs.readdir(folder)).sort();if(names.join(',')!=='manifest.json,payload.zip')throw fail();
    const mf=await storage.regular(path.join(folder,'manifest.json'),16384),m=JSON.parse(mf.bytes);
    if(Object.keys(m).sort().join(',')!=='bytes,clientDeviceId,expiresAt,id,nodeId,sha256,tokenSha256,version'||!/^[A-Za-z0-9_-]{1,128}$/.test(m.clientDeviceId)||m.version!==2||m.nodeId!==this.config.nodeId||m.id!==name||!hex(m.sha256)||!hex(m.tokenSha256)||!Number.isSafeInteger(m.expiresAt)||!Number.isSafeInteger(m.bytes)||m.bytes<1||m.bytes>storage.ZIP_MAX)throw fail();
    await this.sharedDirectory(folder,parent.gid);
    const zip=await fs.lstat(path.join(folder,'payload.zip'));if(!zip.isFile()||zip.isSymbolicLink()||zip.nlink!==1||zip.size!==m.bytes)throw fail();
    if(m.expiresAt<=Date.now()){
     if(!await storage.removeOwn(path.join(folder,'payload.zip'),zip)||!await storage.removeOwn(path.join(folder,'manifest.json'),mf.stat))throw fail();
     await fs.rmdir(folder);
    }else{count++;total+=m.bytes;}
   }
   if(count>=16||total+bytes.length>160*1024*1024)throw Object.assign(fail(),{code:'E_EXPORT_LIMIT'});
   const id=crypto.createHash('sha256').update(token).digest('hex'),expiresAt=Math.min(info.expires,Date.now()+15*60*1000);
   dir=path.join(this.root,id);await fs.mkdir(dir,{mode:0o2750});created=true;await this.sharedDirectory(dir,parent.gid);
   const manifest={version:2,clientDeviceId,id,nodeId:this.config.nodeId,sha256:info.sha256,bytes:bytes.length,expiresAt,tokenSha256:crypto.createHash('sha256').update(token).digest('hex')};
   for(const [name,body]of [['payload.zip',bytes],['manifest.json',Buffer.from(JSON.stringify(manifest))]]){
    const h=await fs.open(path.join(dir,name),'wx',0o640);try{await h.writeFile(body);await h.chmod(0o640);await h.sync();}finally{await h.close();}
   }
   return {url:this.config.origin+'/console/api/v1/packages/source/'+id+'/content',id,expiresAt};
  }catch(e){
   if(created){await storage.removeOwn(path.join(dir,'payload.zip'));await storage.removeOwn(path.join(dir,'manifest.json'));await fs.rmdir(dir).catch(()=>{});}
   if(e.code?.startsWith('E_'))throw e;throw fail();
  }finally{await storage.release(lock);}
 }
}
module.exports={SourceHttpExports};
