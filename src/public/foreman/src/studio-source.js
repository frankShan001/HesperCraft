'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const JSON5=require('node:module').createRequire(require.resolve('../../catalog/src/source-review'))('json5');
const {scopeKey,relative}=require('../../control-plane/src/studio-store.cjs');
const fail=(code='E_SOURCE_TASK')=>Object.assign(Error(code==='E_SOURCE_CHANGED'?'固定源码快照与正式构建不一致，请保留记录并核对工作室。':code==='E_SOURCE_LIMIT'?'固定源码超出可导出的大小或文件数量限制，请调整工程资源后再导出。':'此安装版本缺少可核验的正式源码基线，请在原工程重新正式构建。'),{code});
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const fields=['version','buildId','projectId','workspaceId','executionId','fence','snapshotId','sourceSha256','unsignedSha256'];
function valid(ref){return ref&&Object.keys(ref).sort().join(',')===fields.slice().sort().join(',')&&ref.version===1&&
 ['buildId','projectId','workspaceId','executionId','snapshotId'].every(k=>id(ref[k]))&&Number.isSafeInteger(ref.fence)&&ref.fence>0&&
 ['sourceSha256','unsignedSha256'].every(k=>/^[a-f0-9]{64}$/.test(ref[k]||''));}
function buildFor(store,scope,appId,ref){
 if(!valid(ref))throw fail();
 let project,snapshot;try{project=store.get(scope,ref.projectId);}catch{throw fail();}
 const build=store.read().builds.find(b=>b.buildId===ref.buildId);
 if(project.appId!==appId||!build||build.state!=='completed'||build.scope!==scopeKey(scope)||build.appId!==appId||
  ['projectId','workspaceId','executionId','fence','snapshotId','sourceSha256'].some(k=>build[k]!==ref[k])||build.sha256!==ref.unsignedSha256)throw fail();
 try{snapshot=store.snapshot(scope,ref.projectId,ref.snapshotId);}catch{throw fail();}
 if(snapshot.sha256!==ref.sourceSha256||snapshot.workspaceId!==ref.workspaceId)throw fail();
 return {build,snapshot};
}
function bindBuild(store,scope,appId,exported){
 const b=store.read().builds.find(b=>b.buildId===exported?.buildId),s=scope.studio;
 if(!b||!s||b.projectId!==s.projectId||b.workspaceId!==s.workspaceId||b.executionId!==s.executionId||b.fence!==s.fence||
  b.snapshotId!==exported.snapshotId||b.projectId!==exported.projectId||b.sha256!==exported.sha256||b.bytes!==exported.bytes)throw fail();
 const ref={version:1,buildId:b.buildId,projectId:b.projectId,workspaceId:b.workspaceId,executionId:b.executionId,fence:b.fence,
  snapshotId:b.snapshotId,sourceSha256:b.sourceSha256,unsignedSha256:b.sha256};
 buildFor(store,scope,appId,ref);return ref;
}
async function withSource(store,task,scope,fn){
 if(task.ownerId!==scope.ownerId||task.deviceId!==scope.deviceId||task.kind!=='workspace_install'||task.state!=='succeeded')throw fail();
 const a=task.artifact,ref=a?.nativeSourceRef;
 if(!a||a.appId!==task.appId||a.unsignedSha256!==ref?.unsignedSha256)throw fail();
 const {snapshot}=buildFor(store,scope,task.appId,ref),root=path.join(snapshot.path,'project'),expected=new Map();
 for(const f of snapshot.files||[])if(f.path.startsWith('project/')){
  const name=f.path.slice(8);if(!relative(name)||expected.has(name)||!/^[a-f0-9]{64}$/.test(f.sha256||''))throw fail();
  expected.set(name,f);
 }
 if(!expected.size)throw fail();
 if(expected.size>500)throw fail('E_SOURCE_LIMIT');
 let count=0,bytes=0;
 async function walk(dir,rel=''){
  const st=await fs.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw fail('E_SOURCE_CHANGED');
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
   if(!relative(entry.name))throw fail('E_SOURCE_CHANGED');
   const name=rel?rel+'/'+entry.name:entry.name,file=path.join(dir,entry.name),st=await fs.lstat(file);
   if(st.isSymbolicLink())throw fail('E_SOURCE_CHANGED');
   if(st.isDirectory()){await walk(file,name);continue;}
   const recorded=expected.get(name);
   if(!recorded||!st.isFile()||st.nlink!==1||st.size!==recorded.bytes)throw fail('E_SOURCE_CHANGED');
   if(st.size>2*1024*1024||(bytes+=st.size)>8*1024*1024)throw fail('E_SOURCE_LIMIT');
   const body=await fs.readFile(file);if(body.length!==recorded.bytes||hash(body)!==recorded.sha256)throw fail('E_SOURCE_CHANGED');count++;
  }
 }
 await walk(root);if(count!==expected.size)throw fail('E_SOURCE_CHANGED');
 const app=JSON5.parse(await fs.readFile(path.join(root,'AppScope/app.json5'),'utf8')).app;
 if(app.bundleName!==a.bundleName||app.versionCode!==a.versionCode||app.versionName!==a.versionName)throw fail();
 return fn(root);
}
module.exports={bindBuild,withSource};
