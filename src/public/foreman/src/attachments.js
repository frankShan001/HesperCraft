'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const fail=()=>Object.assign(new Error('图片附件无效或不可用。'),{code:'E_ATTACHMENT'});
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const validId=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const signature=(b,m)=>m==='image/png'&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||m==='image/jpeg'&&b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255||m==='image/webp'&&b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP';
class Attachments {
 constructor(directory){this.root=path.join(directory,'attachments');fs.mkdirSync(this.root,{recursive:true,mode:0o700});const s=fs.lstatSync(this.root);if(!s.isDirectory()||s.isSymbolicLink())throw fail();this.pending=new Map();}
 scoped(req,id){if(!validId(id))throw fail();const dir=path.join(this.root,id);try{const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink())throw 0;const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));if(meta.ownerId!==req.ownerId||meta.deviceId!==req.deviceId||meta.id!==id)throw 0;return {dir,meta};}catch{throw fail();}}
 resolve(req,ids){if(!Array.isArray(ids)||ids.length>3||new Set(ids).size!==ids.length)throw fail();return ids.map(id=>{const {dir,meta}=this.scoped(req,id);const p=path.join(dir,'image');const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.size!==meta.bytes)throw fail();const b=fs.readFileSync(p);if(hash(b)!==meta.sha256||!signature(b,meta.mimeType))throw fail();return {id,mimeType:meta.mimeType,bytes:meta.bytes,sha256:meta.sha256};});}
 images(req,items){return this.resolve(req,items.map(x=>x.id)).map((x,i)=>{if(JSON.stringify(x)!==JSON.stringify(items[i]))throw fail();return {path:path.join(this.root,x.id,'image'),mimeType:x.mimeType,sha256:x.sha256,bytes:x.bytes};});}
 handle(req){const a=req.args||{},now=Date.now();for(const [id,p] of this.pending)if(now-p.at>3600000)this.pending.delete(id);
 if(req.op==='attachments.begin'){if(!['image/png','image/jpeg','image/webp'].includes(a.mimeType)||!Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>2097152||!/^[a-f0-9]{64}$/.test(a.sha256||'')||this.pending.size>=12)throw fail();const id=crypto.randomBytes(16).toString('hex');this.pending.set(id,{...a,ownerId:req.ownerId,deviceId:req.deviceId,at:now,chunks:[],offset:0});return {uploadId:id};}
 if(req.op==='attachments.get'){const {dir,meta}=this.scoped(req,a.id);if(!Number.isSafeInteger(a.offset)||a.offset<0||a.offset>meta.bytes)throw fail();const file=path.join(dir,'image'),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size!==meta.bytes)throw fail();const b=fs.readFileSync(file);if(b.length!==meta.bytes||hash(b)!==meta.sha256)throw fail();const chunk=b.subarray(a.offset,a.offset+6144);return {contentBase64:chunk.toString('base64'),nextOffset:a.offset+chunk.length,bytes:meta.bytes};}
 const p=this.pending.get(a.uploadId);if(!p||p.ownerId!==req.ownerId||p.deviceId!==req.deviceId)throw fail();
 if(req.op==='attachments.drop'){this.pending.delete(a.uploadId);return {};}
 if(req.op==='attachments.put'){if(a.offset!==p.offset||typeof a.contentBase64!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(a.contentBase64))throw fail();const b=Buffer.from(a.contentBase64,'base64');if(!b.length||b.length>6144||p.offset+b.length>p.bytes)throw fail();p.chunks.push(b);p.offset+=b.length;p.at=now;return {nextOffset:p.offset};}
 if(req.op==='attachments.commit'){const b=Buffer.concat(p.chunks);if(b.length!==p.bytes||hash(b)!==p.sha256||!signature(b,p.mimeType))throw fail();const id=crypto.randomBytes(16).toString('hex'),dir=path.join(this.root,id),meta={id,ownerId:p.ownerId,deviceId:p.deviceId,mimeType:p.mimeType,bytes:p.bytes,sha256:p.sha256};fs.mkdirSync(dir,{mode:0o700});try{fs.writeFileSync(path.join(dir,'image'),b,{mode:0o600,flag:'wx'});fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify(meta),{mode:0o600,flag:'wx'});}catch(e){fs.rmSync(dir,{recursive:true,force:true});throw e;}this.pending.delete(a.uploadId);return {attachment:{id,mimeType:p.mimeType,bytes:p.bytes,sha256:p.sha256}};}
 throw fail();}
}
module.exports={Attachments};
