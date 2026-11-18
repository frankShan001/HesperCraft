'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const entryKeys=new Set(['id','name','summary','repository','commit','subPath','license','permissions','review','descriptor','category','developer','iconDataUri','versionCode','versionName','changelog','publishedAt','updatedAt','versionHistory']);
function checkFeed(metadata){
 const entries=require('../../catalog/src').checkedCenter(metadata);
 assert(entries.every(e=>e.review.status==='passed'),'E_REGISTRY_UNAPPROVED');
 assert(Object.keys(metadata).every(k=>['version','revision','updatedAt','entries'].includes(k)),'E_REGISTRY_PRIVATE_DATA');
 for(const item of metadata.entries){
  assert(Object.keys(item).every(k=>entryKeys.has(k)),'E_REGISTRY_PRIVATE_DATA');
  assert(Object.keys(item.review).every(k=>['status','commit','summary'].includes(k)),'E_REGISTRY_PRIVATE_DATA');
  if(item.developer!==undefined)assert(item.developer&&typeof item.developer==='object'&&!Array.isArray(item.developer)&&Object.keys(item.developer).every(k=>['id','name','url'].includes(k)),'E_REGISTRY_PRIVATE_DATA');
  if(item.versionName!==undefined)assert(typeof item.versionName==='string'&&item.versionName.length<=100,'E_REGISTRY_CONTENT');
  if(item.versionCode!==undefined)assert(Number.isSafeInteger(item.versionCode)&&item.versionCode>=0,'E_REGISTRY_CONTENT');
  if(item.changelog!==undefined)assert(typeof item.changelog==='string'&&item.changelog.length<=1000,'E_REGISTRY_CONTENT');
  if(item.versionHistory!==undefined)assert(Array.isArray(item.versionHistory)&&item.versionHistory.length<=30&&item.versionHistory.every(v=>v&&Object.keys(v).every(k=>['name','date','notes'].includes(k))),'E_REGISTRY_PRIVATE_DATA');
  if(item.descriptor)assert(Object.keys(item.descriptor).every(k=>['schemaVersion','id','name','summary','version','source','license','compatibility','permissions','assets','readme','changelog','developer','details'].includes(k)),'E_REGISTRY_PRIVATE_DATA');
 }
}
function checkContent(root,files){
 const allowed=new Set(files),start=path.join(root,'apps/content');
 function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,e.name),relative=path.relative(root,file).split(path.sep).join('/'),st=fs.lstatSync(file);
  assert(!st.isSymbolicLink(),'E_REGISTRY_LAYOUT');
  if(st.isDirectory()){assert(files.some(f=>f.startsWith(relative+'/')),'E_REGISTRY_UNLISTED');walk(file);continue;}
  assert(st.isFile()&&st.nlink===1&&allowed.has(relative),'E_REGISTRY_UNLISTED');
  const ext=path.extname(file);assert(['.json','.png'].includes(ext)&&st.size<=4*1024*1024,'E_REGISTRY_CONTENT');
  const bytes=fs.readFileSync(file);
  if(ext==='.json'){const value=JSON.parse(bytes);assert(value&&typeof value==='object'&&!Array.isArray(value),'E_REGISTRY_CONTENT');}
  else assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),'E_REGISTRY_CONTENT');
 }}
 assert(!fs.lstatSync(start).isSymbolicLink(),'E_REGISTRY_LAYOUT');walk(start);
}
function checkReports(directory){
 function walk(dir,depth=0){assert(depth<=8,'E_REGISTRY_LAYOUT');for(const item of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,item.name),st=fs.lstatSync(file);assert(!st.isSymbolicLink(),'E_REGISTRY_LAYOUT');
  if(st.isDirectory()){walk(file,depth+1);continue;}
  assert(st.isFile()&&st.nlink===1&&['.json','.md','.png','.jpg','.jpeg','.txt','.log'].includes(path.extname(file).toLowerCase())&&st.size<=32*1024*1024,'E_REGISTRY_LAYOUT');
  if(file.endsWith('.json'))JSON.parse(fs.readFileSync(file,'utf8'));
 }}walk(directory);
}
function archivedEvidence(root,file){
 const docsRoot=path.join(root,'docs')+path.sep;
 if(file.startsWith(docsRoot)){
  const rel=path.relative(path.join(root,'docs'),file);
  for(const sub of ['docs-history','docs-merged-20261118']){
   const archivedDoc=path.join(root,'local/archive',sub,rel);
   if(fs.existsSync(archivedDoc)){
    const st=fs.lstatSync(archivedDoc);if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1)return true;
   }
  }
 }
 const record=path.join(root,'local/generated/courier-cleanup-20261110/retired-releases.json');if(!fs.existsSync(record))return false;
 const allowed=path.join(root,'local/releases/courier')+path.sep;if(!file.startsWith(allowed))return false;
 for(const item of JSON.parse(fs.readFileSync(record,'utf8'))){
  const from=path.resolve(item.from),to=path.resolve(item.to);if(!from.startsWith(allowed)||!to.startsWith(path.join(root,'local/backups')+path.sep)||file!==from&&!file.startsWith(from+path.sep))continue;
  const candidate=path.join(to,path.relative(from,file));if(!fs.existsSync(candidate))continue;
  const st=fs.lstatSync(candidate);if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1)return true;
 }return false;
}
module.exports={checkFeed,checkContent,checkReports,archivedEvidence};
