'use strict';
// The only permitted semantic overlay is the factory-owned identity in AppScope
// and in the unique default build product, which can override AppScope metadata.
const fs=require('node:fs');const fsp=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');
const fail=code=>Object.assign(new Error(code),{code});
function checkedPatch(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='bundleName,versionCode,versionName'||
     typeof value.bundleName!=='string'||!/^(?:com\.harmonyfactory\.app\.a[a-f0-9]{16}|com\.hespercraft\.generated\.a[a-f0-9]{16}|com\.atomicservice\.[0-9]+)$/.test(value.bundleName)||
     !Number.isSafeInteger(value.versionCode)||value.versionCode<1||value.versionCode>2147483647||
     typeof value.versionName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.versionName))throw fail('E_SANDBOX_IDENTITY');
  return {bundleName:value.bundleName,versionCode:value.versionCode,versionName:value.versionName};
}
function checkedProvenance(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='commit,identityPatch,originalAppScopeSha256,originalBuildProfileSha256,patchedAppScopeSha256,patchedBuildProfileSha256'||
     !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.commit||'')||
     !['originalAppScopeSha256','patchedAppScopeSha256','originalBuildProfileSha256','patchedBuildProfileSha256'].every(k=>/^[a-f0-9]{64}$/.test(value[k]||'')))throw fail('E_SANDBOX_IDENTITY');
  return {commit:value.commit,identityPatch:checkedPatch(value.identityPatch),originalAppScopeSha256:value.originalAppScopeSha256,patchedAppScopeSha256:value.patchedAppScopeSha256,originalBuildProfileSha256:value.originalBuildProfileSha256,patchedBuildProfileSha256:value.patchedBuildProfileSha256};
}
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
function validate(value,depth=0) {
  if(depth>64)throw Error();
  if(typeof value==='number'&&(!Number.isFinite(value)||(Number.isInteger(value)&&!Number.isSafeInteger(value))))throw Error();
  if(value&&typeof value==='object')for(const child of Object.values(value))validate(child,depth+1);
}
async function openDocument(file) {
  const before=await fsp.lstat(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>1024*1024)throw Error();
  const h=await fsp.open(file,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW||0));
  try {
    const st=await h.stat();if(!st.isFile()||st.nlink!==1||st.ino!==before.ino||st.dev!==before.dev||st.size!==before.size)throw Error();
    const original=await h.readFile();if(original.length!==before.size)throw Error();
    const document=require('json5').parse(new TextDecoder('utf-8',{fatal:true}).decode(original));
    validate(document);return {h,st,original,document};
  } catch(error) {await h.close();throw error;}
}
async function writeDocument(item) {
  const patched=Buffer.from(JSON.stringify(item.document,null,2)+'\n');if(patched.length>2*1024*1024)throw Error();
  const after=await item.h.stat();if(after.size!==item.st.size||after.mtimeMs!==item.st.mtimeMs)throw Error();
  await item.h.truncate(0);let written=0;while(written<patched.length){const step=await item.h.write(patched,written,patched.length-written,written);if(!step.bytesWritten)throw Error();written+=step.bytesWritten;}await item.h.sync();
  return patched;
}
async function patchIdentity(projectRoot,commit,rawPatch) {
  const identityPatch=checkedPatch(rawPatch);
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit||''))throw fail('E_SANDBOX_IDENTITY');
  const opened=[];
  try {
    const dir=path.join(projectRoot,'AppScope');const ds=await fsp.lstat(dir);if(ds.isSymbolicLink()||!ds.isDirectory())throw Error();
    const app=await openDocument(path.join(dir,'app.json5'));opened.push(app);
    const profile=await openDocument(path.join(projectRoot,'build-profile.json5'));opened.push(profile);
    if(!object(app.document)||!object(app.document.app)||!object(profile.document)||!object(profile.document.app)||!Array.isArray(profile.document.app.products)||
       profile.document.app.products.some(product=>!object(product)||typeof product.name!=='string'))throw Error();
    const defaults=profile.document.app.products.filter(product=>product.name==='default');if(defaults.length!==1)throw Error();
    Object.assign(app.document.app,identityPatch);Object.assign(defaults[0],identityPatch);
    const patchedApp=await writeDocument(app),patchedProfile=await writeDocument(profile);
    return {commit,identityPatch,originalAppScopeSha256:sha(app.original),patchedAppScopeSha256:sha(patchedApp),originalBuildProfileSha256:sha(profile.original),patchedBuildProfileSha256:sha(patchedProfile)};
  }catch(e){if(e.code==='E_SANDBOX_IDENTITY')throw e;throw fail('E_SANDBOX_IDENTITY');}
  finally {for(const item of opened)await item.h.close();}
}
module.exports={checkedPatch,checkedProvenance,patchIdentity};
