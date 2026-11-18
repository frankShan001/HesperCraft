'use strict';
// Private, bounded artifact receiver. The injected bridge must implement
// buildRetained(project), readArtifact({artifactId,offset,length}), deleteArtifact(id).
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {checkedPatch,checkedProvenance}=require('../../catalog/src/remote_identity');
const CHUNK = 24 * 1024;
const fail = code => Object.assign(new Error(code), {code});

async function checkedRoot(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || path.resolve(value) !== value) throw fail('E_EXTERNAL_STORAGE');
  let current = path.parse(value).root;
  for (const part of value.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const st = await fsp.lstat(current);
    if (st.isSymbolicLink() || !st.isDirectory()) throw fail('E_EXTERNAL_STORAGE');
  }
  const st = await fsp.lstat(value);
  if (process.platform !== 'win32' && ((st.mode & 0o077) || st.uid !== process.getuid())) throw fail('E_EXTERNAL_STORAGE');
  return value;
}
function checkedBuild(result, project) {
  const a = result?.artifacts?.[0];
  if (!result || result.commit !== project.commit || result.built !== true || result.installed !== false ||
      !/^[a-f0-9]{64}$/.test(result.artifactId || '') || !Array.isArray(result.artifacts) || result.artifacts.length !== 1 ||
      a?.name !== 'entry-default-unsigned.hap' || !Number.isSafeInteger(a.bytes) || a.bytes < 22 ||
      !/^[a-f0-9]{64}$/.test(a.sha256 || '')) throw fail('E_EXTERNAL_ARTIFACT');
  return a;
}
async function reserve(privateRoot,taskId) {
  const lock=path.join(privateRoot,'.admission-lock');
  try {await fsp.mkdir(lock,{mode:0o700});} catch {throw fail('E_EXTERNAL_STORAGE_BUSY');}
  let dir;
  try {
    const names=await fsp.readdir(privateRoot);
    if(names.some(name=>name!=='.admission-lock'&&!/^external-[A-Za-z0-9_-]+$/.test(name))) throw fail('E_EXTERNAL_STORAGE');
    if(names.length-1>=8) throw fail('E_EXTERNAL_STORAGE_LIMIT');
    // Each retained slot reserves the full 64 MiB maximum, limiting eight slots to 512 MiB.
    for(const name of names.filter(name=>name!=='.admission-lock')) {
      const folder=path.join(privateRoot,name), st=await fsp.lstat(folder);
      if(!st.isDirectory()||st.isSymbolicLink())throw fail('E_EXTERNAL_STORAGE');
      const files=await fsp.readdir(folder);
      if(files.some(x=>!['owner.json','entry-default-unsigned.hap'].includes(x))||!files.includes('owner.json'))throw fail('E_EXTERNAL_STORAGE');
      const markerFile=path.join(folder,'owner.json'), ms=await fsp.lstat(markerFile);
      if(!ms.isFile()||ms.isSymbolicLink()||ms.nlink!==1||ms.size>1024)throw fail('E_EXTERNAL_STORAGE');
      let marker;try {marker=JSON.parse(await fsp.readFile(markerFile,'utf8'));}catch{throw fail('E_EXTERNAL_STORAGE');}
      if(!validMarker(marker))throw fail('E_EXTERNAL_STORAGE');
      if(files.includes('entry-default-unsigned.hap')) {const a=await fsp.lstat(path.join(folder,'entry-default-unsigned.hap'));if(!a.isFile()||a.isSymbolicLink()||a.nlink!==1||!Number.isSafeInteger(a.size))throw fail('E_EXTERNAL_STORAGE');}
    }
    dir=await fsp.mkdtemp(path.join(privateRoot,'external-'));await fsp.chmod(dir,0o700);
    const ownership={version:1,taskId,kind:'unsigned',nonce:crypto.randomBytes(32).toString('hex')};
    await fsp.writeFile(path.join(dir,'owner.json'),JSON.stringify(ownership),{mode:0o600,flag:'wx'});
    return {dir,ownership};
  } catch(e) {if(dir)await fsp.rmdir(dir).catch(()=>{});throw e;}
  finally {await fsp.rmdir(lock).catch(()=>{});}
}
function validMarker(v) {return !!(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='kind,nonce,taskId,version'&&v.version===1&&v.kind==='unsigned'&&typeof v.taskId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v.taskId)&&/^[a-f0-9]{64}$/.test(v.nonce||''));}
async function removeOwnedUnsigned({privateRoot,path:target,ownership}) {
  await checkedRoot(privateRoot);
  if(!validMarker(ownership)||typeof target!=='string'||path.basename(target)!=='entry-default-unsigned.hap')throw fail('E_EXTERNAL_CLEANUP');
  const dir=path.dirname(target),name=path.basename(dir);
  if(path.dirname(dir)!==privateRoot||!/^external-[A-Za-z0-9_-]+$/.test(name))throw fail('E_EXTERNAL_CLEANUP');
  const st=await fsp.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw fail('E_EXTERNAL_CLEANUP');
  const files=await fsp.readdir(dir);if(files.some(x=>!['owner.json','entry-default-unsigned.hap'].includes(x))||!files.includes('owner.json'))throw fail('E_EXTERNAL_CLEANUP');
  for(const file of files){const stat=await fsp.lstat(path.join(dir,file));if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(file==='owner.json'&&stat.size>1024))throw fail('E_EXTERNAL_CLEANUP');}
  let marker;try{marker=JSON.parse(await fsp.readFile(path.join(dir,'owner.json'),'utf8'));}catch{throw fail('E_EXTERNAL_CLEANUP');}
  if(!validMarker(marker)||JSON.stringify(marker)!==JSON.stringify(ownership))throw fail('E_EXTERNAL_CLEANUP');
  if(files.includes('entry-default-unsigned.hap'))await fsp.unlink(target);
  await fsp.unlink(path.join(dir,'owner.json'));await fsp.rmdir(dir);
}
async function receiveExternalBuild({bridge, project, privateRoot, identityPatch, taskId=crypto.randomUUID()}) {
  if (!bridge || typeof bridge.buildRetained !== 'function' || typeof bridge.readArtifact !== 'function' || typeof bridge.deleteArtifact !== 'function' ||
      !project || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(project.commit || '')) throw fail('E_EXTERNAL_INPUT');
  await checkedRoot(privateRoot);
  if(typeof taskId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskId))throw fail('E_EXTERNAL_INPUT');
  let expectedPatch;
  try {if(identityPatch!==undefined)expectedPatch=checkedPatch(identityPatch);}catch{throw fail('E_EXTERNAL_INPUT');}
  let result, dir, ownership, success = false, artifactId;
  try {
    ({dir,ownership}=await reserve(privateRoot,taskId));
    result = await bridge.buildRetained(project,expectedPatch?{identityPatch:expectedPatch}:{});
    // Capture only a syntactically valid id so even malformed responses can be cleaned up.
    if (/^[a-f0-9]{64}$/.test(result?.artifactId || '')) artifactId = result.artifactId;
    const artifact = checkedBuild(result, project);
    const space=await fsp.statfs(privateRoot),available=space.bavail*space.bsize,freeReserve=Math.max(64*1024*1024,space.blocks*space.bsize*0.05);
    if(!Number.isFinite(available)||available-artifact.bytes<freeReserve)throw fail('E_EXTERNAL_STORAGE');
    let provenance;
    try {
      if(expectedPatch){provenance=checkedProvenance(result.provenance);if(provenance.commit!==project.commit||JSON.stringify(provenance.identityPatch)!==JSON.stringify(expectedPatch)||typeof bridge.streamArtifact!=='function')throw Error();}
      else if(result.provenance!==undefined)throw Error();
    } catch {throw fail('E_EXTERNAL_ARTIFACT');}
    const target = path.join(dir, 'entry-default-unsigned.hap');
    const output = await fsp.open(target, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    try {
      let offset=0, header=false, done=false;
      const consume=async data=>{
        if (!data.length || data.length>CHUNK || offset+data.length>artifact.bytes) throw fail('E_EXTERNAL_CHUNK');
        hash.update(data);
        let written=0;
        while(written<data.length){const step=await output.write(data,written,data.length-written,offset+written);if(!step.bytesWritten)throw fail('E_EXTERNAL_STORAGE');written+=step.bytesWritten;}
        offset+=data.length;
      };
      const decode=part=>{
        if(typeof part!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(part))throw fail('E_EXTERNAL_CHUNK');
        const data=Buffer.from(part,'base64');if(data.toString('base64')!==part)throw fail('E_EXTERNAL_CHUNK');return data;
      };
      if(typeof bridge.streamArtifact==='function'){
        await bridge.streamArtifact(artifactId,async frame=>{
          if(!frame||typeof frame!=='object'||Array.isArray(frame)||done)throw fail('E_EXTERNAL_CHUNK');
          const keys=Object.keys(frame).sort().join(',');
          if(!header){
            if(keys!==(provenance?'bytes,provenance,sha256,type':'bytes,sha256,type')||frame.type!=='header'||frame.bytes!==artifact.bytes||frame.sha256!==artifact.sha256)throw fail('E_EXTERNAL_ARTIFACT');
            if(provenance){try{if(JSON.stringify(checkedProvenance(frame.provenance))!==JSON.stringify(provenance))throw Error();}catch{throw fail('E_EXTERNAL_ARTIFACT');}}
            header=true;return;
          }
          if(frame.type==='chunk'){
            if(keys!=='data,offset,type'||frame.offset!==offset)throw fail('E_EXTERNAL_CHUNK');
            await consume(decode(frame.data));return;
          }
          if(frame.type==='done'&&keys==='bytes,sha256,type'&&frame.bytes===artifact.bytes&&frame.sha256===artifact.sha256&&offset===artifact.bytes){done=true;return;}
          throw fail('E_EXTERNAL_CHUNK');
        });
        if(!header||!done)throw fail('E_EXTERNAL_CHUNK');
      }else for (; offset < artifact.bytes;) {
        const length = Math.min(CHUNK, artifact.bytes - offset);
        const part = await bridge.readArtifact({artifactId, offset, length});
        if (!part || part.offset !== offset) throw fail('E_EXTERNAL_CHUNK');
        const data=decode(part.data);if(data.length!==length)throw fail('E_EXTERNAL_CHUNK');await consume(data);
      }
      await output.sync();
    } finally { await output.close(); }
    if (hash.digest('hex') !== artifact.sha256) throw fail('E_EXTERNAL_HASH');
    try { await bridge.deleteArtifact(artifactId); artifactId = undefined; }
    catch { throw fail('E_EXTERNAL_CLEANUP'); }
    success = true;
    return {commit:result.commit, path:target, bytes:artifact.bytes, sha256:artifact.sha256,ownership,...(provenance?{provenance}:{}),...(typeof result.diagnostic==='string'&&result.diagnostic.length<=4000?{diagnostic:result.diagnostic}:{})};
  } finally {
    if (artifactId) await bridge.deleteArtifact(artifactId).catch(() => {});
    if (!success && dir) await removeOwnedUnsigned({privateRoot,path:path.join(dir,'entry-default-unsigned.hap'),ownership}).catch(() => {});
  }
}
module.exports = {receiveExternalBuild,removeOwnedUnsigned};
