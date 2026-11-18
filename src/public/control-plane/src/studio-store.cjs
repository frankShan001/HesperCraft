'use strict';
// Trusted metadata is never mounted into a CLI container. IDs identify objects;
// every read/mutation additionally checks the paired owner's canonical scope.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const fail=code=>Object.assign(Error(code),{code});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const digest=v=>crypto.createHash('sha256').update(v).digest('hex');
const makeId=p=>p+'-'+crypto.randomBytes(12).toString('hex');
const scopeKey=s=>{if(!id(s?.ownerId)||!id(s?.deviceId))throw fail('E_STUDIO_SCOPE');return digest(JSON.stringify([s.ownerId,s.deviceId]));};
function safeDirectory(file,create=false,owner){
  const resolved=path.resolve(file);let at=path.parse(resolved).root;
  for(const part of resolved.slice(at.length).split(path.sep).filter(Boolean)){
    at=path.join(at,part);if(!fs.existsSync(at)&&create){fs.mkdirSync(at,{mode:0o700});if(owner&&process.platform==='linux'&&process.getuid()===0)fs.chownSync(at,owner.uid,owner.gid);}
    const s=fs.lstatSync(at);if(!s.isDirectory()||s.isSymbolicLink())throw fail('E_STUDIO_PATH');
  }
  return resolved;
}
function json(file,limit=16*1024*1024){
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>limit)throw fail('E_STUDIO_STORAGE');return JSON.parse(fs.readFileSync(fd,'utf8'));}
  finally{fs.closeSync(fd);}
}
function atomic(file,value){
  const data=JSON.stringify(value);if(Buffer.byteLength(data)>16*1024*1024)throw fail('E_STUDIO_QUOTA');
  const owner=fs.existsSync(file)?fs.lstatSync(file):fs.statSync(path.dirname(file));
  const tmp=file+'.'+crypto.randomBytes(12).toString('hex'),fd=fs.openSync(tmp,'wx',0o600);
  try{fs.writeFileSync(fd,data);if(process.platform==='linux'&&process.getuid()===0)fs.fchownSync(fd,owner.uid,owner.gid);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.renameSync(tmp,file);}catch(e){fs.unlinkSync(tmp);throw e;}
}
function relative(value){return typeof value==='string'&&value.length>0&&value.length<500&&value.split('/').every(p=>/^[A-Za-z0-9_.-]+$/.test(p)&&p!=='.'&&p!=='..');}
function sourceRef(v){
  if(v===undefined)return {kind:'created'};
  if(!v||Object.keys(v).some(k=>!['kind','repository','commit','subPath'].includes(k))||v.kind!=='imported'||typeof v.repository!=='string'||v.repository.length>1000||!relative(v.subPath||'root')||! /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v.commit||''))throw fail('E_STUDIO_SOURCE');
  const u=new URL(v.repository);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!['github.com','gitcode.com','gitee.com'].includes(u.hostname))throw fail('E_STUDIO_SOURCE');
  return {kind:'imported',repository:u.href.replace(/\/$/,''),commit:v.commit,subPath:v.subPath||''};
}
const excluded=new Set(['.git','.hvigor','oh_modules','node_modules','build','.factory','.codebuddy','.opencode','.tool-logs']);
function copySource(root,target,{maxFiles=20000,maxBytes=64*1024*1024,readonly=false}={}){
  safeDirectory(root);safeDirectory(target,true);const files=[];let total=0,bytes=0;
  function walk(dir,rel=''){
    for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      if(excluded.has(e.name))continue;
      if(!relative(e.name)||/^\.env(?:\.|$)/i.test(e.name)||/\.(p12|p7b|pem|key|pfx|jks|keystore)$/i.test(e.name))throw fail('E_STUDIO_SOURCE_FILE');
      const r=rel?rel+'/'+e.name:e.name,full=path.join(dir,e.name),to=path.join(target,...r.split('/')),st=fs.lstatSync(full);
      if(st.isSymbolicLink())throw fail('E_STUDIO_SOURCE_LINK');
      if(st.isDirectory()){safeDirectory(to,true);walk(full,r);if(readonly)fs.chmodSync(to,0o555);continue;}
      if(!st.isFile()||st.nlink!==1||++total>maxFiles)throw fail('E_STUDIO_SOURCE_FILE');
      const fd=fs.openSync(full,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let data;
      try{const before=fs.fstatSync(fd);if(before.ino!==st.ino||before.dev!==st.dev||before.nlink!==1)throw fail('E_STUDIO_SOURCE_CHANGED');
        if(bytes+before.size>maxBytes)throw fail('E_STUDIO_QUOTA');
        data=fs.readFileSync(fd);const after=fs.fstatSync(fd);if(data.length!==before.size||after.mtimeMs!==before.mtimeMs||after.size!==before.size)throw fail('E_STUDIO_SOURCE_CHANGED');
      }finally{fs.closeSync(fd);}
      fs.writeFileSync(to,data,{flag:'wx',mode:readonly?0o444:0o600});bytes+=data.length;files.push({path:r,bytes:data.length,sha256:digest(data)});
    }
  }
  walk(root);if(readonly)fs.chmodSync(target,0o555);
  return {files,bytes:files.reduce((n,f)=>n+f.bytes,0),sha256:digest(JSON.stringify(files))};
}
class StudioStore{
  constructor(root,{maxProjects=500}={}){
    this.root=safeDirectory(root,true);this.owner=fs.statSync(this.root);this.maxProjects=maxProjects;this.file=path.join(this.root,'registry.json');
    for(const name of ['projects','sources','builds','quarantine'])safeDirectory(path.join(this.root,name),true,this.owner);
  }
  read(){
    if(!fs.existsSync(this.file))return {version:1,seq:0,projects:[],workspaces:[],contexts:[],executions:[],snapshots:[],builds:[],locks:{}};
    const s=json(this.file);if(s.version!==1||!Number.isSafeInteger(s.seq)||!['projects','workspaces','contexts','executions','snapshots','builds'].every(k=>Array.isArray(s[k]))||!s.locks||typeof s.locks!=='object')throw fail('E_STUDIO_STORAGE');return s;
  }
  transaction(fn){
    const lock=path.join(this.root,'.registry-lock'),until=Date.now()+1000;
    for(;;){try{fs.mkdirSync(lock,{mode:0o700});break;}catch(e){if(e.code!=='EEXIST'||Date.now()>=until)throw fail('E_STUDIO_BUSY');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);}}
    try{const s=this.read(),result=fn(s);s.seq++;atomic(this.file,s);return structuredClone(result);}
    finally{fs.rmdirSync(lock);}
  }
  owned(s,scope,projectId){const p=s.projects.find(p=>p.projectId===projectId&&p.scope===scopeKey(scope));if(!p||p.deletedAt)throw fail('E_STUDIO_PROJECT');return p;}
  create(scope,{name,requestId,appId,source}={}){
    if(typeof name!=='string'||!name.trim()||name.length>100||!id(requestId)||appId!==undefined&&!id(appId))throw fail('E_STUDIO_INPUT');
    const origin=sourceRef(source),fingerprint=digest(JSON.stringify([name.trim(),appId||null,origin]));
    return this.transaction(s=>{
      const key=scopeKey(scope),old=s.projects.find(p=>p.scope===key&&p.requestId===requestId);
      if(old){if(old.fingerprint!==fingerprint)throw fail('E_STUDIO_CONFLICT');return old;}
      if(s.projects.filter(p=>p.scope===key&&!p.deletedAt).length>=this.maxProjects)throw fail('E_STUDIO_QUOTA');
      if(appId&&s.projects.some(p=>p.scope===key&&p.appId===appId&&!p.deletedAt))throw fail('E_STUDIO_APP_BOUND');
      const projectId=makeId('prj'),workspaceId=makeId('ws'),base=path.join(this.root,'projects',projectId);
      if(fs.existsSync(base))throw fail('E_STUDIO_NONEMPTY');safeDirectory(path.join(base,'workspaces',workspaceId,'project'),true,this.owner);
      const p={projectId,scope:key,name:name.trim(),requestId,fingerprint,appId:appId||null,source:origin,createdAt:Date.now(),workspaceId};
      s.principals||={};s.principals[key]={ownerId:scope.ownerId,deviceId:scope.deviceId};
      s.projects.push(p);s.workspaces.push({workspaceId,projectId,branch:'main',revision:0,initialized:false});return p;
    });
  }
  list(scope){return this.read().projects.filter(p=>p.scope===scopeKey(scope)&&!p.deletedAt).map(p=>this.publicProject(p));}
  publicProject(p){const {projectId,name,appId,source,createdAt,workspaceId}=p;return {projectId,name,appId,source,createdAt,workspaceId};}
  get(scope,projectId){return structuredClone(this.owned(this.read(),scope,projectId));}
  bindApp(scope,projectId,appId){
    if(!id(appId))throw fail('E_STUDIO_INPUT');
    return this.transaction(s=>{const p=this.owned(s,scope,projectId);if(p.appId&&p.appId!==appId||s.projects.some(q=>q.scope===p.scope&&q.appId===appId&&q.projectId!==projectId&&!q.deletedAt))throw fail('E_STUDIO_APP_BOUND');p.appId=appId;return p;});
  }
  workspace(scope,projectId,workspaceId){
    const s=this.read(),p=this.owned(s,scope,projectId),w=s.workspaces.find(w=>w.projectId===p.projectId&&w.workspaceId===(workspaceId||p.workspaceId));
    if(!w)throw fail('E_STUDIO_WORKSPACE');return {...w,path:safeDirectory(path.join(this.root,'projects',p.projectId,'workspaces',w.workspaceId,'project'))};
  }
  context(scope,{sessionId,projectId,workspaceId,toolId}){
    if(!id(sessionId)||!id(toolId))throw fail('E_STUDIO_INPUT');
    return this.transaction(s=>{const p=this.owned(s,scope,projectId),w=s.workspaces.find(w=>w.projectId===projectId&&w.workspaceId===(workspaceId||p.workspaceId));if(!w)throw fail('E_STUDIO_WORKSPACE');
      const old=s.contexts.find(c=>c.scope===p.scope&&c.sessionId===sessionId&&c.workspaceId===w.workspaceId&&c.toolId===toolId&&!c.archivedAt);if(old)return old;
      const c={contextId:makeId('ctx'),scope:p.scope,sessionId,projectId,workspaceId:w.workspaceId,toolId,established:false};s.contexts.push(c);return c;});
  }
  established(scope,contextId){return this.transaction(s=>{const c=s.contexts.find(c=>c.contextId===contextId&&c.scope===scopeKey(scope));if(!c)throw fail('E_STUDIO_CONTEXT');c.established=true;return c;});}
  enqueue(scope,args){return this.enqueueMany(scope,[args])[0];}
  enqueueMany(scope,items){
    if(!Array.isArray(items)||!items.length||items.length>4)throw fail('E_STUDIO_INPUT');
    // Contexts may be allocated before admission; execution records are committed
    // as a whole group so an invalid last target cannot launch the first target.
    const prepared=items.map(({sessionId,projectId,workspaceId,toolId,requestId,text,originDeviceId,groupId,dependencies=[],permissionMode='ask',selection,images,reference}={})=>{
    if(!id(requestId)||typeof text!=='string'||!text.trim()||text.length>12000||!id(originDeviceId)||!Array.isArray(dependencies)||dependencies.length>10||!dependencies.every(id)||!['ask','auto'].includes(permissionMode))throw fail('E_STUDIO_INPUT');
    const c=this.context(scope,{sessionId,projectId,workspaceId,toolId});
    const fingerprint=digest(JSON.stringify([sessionId,projectId,c.workspaceId,toolId,text,dependencies,permissionMode,selection||null,images||[],reference||null]));
    return {c,fingerprint,sessionId,projectId,toolId,requestId,text,originDeviceId,groupId,dependencies,permissionMode,selection,images,reference};});
    return this.transaction(s=>prepared.map(({c,fingerprint,sessionId,projectId,toolId,requestId,text,originDeviceId,groupId,dependencies,permissionMode,selection,images,reference})=>{
      this.owned(s,scope,projectId);const prior=s.executions.find(e=>e.scope===c.scope&&e.requestId===requestId&&e.originDeviceId===originDeviceId);
      if(prior){if(prior.fingerprint!==fingerprint)throw fail('E_STUDIO_CONFLICT');return prior;}
      for(const dep of dependencies)if(!s.executions.some(e=>e.executionId===dep&&e.scope===c.scope&&e.sessionId===sessionId))throw fail('E_STUDIO_DEPENDENCY');
      if(s.executions.filter(e=>e.scope===c.scope&&!['completed','failed','cancelled','interrupted'].includes(e.state)).length>=100)throw fail('E_STUDIO_QUOTA');
      const e={executionId:makeId('exec'),scope:c.scope,sessionId,projectId,workspaceId:c.workspaceId,contextId:c.contextId,toolId,requestId,text,originDeviceId,groupId,dependencies,permissionMode,selection,images,reference,fingerprint,state:'queued',createdAt:Date.now(),fence:0};s.executions.push(e);return e;}));
  }
  executions(scope,sessionId){return this.read().executions.filter(e=>e.scope===scopeKey(scope)&&(!sessionId||e.sessionId===sessionId)).map(e=>structuredClone(e));}
  claim(scope,executionId){return this.transaction(s=>{const e=s.executions.find(e=>e.executionId===executionId&&e.scope===scopeKey(scope));if(!e||e.state!=='queued')return null;
    const deps=e.dependencies.map(k=>s.executions.find(x=>x.executionId===k));if(deps.some(d=>!d||['failed','cancelled','interrupted','quarantined'].includes(d.state))){e.state='failed';e.code='E_STUDIO_DEPENDENCY';return null;}
    if(deps.some(d=>d.state!=='completed')||s.locks[e.workspaceId]||s.executions.some(x=>x.contextId===e.contextId&&['starting','running','waiting_permission','stopping','quarantined'].includes(x.state)))return null;
    this.owned(s,scope,e.projectId);e.state='starting';e.fence=++s.seq;e.startedAt=Date.now();s.locks[e.workspaceId]={executionId:e.executionId,fence:e.fence};return e;});}
  assertExecution(scope,executionId,fence){const s=this.read(),e=s.executions.find(e=>e.executionId===executionId&&e.scope===scopeKey(scope));if(!e||e.fence!==fence||!['starting','running','waiting_permission','stopping'].includes(e.state)||s.locks[e.workspaceId]?.fence!==fence)throw fail('E_STUDIO_REVOKED');return e;}
  transition(scope,executionId,fence,state,extra={}){return this.transaction(s=>{const e=s.executions.find(e=>e.executionId===executionId&&e.scope===scopeKey(scope));if(!e||e.fence!==fence||s.locks[e.workspaceId]?.fence!==fence)throw fail('E_STUDIO_REVOKED');if(!['running','waiting_permission','stopping','quarantined'].includes(state)||!['starting','running','waiting_permission','stopping'].includes(e.state))throw fail('E_STUDIO_STATE');e.state=state;if(extra.code)e.code=extra.code;return e;});}
  finish(scope,executionId,fence,state,{exited,code}={}){return this.transaction(s=>{const e=s.executions.find(e=>e.executionId===executionId&&e.scope===scopeKey(scope));if(!e||e.fence!==fence||s.locks[e.workspaceId]?.fence!==fence)throw fail('E_STUDIO_REVOKED');
    if(!exited){e.state='quarantined';e.code='E_STUDIO_EXIT_UNKNOWN';return e;}
    if(!['completed','failed','cancelled','interrupted'].includes(state))throw fail('E_STUDIO_STATE');
    e.state=state;e.finishedAt=Date.now();if(code)e.code=code;delete s.locks[e.workspaceId];return e;});}
  cancelQueued(scope,executionId){return this.transaction(s=>{const e=s.executions.find(e=>e.executionId===executionId&&e.scope===scopeKey(scope));if(!e)throw fail('E_STUDIO_EXECUTION');if(e.state==='queued'){e.state='cancelled';e.finishedAt=Date.now();}return e;});}
  recover(){return this.transaction(s=>{const ids=[];for(const e of s.executions)if(['starting','running','waiting_permission','stopping'].includes(e.state)){e.state='quarantined';e.code='E_STUDIO_EXIT_UNKNOWN';ids.push(e.executionId);}
    for(const [key,c]of Object.entries(s.coordinators||{})){if(c.state==='queued')delete s.coordinators[key];else c.state='quarantined';}return ids;});}
  checkpoint(scope,projectId,workspaceId,{executionId,fence}={}){
    const w=this.workspace(scope,projectId,workspaceId);
    return this.transaction(s=>{this.owned(s,scope,projectId);if(s.locks[w.workspaceId])this.assertExecution(scope,executionId,fence);
      const checkpoints=safeDirectory(path.join(this.root,'projects',projectId,'checkpoints'),true,this.owner);
      // The privileged build helper must keep the private container traversable
      // by the service that owns this store, including containers made earlier.
      if(process.platform==='linux'&&process.getuid()===0)fs.chownSync(checkpoints,this.owner.uid,this.owner.gid);
      const snapshotId=makeId('rev'),base=path.join(checkpoints,snapshotId),target=path.join(base,'project');safeDirectory(base,true,this.owner);
      const manifest=copySource(w.path,target,{readonly:true});atomic(path.join(base,'manifest.json'),manifest);
      const workspace=s.workspaces.find(x=>x.workspaceId===w.workspaceId);workspace.revision++;const record={snapshotId,projectId,workspaceId:w.workspaceId,revision:workspace.revision,...manifest,createdAt:Date.now()};s.snapshots.push(record);return record;});
  }
  snapshot(scope,projectId,snapshotId){const s=this.read();this.owned(s,scope,projectId);const r=s.snapshots.find(x=>x.snapshotId===snapshotId&&x.projectId===projectId);if(!r)throw fail('E_STUDIO_SNAPSHOT');return {...r,path:safeDirectory(path.join(this.root,'projects',projectId,'checkpoints',snapshotId,'project'))};}
  importSource(scope,projectId,root,proof){
    const p=this.get(scope,projectId),w=this.workspace(scope,projectId);
    if(p.source.kind!=='imported'||proof.repository!==p.source.repository||proof.commit!==p.source.commit||(proof.subPath||'')!==p.source.subPath)throw fail('E_STUDIO_SOURCE');
    if(w.initialized||fs.readdirSync(w.path).length||this.read().locks[w.workspaceId])throw fail('E_STUDIO_NONEMPTY');
    const sourceId='src-'+digest(JSON.stringify([p.scope,p.source])).slice(0,24),base=path.join(this.root,'sources',sourceId);safeDirectory(base,true);
    const immutable=path.join(base,'project');
    if(fs.existsSync(immutable)){const recorded=json(path.join(base,'manifest.json'));if(recorded.repository!==p.source.repository||recorded.commit!==p.source.commit||recorded.subPath!==p.source.subPath)throw fail('E_STUDIO_SOURCE_EXISTS');}
    else{const manifest=copySource(root,immutable,{readonly:true});atomic(path.join(base,'manifest.json'),{...p.source,...manifest});}
    copySource(immutable,path.join(w.path,'project'));
    return this.transaction(s=>{const p=this.owned(s,scope,projectId);p.source.sourceId=sourceId;const v=s.workspaces.find(v=>v.workspaceId===w.workspaceId);v.initialized=true;return this.publicProject(p);});
  }
  fork(scope,projectId,{snapshotId,name,requestId}){
    if(!id(requestId)||typeof name!=='string'||!relative(name))throw fail('E_STUDIO_INPUT');
    const snapshot=this.snapshot(scope,projectId,snapshotId);
    return this.transaction(s=>{this.owned(s,scope,projectId);const prior=s.workspaces.find(w=>w.projectId===projectId&&w.requestId===requestId);
      if(prior){if(prior.baseSnapshot!==snapshotId||prior.branch!==name)throw fail('E_STUDIO_CONFLICT');return prior;}
      const workspaceId=makeId('ws'),target=path.join(this.root,'projects',projectId,'workspaces',workspaceId,'project');safeDirectory(target,true,this.owner);copySource(snapshot.path,target);
      const w={workspaceId,projectId,branch:name,baseSnapshot:snapshotId,requestId,initialized:true,revision:0};s.workspaces.push(w);return w;});
  }
  restore(scope,projectId,workspaceId,snapshotId){
    const snapshot=this.snapshot(scope,projectId,snapshotId),w=this.workspace(scope,projectId,workspaceId);
    return this.transaction(s=>{this.owned(s,scope,projectId);if(s.locks[w.workspaceId]||s.executions.some(e=>e.workspaceId===w.workspaceId&&!['completed','failed','cancelled','interrupted'].includes(e.state)))throw fail('E_STUDIO_WORKSPACE_BUSY');
      const quarantineId=makeId('restore'),old=path.join(this.root,'quarantine',quarantineId),fresh=path.join(path.dirname(w.path),'restore-'+crypto.randomBytes(12).toString('hex'));safeDirectory(fresh,true);copySource(snapshot.path,fresh);
      // Keep the old tree for rollback. No source or signing material is deleted.
      fs.renameSync(w.path,old);try{fs.renameSync(fresh,w.path);}catch(e){fs.renameSync(old,w.path);throw e;}
      const current=s.workspaces.find(x=>x.workspaceId===w.workspaceId);current.revision++;current.restoredFrom=snapshotId;current.rollback=quarantineId;
      for(const context of s.contexts.filter(c=>c.workspaceId===w.workspaceId))context.archivedAt=Date.now();return current;});
  }
  updateSource(scope,projectId,source,root,requestId){
    const origin=sourceRef(source);if(origin.kind!=='imported'||!id(requestId))throw fail('E_STUDIO_SOURCE');
    return this.transaction(s=>{
      const p=this.owned(s,scope,projectId),prior=s.workspaces.find(w=>w.projectId===projectId&&w.importRequestId===requestId);
      if(prior){if(digest(JSON.stringify(prior.sourceRef))!==digest(JSON.stringify(origin)))throw fail('E_STUDIO_CONFLICT');return this.publicProject(p);}
      if(s.workspaces.some(w=>w.projectId===projectId&&s.locks[w.workspaceId])||s.executions.some(e=>e.projectId===projectId&&!['completed','failed','cancelled','interrupted'].includes(e.state)))throw fail('E_STUDIO_WORKSPACE_BUSY');
      const sourceId='src-'+digest(JSON.stringify([p.scope,origin])).slice(0,24),sourceBase=path.join(this.root,'sources',sourceId),immutable=path.join(sourceBase,'project');
      if(!fs.existsSync(immutable)){safeDirectory(sourceBase,true);const manifest=copySource(root,immutable,{readonly:true});atomic(path.join(sourceBase,'manifest.json'),{...origin,...manifest});}
      const workspaceId=makeId('ws'),target=path.join(this.root,'projects',projectId,'workspaces',workspaceId,'project','project');copySource(immutable,target);
      p.sourceHistory||=[];p.sourceHistory.push({workspaceId:p.workspaceId,source:p.source});p.source={...origin,sourceId};p.workspaceId=workspaceId;
      s.workspaces.push({workspaceId,projectId,branch:'source-'+origin.commit.slice(0,12),revision:0,initialized:true,importRequestId:requestId,sourceRef:origin});return this.publicProject(p);
    });
  }
  retire(scope,projectId){return this.transaction(s=>{const p=this.owned(s,scope,projectId);if(s.workspaces.some(w=>w.projectId===projectId&&s.locks[w.workspaceId])||s.executions.some(e=>e.projectId===projectId&&!['completed','failed','cancelled','interrupted'].includes(e.state)))throw fail('E_STUDIO_WORKSPACE_BUSY');p.deletedAt=Date.now();return this.publicProject(p);});}
  reconcileExited(scope,executionId,fence,confirmed){
    if(confirmed!==true)throw fail('E_STUDIO_EXIT_UNKNOWN');return this.finish(scope,executionId,fence,'interrupted',{exited:true,code:'E_STUDIO_RECONCILED'});
  }
}
module.exports={StudioStore,scopeKey,safeDirectory,relative,copySource,json,atomic,digest,makeId,sourceRef};
