'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {receiveExternalBuild}=require('../src/external-project-service');

async function fixture(fn) {
  const root=await fs.mkdtemp(path.join(os.homedir(),'external-test-'));
  await fs.chmod(root,0o700);
  const bytes=crypto.randomBytes(50000), commit='a'.repeat(40), artifactId='b'.repeat(64);
  let deleted=0;
  const bridge={
    async buildRetained(){return {artifactId,commit,built:true,installed:false,artifacts:[{name:'entry-default-unsigned.hap',bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}]};},
    async readArtifact({offset,length}){return {offset,data:bytes.subarray(offset,offset+length).toString('base64')};},
    async deleteArtifact(id){assert.equal(id,artifactId);deleted++;}
  };
  try {await fn({root,bytes,project:{commit},bridge,deleted:()=>deleted});} finally {await fs.rm(root,{recursive:true,force:true});}
}
test('receives bounded chunks, checks digest and removes remote artifact',()=>fixture(async x=>{
  const r=await receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root});
  assert.deepEqual(await fs.readFile(r.path),x.bytes);assert.equal(x.deleted(),1);
}));
test('rejects altered chunks and cleans both copies',()=>fixture(async x=>{
  const original=x.bridge.readArtifact;x.bridge.readArtifact=async p=>{const r=await original(p);const b=Buffer.from(r.data,'base64');b[0]^=1;return {...r,data:b.toString('base64')};};
  await assert.rejects(receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root}),{code:'E_EXTERNAL_HASH'});
  assert.equal(x.deleted(),1);assert.deepEqual(await fs.readdir(x.root),[]);
}));
test('rejects mismatched commit before reading and cleans retained file',()=>fixture(async x=>{
  const original=x.bridge.buildRetained;x.bridge.buildRetained=async()=>({...await original(),commit:'c'.repeat(40)});
  await assert.rejects(receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root}),{code:'E_EXTERNAL_ARTIFACT'});
  assert.equal(x.deleted(),1);
}));
test('rejects invalid chunk and cleans retained file',()=>fixture(async x=>{
  x.bridge.readArtifact=async()=>({offset:1,data:'!!!'});
  await assert.rejects(receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root}),{code:'E_EXTERNAL_CHUNK'});
  assert.equal(x.deleted(),1);assert.deepEqual(await fs.readdir(x.root),[]);
}));
test('store and receiver interoperate and clean remote artifact',()=>fixture(async x=>{
  const store=require('../../catalog/src/remote_artifacts');const {RemoteSandboxRunner}=require('../../catalog/src/remote');
  const remote=path.join(x.root,'remote'),local=path.join(x.root,'local');await fs.mkdir(remote,{mode:0o700});await fs.mkdir(local,{mode:0o700});
  const bridge=new RemoteSandboxRunner({request:async p=>{
    if(p.operation==='buildRetained')return store.retainedBuild(remote,async dir=>{const child=await fs.mkdtemp(path.join(dir,'build-'));const file=path.join(child,'entry-default-unsigned.hap');await fs.writeFile(file,x.bytes);return {commit:p.project.commit,built:true,installed:false,artifactPath:file,artifacts:[{name:'entry-default-unsigned.hap',bytes:x.bytes.length,sha256:crypto.createHash('sha256').update(x.bytes).digest('hex')}]};});
    if(p.operation==='readArtifact')return store.read(remote,p);
    if(p.operation==='deleteArtifact')return store.remove(remote,p.artifactId);
    throw Error('unexpected');
  },streamRequest:async(p,onFrame)=>store.stream(remote,p.artifactId,onFrame)});
  const result=await receiveExternalBuild({bridge,project:{...x.project,repository:'https://github.com/example/project',subPath:''},privateRoot:local});assert.deepEqual(await fs.readFile(result.path),x.bytes);assert.deepEqual(await fs.readdir(remote),[]);
}));
test('stream frames are bounded, ordered and require done',()=>fixture(async x=>{
  const original=x.bridge.buildRetained;
  x.bridge.streamArtifact=async(_id,onFrame)=>{const info=await original();await onFrame({type:'header',bytes:info.artifacts[0].bytes,sha256:info.artifacts[0].sha256});await onFrame({type:'chunk',offset:0,data:x.bytes.subarray(0,100).toString('base64')});};
  await assert.rejects(receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root}),{code:'E_EXTERNAL_CHUNK'});assert.equal(x.deleted(),1);assert.deepEqual(await fs.readdir(x.root),[]);
}));
test('real Node/Python IPC streams private files through the SSH channel substitute',()=>fixture(async x=>{
  const {spawn}=require('node:child_process');const store=require('../../catalog/src/remote_artifacts');const {RemoteSandboxRunner}=require('../../catalog/src/remote');
  const remote=path.join(x.root,'remote'),local=path.join(x.root,'local');await fs.mkdir(remote,{mode:0o700});await fs.mkdir(local,{mode:0o700});
  const delivery=path.resolve(__dirname,'../../delivery');const fake=path.join(delivery,'tests/fixtures/catalog_stream_fake.py');const python=process.platform==='win32'?'py':'python3';
  const bridge=new RemoteSandboxRunner({request:async p=>{
    if(p.operation==='buildRetained')return store.retainedBuild(remote,async dir=>{const sub=await fs.mkdtemp(path.join(dir,'build-'));const file=path.join(sub,'entry-default-unsigned.hap');await fs.writeFile(file,x.bytes);return {commit:p.project.commit,built:true,installed:false,artifactPath:file,artifacts:[{name:'entry-default-unsigned.hap',bytes:x.bytes.length,sha256:crypto.createHash('sha256').update(x.bytes).digest('hex')}]};});
    if(p.operation==='deleteArtifact')return store.remove(remote,p.artifactId);throw Error('unexpected');
  },spawnStream:(_p,_a,opts)=>spawn(python,[...(process.platform==='win32'?['-3']:[]),fake],{...opts,env:{...process.env,PYTHONPATH:delivery,TEST_ARTIFACT_ROOT:remote,TEST_NODE:process.execPath}})});
  const r=await receiveExternalBuild({bridge,project:{...x.project,repository:'https://github.com/example/project',subPath:''},privateRoot:local});assert.deepEqual(await fs.readFile(r.path),x.bytes);assert.deepEqual(await fs.readdir(remote),[]);
}));
test('identity provenance must bind build result to streamed header',()=>fixture(async x=>{
  const patch={bundleName:'com.harmonyfactory.app.a'+'d'.repeat(16),versionCode:1,versionName:'1.0.0'};const original=x.bridge.buildRetained;const base=await original();const provenance={commit:x.project.commit,identityPatch:patch,originalAppScopeSha256:'1'.repeat(64),patchedAppScopeSha256:'2'.repeat(64),originalBuildProfileSha256:'4'.repeat(64),patchedBuildProfileSha256:'5'.repeat(64)};
  x.bridge.buildRetained=async(_p,options)=>{assert.deepEqual(options.identityPatch,patch);return {...base,provenance};};
  x.bridge.streamArtifact=async(_id,write)=>{await write({type:'header',bytes:base.artifacts[0].bytes,sha256:base.artifacts[0].sha256,provenance:{...provenance,patchedAppScopeSha256:'3'.repeat(64)}});};
  await assert.rejects(receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root,identityPatch:patch}),{code:'E_EXTERNAL_ARTIFACT'});assert.equal(x.deleted(),1);
}));
test('identity provenance survives store-to-receiver streaming',()=>fixture(async x=>{
  const store=require('../../catalog/src/remote_artifacts');const {RemoteSandboxRunner}=require('../../catalog/src/remote');const remote=path.join(x.root,'remote'),local=path.join(x.root,'local');await fs.mkdir(remote,{mode:0o700});await fs.mkdir(local,{mode:0o700});
  const identityPatch={bundleName:'com.harmonyfactory.app.a'+'d'.repeat(16),versionCode:1,versionName:'1.0.0'};
  const bridge=new RemoteSandboxRunner({request:async p=>{if(p.operation==='buildRetained')return store.retainedBuild(remote,async dir=>{const sub=await fs.mkdtemp(path.join(dir,'build-'));const file=path.join(sub,'entry-default-unsigned.hap');await fs.writeFile(file,x.bytes);return {commit:p.project.commit,built:true,installed:false,artifactPath:file,artifacts:[{name:'entry-default-unsigned.hap',bytes:x.bytes.length,sha256:crypto.createHash('sha256').update(x.bytes).digest('hex')}],provenance:{commit:p.project.commit,identityPatch:p.identityPatch,originalAppScopeSha256:'1'.repeat(64),patchedAppScopeSha256:'2'.repeat(64),originalBuildProfileSha256:'4'.repeat(64),patchedBuildProfileSha256:'5'.repeat(64)}};});if(p.operation==='deleteArtifact')return store.remove(remote,p.artifactId);throw Error('unexpected');},streamRequest:(p,onFrame)=>store.stream(remote,p.artifactId,onFrame)});
  const result=await receiveExternalBuild({bridge,project:{...x.project,repository:'https://github.com/example/project',subPath:''},privateRoot:local,identityPatch});assert.deepEqual(result.provenance.identityPatch,identityPatch);assert.deepEqual(await fs.readFile(result.path),x.bytes);assert.deepEqual(await fs.readdir(remote),[]);
}));
test('retained receiver reserves eight bounded slots and refuses unknown contents',()=>fixture(async x=>{
 let count=0;const build=x.bridge.buildRetained;x.bridge.buildRetained=async(...args)=>{count++;return build(...args);};
 for(let i=0;i<8;i++)await receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root,taskId:'task-'+i});
 await assert.rejects(receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root,taskId:'ninth'}),{code:'E_EXTERNAL_STORAGE_LIMIT'});assert.equal(count,8);
}));
test('ownership cleanup refuses foreign markers and extra files',()=>fixture(async x=>{
 const {removeOwnedUnsigned}=require('../src/external-project-service');const r=await receiveExternalBuild({bridge:x.bridge,project:x.project,privateRoot:x.root,taskId:'owned'});
 await assert.rejects(removeOwnedUnsigned({privateRoot:x.root,path:r.path,ownership:{...r.ownership,taskId:'other'}}),{code:'E_EXTERNAL_CLEANUP'});
 await fs.writeFile(path.join(path.dirname(r.path),'unknown'),'keep');await assert.rejects(removeOwnedUnsigned({privateRoot:x.root,path:r.path,ownership:r.ownership}),{code:'E_EXTERNAL_CLEANUP'});
 assert.deepEqual(await fs.readFile(r.path),x.bytes);
}));
