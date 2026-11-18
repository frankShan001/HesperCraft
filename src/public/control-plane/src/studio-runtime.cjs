'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {StudioStore,safeDirectory,copySource,atomic,makeId,digest,json}=require('./studio-store.cjs');
const {exportHap}=require('./agent-workspace.cjs');
const fail=code=>Object.assign(Error(code),{code});
function rootFor(c){
  const tasks=c.foremanTaskFile||path.join(c.repoRoot,fs.existsSync(path.join(c.repoRoot,'local/jobs-v2/tasks.json'))?'local/jobs-v2/tasks.json':'local/jobs/tasks.json');
  if(!path.isAbsolute(tasks))throw fail('E_STUDIO_CONFIG');
  return path.join(path.dirname(tasks),'studio');
}
function storeFor(c){
  const root=safeDirectory(rootFor(c));const st=fs.lstatSync(root);
  if(process.platform==='linux'&&(st.uid!==c.foremanUid||(st.mode&0o077)))throw fail('E_STUDIO_OWNER');
  return new StudioStore(root);
}
function paired(c,input){
  const p=json(c.foremanPairingFile||path.join(c.foremanHome,'relay-pairing.json'),65536);
  if(p.ownerId!==input.ownerId||p.deviceId!==input.deviceId)throw fail('E_AUTH_IDENTITY');
  return {ownerId:p.ownerId,deviceId:p.deviceId};
}
function ownedTree(root,uid,gid){
  safeDirectory(root);for(const e of fs.readdirSync(root,{withFileTypes:true})){
    const f=path.join(root,e.name),s=fs.lstatSync(f);if(s.isSymbolicLink()||!s.isDirectory()&&(!s.isFile()||s.nlink!==1))throw fail('E_STUDIO_SOURCE_LINK');
    if(s.isDirectory())ownedTree(f,uid,gid);else{fs.chownSync(f,uid,gid);fs.chmodSync(f,s.mode&0o111?0o700:0o600);}
  }fs.chownSync(root,uid,gid);fs.chmodSync(root,0o700);
}
function resolveContext(c,input,toolId){
  const scope=paired(c,input),store=storeFor(c),v=input.studio;
  if(!v||Object.keys(v).sort().join(',')!=='contextId,executionId,fence,projectId,workspaceId')throw fail('E_STUDIO_CONTEXT');
  const e=store.assertExecution(scope,v.executionId,v.fence),context=store.read().contexts.find(x=>x.contextId===v.contextId);
  if(!context||context.projectId!==v.projectId||context.workspaceId!==v.workspaceId||context.sessionId!==input.sessionId||context.toolId!==toolId||e.contextId!==context.contextId||e.projectId!==context.projectId||e.permissionMode!==input.permissionMode||input.permissionMode==='full')throw fail('E_STUDIO_CONTEXT');
  return {scope,store,execution:e,context,workspace:store.workspace(scope,context.projectId,context.workspaceId),project:store.get(scope,context.projectId)};
}
function formalBuild(c,input,options={}){
  const v=resolveContext(c,input,input.toolId);if(!v.project.appId)throw fail('E_STUDIO_APP_REQUIRED');
  const buildId=makeId('build');v.store.transaction(s=>{v.store.assertExecution(v.scope,v.execution.executionId,v.execution.fence);
    if(s.builds.some(b=>b.projectId===v.project.projectId&&b.state==='building'))throw fail('E_STUDIO_BUILD_BUSY');
    s.builds.push({buildId,scope:v.project.scope,projectId:v.project.projectId,workspaceId:v.workspace.workspaceId,executionId:v.execution.executionId,fence:v.execution.fence,state:'building',createdAt:Date.now(),helperPid:process.pid,helperStart:processStart(process.pid)});return null;});
  try{return buildInSandbox(c,input,{...options,buildId});}
  catch(error){v.store.transaction(s=>{const b=s.builds.find(b=>b.buildId===buildId);if(b?.state==='building'){b.state='failed';b.code=error.code||'E_STUDIO_BUILD';b.finishedAt=Date.now();}return null;});throw error;}
}
function buildInSandbox(c,input,{runner=spawnSync,buildId}={}){
  const v=resolveContext(c,input,input.toolId),{scope,store,workspace,project,execution}=v;
  if(!project.appId)throw fail('E_STUDIO_APP_REQUIRED');
  const snapshot=frozenCheckpoint(c,input,{runner,full:true});
  const frozen=store.snapshot(scope,project.projectId,snapshot.snapshotId),base=path.join(store.root,'builds',buildId);safeDirectory(base,true);
  const work=path.join(base,'work');copySource(frozen.path,work);ownedTree(work,c.aiUid,c.aiGid);
  const home=path.join(base,'home');safeDirectory(home,true);ownedTree(home,c.aiUid,c.aiGid);
  const cache=c.studioBuildTools||path.join(c.foremanHome,'.hvigor/wrapper/tools');safeDirectory(cache);
  const cacheOwner=fs.statSync(cache),cacheUid=c.studioBuildToolsUid??c.foremanUid,cacheGid=c.studioBuildToolsGid??c.foremanGid;
  if(![0,cacheUid].includes(cacheOwner.uid)||(cacheOwner.mode&0o002)||(cacheOwner.mode&0o020)&&cacheOwner.gid!==cacheGid)throw fail('E_STUDIO_BUILD_CACHE');
  const localCache=path.join(home,'.hvigor/wrapper/tools');copyBuildTools(cache,localCache,c.aiUid,c.aiGid,cacheUid,cacheGid);ownedTree(home,c.aiUid,c.aiGid);
  // Fixed build command, isolated source copy, no CLI HOME, provider credentials,
  // factory socket, host root, signature inputs or container-control socket.
  if(!c.sdkHome||!c.javaHome||!/^(?:sha256:)?[a-f0-9]{64}$/.test(c.aiImage||''))throw fail('E_STUDIO_BUILD_CONFIG');
  const container='hm-studio-'+buildId;
  store.transaction(s=>{store.assertExecution(scope,execution.executionId,execution.fence);const b=s.builds.find(b=>b.buildId===buildId);if(!b||b.state!=='building')throw fail('E_STUDIO_REVOKED');b.snapshotId=snapshot.snapshotId;return null;});
  const args=['run','--name',container,'--pull=never','--rm','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
    '--pids-limit=256',...require('./workload-budget.cjs').containerResources('build'),'--cpus=2','--user',c.aiUid+':'+c.aiGid,
    '--mount',`type=bind,src=${work},dst=/work,rw`,'--mount',`type=bind,src=${c.sdkHome},dst=/sdk,ro`,
    '--mount',`type=bind,src=${c.javaHome},dst=/java,ro`,'--mount',`type=bind,src=${path.dirname(c.trustedNodeBin)},dst=/runtime,ro`,
    '--mount',`type=bind,src=${home},dst=/home/build,rw`,'--mount',`type=bind,src=${localCache},dst=/home/build/.hvigor/wrapper/tools,ro`,
    '--tmpfs','/tmp:rw,nosuid,nodev,size=256m,mode=1777','--workdir','/work/project','--env','HOME=/home/build','--env','npm_config_offline=true',
    '--env','DEVECO_HOME=/sdk','--env','DEVECO_SDK_HOME=/sdk/sdk','--env','JAVA_HOME=/java',
    '--env','PATH=/java/bin:/runtime/bin:/sdk/ohpm/bin:/usr/local/bin:/usr/bin:/bin','--entrypoint','/runtime/bin/node',c.aiImage,
    '/sdk/hvigor/bin/hvigorw.js','assembleHap','--mode','module','-p','product=default','--no-daemon'];
  for(const [relative,pattern]of [['conf/security/java.security',/^(\/etc\/java-[0-9]+-openjdk)\//],['lib/security/cacerts',/^(\/etc\/ssl\/certs\/java)\//]]){
    const file=path.join(c.javaHome,relative);if(!fs.existsSync(file))continue;const match=pattern.exec(fs.realpathSync(file));if(!match)continue;
    const st=fs.lstatSync(match[1]);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==0||(st.mode&0o022))throw fail('E_STUDIO_BUILD_CONFIG');
    args.splice(args.indexOf('--entrypoint'),0,'--mount',`type=bind,src=${match[1]},dst=${match[1]},ro`);
  }
  const result=runner('/usr/bin/podman',args,{encoding:'utf8',timeout:600000,maxBuffer:2*1024*1024,shell:false,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
  const diagnostic=String((result.stdout||'')+'\n'+(result.stderr||'')).slice(-4000);
  if(result.error||result.status!==0){store.transaction(s=>{const b=s.builds.find(b=>b.buildId===buildId);b.state='failed';return null;});atomic(path.join(base,'failure.json'),{buildId,snapshotId:snapshot.snapshotId,code:'E_STUDIO_BUILD',diagnostic});throw Object.assign(fail('E_STUDIO_BUILD'),{diagnostic});}
  store.assertExecution(scope,execution.executionId,execution.fence);
  const exported=exportHap(c,work,'project','entry/build/default/outputs/default/entry-default-unsigned.hap',project.source?.kind!=='imported');
  const receipt={buildId,scope:project.scope,projectId:project.projectId,workspaceId:workspace.workspaceId,appId:project.appId,
    executionId:execution.executionId,fence:execution.fence,snapshotId:snapshot.snapshotId,sourceSha256:snapshot.sha256,...exported,state:'completed',createdAt:Date.now()};
  store.transaction(s=>{s.builds[s.builds.findIndex(b=>b.buildId===buildId)]=receipt;return null;});atomic(path.join(base,'receipt.json'),receipt);
  return {ok:true,buildId,snapshotId:snapshot.snapshotId,sourceSha256:snapshot.sha256,sha256:exported.sha256,bytes:exported.bytes,diagnostic};
}
function verifiedBuild(c,input,buildId){
  const v=resolveContext(c,input,input.toolId),b=v.store.read().builds.find(b=>b.buildId===buildId&&b.scope===v.project.scope);
  if(!b||b.state!=='completed'||b.projectId!==v.project.projectId||b.workspaceId!==v.workspace.workspaceId||b.appId!==v.project.appId||b.executionId!==v.execution.executionId||b.fence!==v.execution.fence)throw fail('E_STUDIO_BUILD_RECEIPT');
  const recorded=json(path.join(v.store.root,'builds',b.buildId,'receipt.json'));if(digest(JSON.stringify(recorded))!==digest(JSON.stringify(b)))throw fail('E_STUDIO_BUILD_RECEIPT');
  return {...(b.iconDataUri?{iconDataUri:b.iconDataUri}:{}),artifact:b.artifact,bytes:b.bytes,sha256:b.sha256,buildId:b.buildId,snapshotId:b.snapshotId,projectId:b.projectId};
}
function frozenCheckpoint(c,input,{runner=spawnSync,full=false}={}){
  const v=resolveContext(c,input,input.toolId),name=v.execution.containerName;
  if(!/^hm-conversation-[a-f0-9]{20}$/.test(name||''))throw fail('E_STUDIO_CONTAINER');
  const label=runner('/usr/bin/podman',['inspect','--format','{{index .Config.Labels "io.harmony.execution"}}',name],{encoding:'utf8',timeout:6000});
  if(label.status!==0||String(label.stdout).trim()!==v.execution.executionId)throw fail('E_STUDIO_CONTAINER');
  const paused=runner('/usr/bin/podman',['pause',name],{timeout:6000,stdio:'ignore'});if(paused.status!==0)throw fail('E_STUDIO_SNAPSHOT_BUSY');
  try{v.store.assertExecution(v.scope,v.execution.executionId,v.execution.fence);const p=v.store.checkpoint(v.scope,v.project.projectId,v.workspace.workspaceId,{executionId:v.execution.executionId,fence:v.execution.fence});
    return full?p:{snapshotId:p.snapshotId,sha256:p.sha256,bytes:p.bytes,fileCount:p.files.length};
  }finally{const result=runner('/usr/bin/podman',['unpause',name],{timeout:6000,stdio:'ignore'});if(result.status!==0)throw fail('E_STUDIO_SNAPSHOT_BUSY');}
}
// The only global HOME inputs copied into a new execution HOME are recognized
// login/config files. Native sessions, history, project caches and logs are never
// copied. These login files remain readable to a same-UID CLI shell; this is not
// a claim of credential isolation from that CLI.
function isolatedHome(c,base,source){
  const target=path.join(base,'home');
  safeDirectory(target,true);fs.chownSync(target,c.aiUid,c.aiGid);
  const files=['.codebuddy.json','.codebuddy/auth.json','.codebuddy/credentials.json','.config/codebuddy/auth.json','.config/codebuddy/credentials.json',
    '.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info',
    '.qwen/oauth_creds.json','.qwen/settings.json','.gemini/oauth_creds.json','.gemini/settings.json'];
  for(const rel of files){const from=path.join(source,rel);if(!fs.existsSync(from))continue;let at=source;
    for(const p of rel.split('/')){at=path.join(at,p);if(fs.lstatSync(at).isSymbolicLink())throw fail('E_STUDIO_AUTH_PATH');}
    const st=fs.lstatSync(from);if(!st.isFile()||st.nlink!==1||st.size>65536)throw fail('E_STUDIO_AUTH_PATH');
    const to=path.join(target,rel);safeDirectory(path.dirname(to),true);if(fs.existsSync(to)){const old=fs.lstatSync(to);if(old.isSymbolicLink()||!old.isFile()||old.nlink!==1)throw fail('E_STUDIO_AUTH_PATH');}
    const temp=to+'.'+crypto.randomBytes(8).toString('hex');fs.copyFileSync(from,temp,fs.constants.COPYFILE_EXCL);fs.chmodSync(temp,0o600);fs.chownSync(temp,c.aiUid,c.aiGid);fs.renameSync(temp,to);
  }ownedTree(target,c.aiUid,c.aiGid);return target;
}
function stopContainer(name,runner=spawnSync,diagnostic=()=>{}){
  if(!/^(?:hm-conversation-[a-f0-9]{20}|hm-studio-build-[a-f0-9]{24})$/.test(name))throw fail('E_STUDIO_CONTAINER');
  const stopped=runner('/usr/bin/podman',['stop','--time','2',name],{timeout:8000,stdio:'ignore'}),deadline=Date.now()+4000;
  for(;;){const exists=runner('/usr/bin/podman',['container','exists',name],{timeout:2000,stdio:'ignore'});
    if(exists.status===1)return true;
    const result=exists.status===0?runner('/usr/bin/podman',['inspect','--format','{{.State.Running}}',name],{timeout:2000,encoding:'utf8',stdio:['ignore','pipe','ignore']}):null;
    if(result?.status===0&&String(result.stdout).trim()==='false')return true;
    if(Date.now()>=deadline){diagnostic({stop:stopped.status,exists:exists.status,inspect:result?.status,running:String(result?.stdout||'').trim()});return false;}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
  }
}
function stopBuilds(c,input,runner=spawnSync){
  const scope=paired(c,input),store=storeFor(c),p=store.get(scope,input.studio.projectId);let stopped=true;
  for(const b of store.read().builds.filter(b=>b.projectId===p.projectId&&b.executionId===input.studio.executionId&&b.state==='building')){
    if(!/^build-[a-f0-9]{24}$/.test(b.buildId))throw fail('E_STUDIO_BUILD_RECEIPT');
    const exited=stopHelper(b)&&stopContainer('hm-studio-'+b.buildId,runner);stopped=exited&&stopped;
    if(exited)store.transaction(s=>{const record=s.builds.find(x=>x.buildId===b.buildId);if(record?.state==='building'){record.state='failed';record.code='E_STUDIO_BUILD_INTERRUPTED';record.finishedAt=Date.now();}return null;});
  }return stopped;
}
function processStart(pid){try{const text=fs.readFileSync('/proc/'+pid+'/stat','utf8');return text.slice(text.lastIndexOf(')')+2).split(' ')[19];}catch{return null;}}
function copyBuildTools(root,target,uid,gid,cacheUid,cacheGid){
  safeDirectory(root);let bytes=0,count=0;
  function walk(from,to,ancestors=new Set()){
    const actual=fs.realpathSync(from);if(actual!==root&&!actual.startsWith(root+path.sep)||ancestors.has(actual))throw fail('E_STUDIO_BUILD_CACHE');
    const st=fs.statSync(actual);if(++count>50000||![0,cacheUid].includes(st.uid)||(st.mode&0o002)||(st.mode&0o020)&&st.gid!==cacheGid)throw fail('E_STUDIO_BUILD_CACHE');
    if(st.isDirectory()){safeDirectory(to,true);fs.chownSync(to,uid,gid);const seen=new Set([...ancestors,actual]);for(const e of fs.readdirSync(actual))walk(path.join(actual,e),path.join(to,e),seen);return;}
    if(!st.isFile()||st.nlink!==1||(bytes+=st.size)>256*1024*1024)throw fail('E_STUDIO_BUILD_CACHE');
    fs.copyFileSync(actual,to,fs.constants.COPYFILE_EXCL);fs.chownSync(to,uid,gid);fs.chmodSync(to,st.mode&0o111?0o500:0o400);
  }walk(root,target);
}
function stopHelper(record){
  if(!record.helperPid)return true;
  if(!Number.isSafeInteger(record.helperPid)||record.helperPid<=1||record.helperPid===process.pid||!record.helperStart)throw fail('E_STUDIO_HELPER');
  if(processStart(record.helperPid)!==record.helperStart)return true;
  const st=fs.statSync('/proc/'+record.helperPid);if(st.uid!==0)throw fail('E_STUDIO_HELPER');
  process.kill(record.helperPid,'SIGTERM');const deadline=Date.now()+10000;
  while(processStart(record.helperPid)===record.helperStart&&Date.now()<deadline)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  return processStart(record.helperPid)!==record.helperStart;
}
function reconcile(c,input){
  const scope=paired(c,input),store=storeFor(c),e=store.executions(scope).find(e=>e.executionId===input.executionId);
  if(!e||e.state!=='quarantined')throw fail('E_STUDIO_STATE');
  if(!stopHelper(e))throw fail('E_STUDIO_EXIT_UNKNOWN');
  for(const b of store.read().builds.filter(b=>b.executionId===e.executionId&&b.state==='building')){
    if(!stopHelper(b)||!stopContainer('hm-studio-'+b.buildId))throw fail('E_STUDIO_EXIT_UNKNOWN');
  }
  if(e.containerName&&!stopContainer(e.containerName))throw fail('E_STUDIO_EXIT_UNKNOWN');
  return store.reconcileExited(scope,e.executionId,e.fence,true);
}
function reconcileCoordinator(c,input){
 const scope=paired(c,input),store=storeFor(c);if(typeof input.sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.sessionId))throw fail('E_STUDIO_INPUT');
 const key=require('./studio-store.cjs').scopeKey(scope)+':'+input.sessionId,record=store.read().coordinators?.[key];if(!record||record.state!=='quarantined')throw fail('E_STUDIO_STATE');
 if(!stopHelper(record)||record.containerName&&!stopContainer(record.containerName))throw fail('E_STUDIO_EXIT_UNKNOWN');
 store.transaction(s=>{delete s.coordinators[key];return null;});return {sessionId:input.sessionId,exited:true};
}
module.exports={rootFor,storeFor,paired,resolveContext,ownedTree,formalBuild,verifiedBuild,frozenCheckpoint,isolatedHome,stopContainer,stopBuilds,processStart,reconcile,reconcileCoordinator};
