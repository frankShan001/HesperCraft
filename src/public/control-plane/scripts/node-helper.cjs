'use strict';
// Root-owned, stdin-only helper. Never accept commands, paths or Unix identities
// from HTTP callers; npm and AI execute in distinct unprivileged boundaries.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const {spawn, spawnSync} = require('node:child_process');
const tools = require('../src/tools/index.cjs');
const {supportedAgentTools,buildInvocation,parseOutput}=require('../src/agent-cli.cjs');
const {factoryToolIds}=require('../src/tool-capabilities.cjs');
const {discover:discoverCodeBuddyModels}=require('../src/codebuddy-models.cjs');
const CONFIG = '/etc/harmony-node/executor.json';
const fail = code => Object.assign(new Error(code), {code});
const CONTROL_OPERATIONS = new Set(['tool.reuse','tool.install','tool.plan','tool.probe','node.status','profile.activate','profile.prepare',
  'ai.status','ai.checks','ai.test','agent.availability','codearts.check','codearts.test','auth.start','auth.status','auth.cancel',
  'signing.start','signing.status','signing.cancel','signing.callback','signing.account',
  'phone.status','phone.start','phone.issue','console.read','agc.status','agc.save','agc.check','relay.enroll','push.status','push.start','push.poll','push.configure','git.identity','devices.resolve']);
const FOREMAN_OPERATIONS = new Set(['ai.status','ai.capabilities','agent.availability','ai.run','git.credential','agent.open','studio.build','studio.checkpoint','devices.resolve','devices.observe','devices.list','devices.signing']);

function gitIdentity(c) {
  if(typeof c.foremanHome!=='string'||!path.isAbsolute(c.foremanHome)||!Number.isSafeInteger(c.foremanUid))throw fail('E_GIT_IDENTITY');
  const file=c.foremanPairingFile??path.join(c.foremanHome,'relay-pairing.json');
  if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file)throw fail('E_GIT_IDENTITY');
  const s=regular(file,{limit:65536});
  if(s.uid!==c.foremanUid||(s.mode&0o777)!==0o600)throw fail('E_GIT_IDENTITY');
  const value=readJson(file,{limit:65536}),ownerId=value?.ownerId;
  if(typeof ownerId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(ownerId))throw fail('E_GIT_IDENTITY');
  return {ownerId};
}
async function gitCredential(c,input) {
  exact(input,['op','ownerId','accountId','platform','repositoryId','capability']);
  if(input.ownerId!==gitIdentity(c).ownerId)throw fail('E_GIT_IDENTITY');
  const dir=c.controlStateDir||'/var/lib/harmony-node/control';
  if(!path.isAbsolute(dir)||path.resolve(dir)!==dir||!Number.isSafeInteger(c.controlUid))throw fail('E_GIT_STATE');
  const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==c.controlUid||(s.mode&0o077))throw fail('E_GIT_STATE');
  const script=path.join(__dirname,'git-credential.cjs');regular(script,{rootOnly:true});
  return await new Promise((resolve,reject)=>{
    const child=spawn(path.join(c.trustedNodeBin,'node'),[script],{uid:c.controlUid,gid:s.gid,cwd:dir,stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});let output='',done=false;
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(fail('E_GIT_TIMEOUT'));},15000);
    function finish(e,v){if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v);}
    child.stdout.on('data',chunk=>{output+=chunk;if(output.length>65536){child.kill();finish(fail('E_GIT_OUTPUT'));}});child.on('error',()=>finish(fail('E_GIT_EXECUTOR')));child.on('close',code=>{try{const v=JSON.parse(output);if(code!==0||v.ok!==true){const reason=v?.error?.code;return finish(fail(/^E_GIT_[A-Z0-9_]{1,50}$/.test(reason||'')?reason:'E_GIT_CREDENTIAL'));}finish(null,v.data);}catch{finish(fail('E_GIT_CREDENTIAL'));}});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({dir,ownerId:input.ownerId,accountId:input.accountId,platform:input.platform}));
  });
}

// sudo supplies SUDO_UID itself; an unprivileged process cannot invoke main()
// directly. Root remains the host administrator; service callers have narrower
// roles even though they use the same fixed executable.
function authorizeCaller(operation,c,env=process.env) {
  const raw=env.SUDO_UID;
  if(raw===undefined) {
    if(env.SUDO_USER!==undefined)throw fail('E_HELPER_CALLER');
    return 'host';
  }
  if(!/^(?:0|[1-9][0-9]{0,9})$/.test(raw))throw fail('E_HELPER_CALLER');
  const uid=Number(raw);
  if(uid===0)return 'host';
  const control=Number.isSafeInteger(c.controlUid)&&c.controlUid>0&&uid===c.controlUid;
  const foreman=Number.isSafeInteger(c.foremanUid)&&c.foremanUid>0&&uid===c.foremanUid;
  if(control&&foreman)throw fail('E_HELPER_CALLER');
  if(control&&CONTROL_OPERATIONS.has(operation))return 'control';
  if(foreman&&FOREMAN_OPERATIONS.has(operation))return 'foreman';
  throw fail('E_HELPER_CALLER');
}

function regular(file, {rootOnly=false, limit=8*1024*1024}={}) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink!==1 || stat.size>limit ||
      (rootOnly && (stat.uid!==0 || (process.platform==='linux' && (stat.mode&0o022))))) throw fail('E_HELPER_FILE');
  return stat;
}
function readJson(file, options) { regular(file,options); return JSON.parse(fs.readFileSync(file,'utf8')); }
function loadConfig(file=CONFIG) {
  let cursor=path.parse(file).root;
  for (const part of path.resolve(file).slice(cursor.length).split(path.sep)) {
    cursor=path.join(cursor,part);const s=fs.lstatSync(cursor);
    if(s.isSymbolicLink() || s.uid!==0 || (s.mode&0o022)) throw fail('E_HELPER_CONFIG');
  }
  const c=readJson(file,{rootOnly:true,limit:16384});
  for(const key of ['repoRoot','installRoot','trustedNodeBin','aiHome','activeProfileFile'])
    if(typeof c[key]!=='string'||!path.isAbsolute(c[key]))throw fail('E_HELPER_CONFIG');
  for(const key of ['installerUid','installerGid','aiUid','aiGid'])
    if(!Number.isSafeInteger(c[key])||c[key]<1)throw fail('E_HELPER_CONFIG');
  if(c.installerUid===c.aiUid)throw fail('E_HELPER_CONFIG');
  return c;
}
function put(file,value) {
  const dir=path.dirname(file),s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(process.platform==='linux' && (s.mode&0o022)))throw fail('E_HELPER_FILE');
  if(fs.existsSync(file))regular(file,{rootOnly:true});
  const tmp=file+'.'+crypto.randomBytes(12).toString('hex')+'.tmp';
  const fd=fs.openSync(tmp,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(tmp,file);
}
function taskCounts(c) {
  const out={queued:0,running:0,succeeded:0,failed:0};
  const file=c.foremanTaskFile||path.join(c.repoRoot,'local/jobs/tasks.json');
  if(!fs.existsSync(file))return out;
  const data=readJson(file);if(!Array.isArray(data.tasks))throw fail('E_NODE_TASK_STATE');
  for(const task of data.tasks)if(Object.hasOwn(out,task.state))out[task.state]++;
  return out;
}
function assertIdle(c){const s=taskCounts(c);if(s.queued||s.running)throw fail('E_NODE_BUSY');}
function context(c){return {installRoot:c.installRoot,installerUid:c.installerUid,
  installerGid:c.installerGid,trustedNodeBin:c.trustedNodeBin,installTimeoutMs:300000};}
function profile(c) {
  if(!fs.existsSync(c.activeProfileFile))return null;
  const p=readJson(c.activeProfileFile,{rootOnly:true,limit:8192});
  if(!p || !/^[A-Za-z0-9_-]{1,48}$/.test(p.id||'') ||
      !tools.listTools().some(t=>t.id===p.toolId) || typeof p.model!=='string' ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(p.version||''))throw fail('E_AI_PROFILE');
  return p;
}
function bindings(p){return {profileId:p.id,toolId:p.toolId,version:p.version,model:p.model,...(p.endpoint?{endpoint:p.endpoint}:{}),
  credentialsRef:p.credentialsRef||null,snapshotSha256:p.snapshotSha256};}
function credentialRevision(c,p){if(!p.credentialsRef)return null;const f=path.join(c.stateDir,'secrets',p.credentialsRef);regular(f,{limit:8192});const s=fs.lstatSync(f);return `${s.ino}:${s.mtimeMs}:${s.size}`;}
function credentialDigest(c,p){const value=credentials(c,p);return value===null?null:crypto.createHash('sha256').update(value,'utf8').digest('hex');}
function credentialMatches(c,p){
  return (p.credentialsRevision||null)===credentialRevision(c,p)&&
    (!Object.hasOwn(p,'credentialsDigest')||p.credentialsDigest===credentialDigest(c,p));
}
// This file is writable only by the privileged helper. Retain a bounded history
// for already queued tasks, and keep only the most recent revision selectable.
function snapshotFile(c){return path.join(path.dirname(c.activeProfileFile),'ai-profile-snapshots.json');}
function snapshots(c){
  const file=snapshotFile(c);if(!fs.existsSync(file))return {version:1,profiles:{}};
  const value=readJson(file,{rootOnly:true,limit:2*1024*1024});
  if(value?.version!==1||!value.profiles||typeof value.profiles!=='object'||Array.isArray(value.profiles))throw fail('E_AI_PROFILE');
  return value;
}
function saveSnapshot(c,p){
  const value=snapshots(c),ids=Object.keys(value.profiles);
  if(!Object.hasOwn(value.profiles,p.id)&&ids.length>=128)throw fail('E_AI_PROFILE_LIMIT');
  const previous=Array.isArray(value.profiles[p.id])?value.profiles[p.id]:[];
  Object.defineProperty(value.profiles,p.id,{value:[p,...previous.filter(x=>x.snapshotSha256!==p.snapshotSha256)].slice(0,8),enumerable:true,writable:true,configurable:true});
  put(snapshotFile(c),value);
}
function snapshotFor(c,selection){
  if(!selection||!/^[A-Za-z0-9_-]{1,48}$/.test(selection.profileId||'')||!/^[a-f0-9]{64}$/.test(selection.snapshotSha256||''))throw fail('E_AI_PROFILE_CHANGED');
  const active=profile(c), entries=snapshots(c).profiles[selection.profileId];
  const p=(Array.isArray(entries)?entries:[]).find(x=>x.snapshotSha256===selection.snapshotSha256)||
    (active?.id===selection.profileId&&active.snapshotSha256===selection.snapshotSha256?active:null);
  let validCredentials;try{validCredentials=p&&credentialMatches(c,p);}catch{throw fail('E_AI_PROFILE_CHANGED');}
  const modelAllowed=p&&(p.model===selection.model||p.models?.includes(selection.model)||p.toolId==='codebuddy'&&p.model==='default'&&!p.endpoint&&cachedModels(c,p)?.models.some(x=>x.model===selection.model));
  if(!p||p.id!==selection.profileId||p.toolId!==selection.toolId||!modelAllowed||
     !validCredentials||!runtimeAllowed(c,p.toolId,p.version))throw fail('E_AI_PROFILE_CHANGED');
  const {snapshotSha256,...raw}=p;
  if(crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex')!==snapshotSha256)throw fail('E_AI_PROFILE_CHANGED');
  return p.model===selection.model?p:{...p,model:selection.model};
}
function modelsFile(c){return path.join(path.dirname(c.activeProfileFile),'ai-model-catalog.json');}
function cachedModels(c,p){
  if(Array.isArray(p.models)&&p.models.length)return {snapshotSha256:p.snapshotSha256,version:p.version,currentModelId:p.model,models:p.models.map(model=>({model,name:model,images:false}))};
  try{const value=readJson(modelsFile(c),{rootOnly:true,limit:1024*1024});const item=value.profiles?.[p.id];
    return item?.snapshotSha256===p.snapshotSha256&&item.version===p.version&&Array.isArray(item.models)?item:null;
  }catch{return null;}
}
async function refreshModels(c,p,discover){
  if(p.models?.length)return cachedModels(c,p);
  if(p.toolId!=='codebuddy'||p.model!=='default'||p.endpoint)return null;
  const old=cachedModels(c,p);if(old&&Date.now()-old.checkedAt<15*60000)return old;
  if(!c.aiHome||!c.installRoot)return old;
  let name;
  try {
    const runtime=runtimeCommand(c,p.toolId,p.version),home=runtimeHome(c,p.toolId);name='hm-models-'+crypto.randomBytes(8).toString('hex');
    const args=['run','--pull=never','--rm','-i','--name',name,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128',...require('../src/workload-budget.cjs').containerResources('probe'),'--user',`${c.aiUid}:${c.aiGid}`,
      '--mount',`type=bind,src=${home},dst=/home/ai,rw`,'--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,
      '--mount',`type=bind,src=${path.dirname(c.trustedNodeBin)},dst=/runtime,ro`,'--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--workdir','/tmp',
      '--env','HOME=/home/ai','--env','CODEBUDDY_INTERNET_ENVIRONMENT=internal','--env','DISABLE_AUTOUPDATER=1','--entrypoint',runtime.entrypoint,c.aiImage,...runtime.prefix,
      '--acp','--no-session-persistence','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}'];
    const result=await (discover||discoverCodeBuddyModels)({command:'/usr/bin/podman',args});
    let value;try{value=readJson(modelsFile(c),{rootOnly:true,limit:1024*1024});}catch{value={version:1,profiles:{}};}
    value.profiles[p.id]={...result,snapshotSha256:p.snapshotSha256,version:p.version,checkedAt:Date.now()};put(modelsFile(c),value);return value.profiles[p.id];
  }catch{return old;}
  finally{if(name)spawnSync('/usr/bin/podman',['rm','-f',name],{timeout:6000,stdio:'ignore'});}
}
async function aiCapabilities(c,{checkRuntime=runtimeCommand,discoverModels}={}){
  const active=profile(c),all=snapshots(c).profiles,latest=Object.values(all).map(x=>Array.isArray(x)?x[0]:null).filter(Boolean).map(p=>active?.id===p.id?active:p);
  const checked=new Set();const check=(p)=>{const key=p.toolId+'@'+p.version;if(!checked.has(key)){checkRuntime(c,p.toolId,p.version);checked.add(key);}};
  if(active&&!latest.some(x=>x.id===active.id))latest.push(active);
  const choices=[];
  for(const p of latest){try{
    if(!factoryToolIds.includes(p.toolId)||!runtimeAllowed(c,p.toolId,p.version)||!credentialMatches(c,p))continue;
    snapshotFor(c,{profileId:p.id,toolId:p.toolId,model:p.model,snapshotSha256:p.snapshotSha256});
    check(p);
    const catalog=await refreshModels(c,p,discoverModels);
    const models=catalog?.models?.length?catalog.models:[{model:p.model,name:p.model==='default'?'自动选择':p.model,images:p.toolId==='codebuddy'}];
    for(const model of models)choices.push({...model,profileId:p.id,toolId:p.toolId,snapshotSha256:p.snapshotSha256,default:active?.id===p.id&&active.snapshotSha256===p.snapshotSha256&&model.model===(catalog?.currentModelId||p.model)});
  }catch{}}
  let defaultSelection=null;
  if(active&&factoryToolIds.includes(active.toolId))try{const catalog=cachedModels(c,active);const selected={profileId:active.id,toolId:active.toolId,model:catalog?.currentModelId||active.model,snapshotSha256:active.snapshotSha256};snapshotFor(c,selected);check(active);defaultSelection=selected;}catch{}
  return {choices,defaultSelection};
}
function modelCheckKey(p){return crypto.createHash('sha256').update(JSON.stringify([p.id,p.toolId,p.version,p.model,p.models||null,p.endpoint||null,p.credentialsRef||null,p.credentialsRevision||null,p.credentialsDigest||null])).digest('hex');}
function savedModelStatus(saved,p){const check=saved.checks?.[modelCheckKey(p)];if(check){const {snapshotSha256,...raw}=p;if(check.snapshotSha256===snapshotSha256||crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex')===snapshotSha256)return check;return null;}const old=saved.profiles?.[p.id]||saved;return old?.snapshotSha256===p.snapshotSha256&&old.model===p.model?old:null;}
function aiStatus(c) {
  const p=profile(c);if(!p)return {status:'not_configured',configured:false,authorized:null,ready:false};
  let last=null;try{last=savedModelStatus(readJson(aiStatusPath(c),{rootOnly:true,limit:262144}),p);}catch{}
  let credentialsMatch=false;try{credentialsMatch=credentialMatches(c,p);}catch{}
  const matching=credentialsMatch&&!!last;
  const ready=!!(matching&&last.ready&&Number.isFinite(Date.parse(last.checkedAt)));
  return {status:ready?'ready':'configured',configured:true,...bindings(p),authorized:matching?last.authorized:null,ready,
    ...(matching?{lastCheckedAt:last.checkedAt,lastOutcome:last.ready?'succeeded':'failed',...(last.lastSuccessfulAt?{lastSuccessfulAt:last.lastSuccessfulAt}:{}),...(last.errorCode?{lastErrorCode:last.errorCode}:{})}:{})};
}
function aiStatusPath(c){return c.aiStatusFile||path.join(path.dirname(c.activeProfileFile),'ai-status.json');}
function aiChecks(c){
 let saved;try{saved=readJson(aiStatusPath(c),{rootOnly:true,limit:262144});}catch{return {checks:{}};}
 const latest=Object.values(snapshots(c).profiles).map(v=>v?.[0]).filter(Boolean),active=profile(c);if(active&&!latest.some(p=>p.id===active.id))latest.push(active);const checks={};
 for(const p of latest){try{if(!credentialMatches(c,p))continue;const candidates=[...Object.values(saved.checks||{}),saved.profiles?.[p.id],saved].filter(v=>v?.profileId===p.id&&Number.isFinite(Date.parse(v.checkedAt))).sort((a,b)=>Date.parse(b.checkedAt)-Date.parse(a.checkedAt));
  for(const value of candidates){if(!(value.model===p.model||p.models?.includes(value.model)||p.toolId==='codebuddy'&&p.model==='default'&&cachedModels(c,p)?.models?.some(m=>m.model===value.model)))continue;const bound=savedModelStatus(saved,{...p,model:value.model});if(!bound||bound.checkedAt!==value.checkedAt)continue;checks[p.id]={...bound,modelOptions:p.models||[p.model]};break;}
 }catch{}}
 return {checks};
}
function authorizationFailure(error){return ['E_AI_UNAUTHORIZED','E_AI_AUTH_REQUIRED','E_AUTH_REQUIRED','E_AUTH_UNAUTHORIZED'].includes(error?.code);}
function authDiagnostic(stderr){
  // The raw CLI diagnostic stays in this process; only this fixed error code
  // crosses the helper boundary. A 403 can be quota or policy, not login.
  return /\b401\s+Unauthorized\b|\bUnauthorized\s*\(?401\)?\b|\b(?:invalid|expired|revoked)\s+(?:api[ -]?key|access[ -]?token)\b|\b(?:authentication|login)\s+(?:is\s+)?required\b|\bplease\s+(?:log\s*in|sign\s*in)\b/i.test(stderr);
}
function recordAiStatus(c,p,{authorized,ready,errorCode}){
  // Store the tested identity/model, not whichever profile happens to be active
  // when a delayed response arrives. Activation may reuse an exact verified binding.
  let current,registered;
  try{current=profile(c);registered=current?.id===p.id&&current.snapshotSha256===p.snapshotSha256||snapshots(c).profiles[p.id]?.some(v=>v.snapshotSha256===p.snapshotSha256);if(!registered||!credentialMatches(c,p))return false;}catch{return false;}
  let saved={};try{saved=readJson(aiStatusPath(c),{rootOnly:true,limit:262144});}catch{}
  const previous=savedModelStatus(saved,p),now=new Date().toISOString(),value={...bindings(p),authorized:authorized===null?previous?.authorized??null:authorized,ready,checkedAt:now,
    ...(ready?{lastSuccessfulAt:now}:previous?.lastSuccessfulAt?{lastSuccessfulAt:previous.lastSuccessfulAt}:{}),
    ...(typeof errorCode==='string'&&/^E_[A-Z0-9_]{1,60}$/.test(errorCode)?{errorCode}:{})};
  const checks={...(saved.checks||{}),[modelCheckKey(p)]:value},entries=Object.entries(checks).sort((a,b)=>Date.parse(b[1].checkedAt)-Date.parse(a[1].checkedAt)).slice(0,128);
  const isCurrent=current&&modelCheckKey(current)===modelCheckKey(p),profiles={...(saved.profiles||{})};if(isCurrent)profiles[p.id]=value;
  put(aiStatusPath(c),{...saved,...(isCurrent?value:{}),profiles,checks:Object.fromEntries(entries)});return true;
}
function unit(name) {
  if(!/^[a-zA-Z0-9_.@-]+\.service$/.test(name))return {active:false,state:'unknown'};
  const r=spawnSync('/usr/bin/systemctl',['show','-p','ActiveState','-p','LoadState',name],{encoding:'utf8',timeout:3000,
    env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['ignore','pipe','ignore']});
  const state=/^ActiveState=(active|inactive|failed|activating)$/m.exec(r.stdout||'')?.[1] || 'unknown';
  const loadState=/^LoadState=(loaded|not-found|masked|error|bad-setting)$/m.exec(r.stdout||'')?.[1];
  return {active:state==='active',state,...(loadState?{loadState}:{})};
}
function nodeStatus(c) {
  const sdk=c.sdkHome||'/opt/command-line-tools';
  return {executionMode:'cloud',checkedAt:new Date().toISOString(),
    services:{foreman:unit(c.foremanService||'harmony-foreman.service'),
      relay:unit(c.relayService||'hm-tunnel.service'),control:unit(c.controlService||'harmony-control.service')},
    ai:aiStatus(c),build:{configured:fs.existsSync(path.join(sdk,'hvigor/bin/hvigorw.js'))},
    signing:{configured:typeof c.signingConfigured==='boolean'?c.signingConfigured:null},device:{status:'unknown'},taskCounts:taskCounts(c)};
}
function exact(value, keys) {
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).some(k=>!keys.includes(k)))throw fail('E_HELPER_INPUT');
}
function credentials(c,p) {
  if(!p.credentialsRef)return null;
  if(!/^[A-Za-z0-9_-]{1,48}$/.test(p.credentialsRef))throw fail('E_AI_CREDENTIALS');
  const dir=path.join(c.stateDir,'secrets');
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077))throw fail('E_AI_CREDENTIALS');
  const file=path.join(dir,p.credentialsRef);regular(file,{limit:8192});
  if(fs.lstatSync(file).mode&0o077)throw fail('E_AI_CREDENTIALS');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let value;
  try {
    const s=fs.fstatSync(fd),revision=`${s.ino}:${s.mtimeMs}:${s.size}`;
    if(!s.isFile()||s.nlink!==1||s.size>8192||(s.mode&0o077)||
      (Object.hasOwn(p,'credentialsRevision') && p.credentialsRevision!==revision))throw fail('E_AI_PROFILE_CHANGED');
    value=fs.readFileSync(fd,'utf8');
    if(credentialRevision(c,p)!==revision)throw fail('E_AI_PROFILE_CHANGED');
  } finally {fs.closeSync(fd);}
  if(!value||/[\r\n\0]/.test(value))throw fail('E_AI_CREDENTIALS');
  return value;
}
async function locked(c,action) {
  const file=path.join(c.installRoot,'.install.lock'),token=crypto.randomBytes(24).toString('hex');
  let fd;try{fd=fs.openSync(file,'wx',0o600);}catch{throw fail('E_NODE_BUSY');}
  const value=JSON.stringify({pid:process.pid,token});fs.writeFileSync(fd,value);fs.fsyncSync(fd);fs.closeSync(fd);
  let uncertain=false;
  try{return await action();}catch(e){uncertain=/TIMEOUT|CANCELLED|OUTPUT_LIMIT/.test(e.code||'');throw e;}
  finally{if(!uncertain){try{if(fs.readFileSync(file,'utf8')===value)fs.unlinkSync(file);}catch{}}}
}
function runtimeAllowed(c,toolId,version) {
  if(!supportedAgentTools.includes(toolId)||!Array.isArray(c.allowedRuntimeTools)||!c.allowedRuntimeTools.includes(toolId))return false;
  const evidence=c.runtimeToolEvidence?.[toolId];
  return !!(evidence && evidence.version===version && evidence.imageId===c.aiImage);
}
function runtimeHome(c,toolId) {
  // The CodeBuddy browser authorization already writes to the legacy AI HOME.
  // Other CLIs must not see its login state or one another's saved sessions.
  let home=c.aiHome;
  if(toolId!=='codebuddy'){
    const parent=path.join(path.dirname(c.aiHome),'ai-tool-homes');
    if(!fs.existsSync(parent))fs.mkdirSync(parent,{mode:0o700});
    const parentStat=fs.lstatSync(parent);
    if(!parentStat.isDirectory()||parentStat.isSymbolicLink()||parentStat.uid!==0||(parentStat.mode&0o077))throw fail('E_AI_HOME');
    home=path.join(parent,toolId);
    if(!fs.existsSync(home)){fs.mkdirSync(home,{mode:0o700});fs.chownSync(home,c.aiUid,c.aiGid);}
  }
  const stat=fs.lstatSync(home);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==c.aiUid||stat.gid!==c.aiGid||(stat.mode&0o077))throw fail('E_AI_HOME');
  return home;
}
// This exact native package was independently verified against the official npm
// package-lock SHA-512 and its ELF content. Unknown versions fail closed.
const CLAUDE_NATIVE=Object.freeze({version:'2.1.318',size:337814032,
  sha256:'708c77b204db30086ff6f1ed34577bda03e1be74ced80557cbf7b54249ebf0bd',
  integrity:'sha512-GX+7CUng2R5f7SsA2w0LaXlH2f62fRCFD/Z2SUexoeH3B0KfulKQt5DtY9NeD2Yp3VEBz6/k/xWSbGPUi6NV2A=='});
function runtimeCommand(c,toolId,version,policy=CLAUDE_NATIVE) {
  const tool=tools.listTools().find(t=>t.id===toolId);if(!tool)throw fail('E_LOCAL_VALIDATION_REQUIRED');
  if(toolId==='deepseek_harness'&&version!=='0.2.1-rc.5')throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const root=path.join(c.installRoot,toolId,'versions',version),normal=path.join(root,'bin',tool.executable);
  const resolved=fs.realpathSync(normal);if(!resolved.startsWith(root+path.sep))throw fail('E_AI_TOOL_PATH');
  const mounted=`/tools/${toolId}/versions/${version}`;
  if(toolId==='codearts'){require('./codearts-native.cjs').verifyFiles(c,version);return {entrypoint:mounted+'/bin/codearts',prefix:[]};}
  if(toolId!=='claude')return {entrypoint:'/runtime/bin/node',prefix:[`${mounted}/bin/${tool.executable}`]};
  if(version!==policy.version)throw fail('E_LOCAL_VALIDATION_REQUIRED');
  try {
    const main=JSON.parse(fs.readFileSync(path.join(root,'node_modules/@anthropic-ai/claude-code/package.json'),'utf8'));
    const native=JSON.parse(fs.readFileSync(path.join(root,'node_modules/@anthropic-ai/claude-code-linux-x64/package.json'),'utf8'));
    const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
    const mainEntry=lock?.packages?.['node_modules/@anthropic-ai/claude-code'];
    const entry=lock?.packages?.['node_modules/@anthropic-ai/claude-code-linux-x64'];
    if(main.name!=='@anthropic-ai/claude-code'||main.version!==version||main.bin?.claude!=='bin/claude.exe'||
      main.optionalDependencies?.['@anthropic-ai/claude-code-linux-x64']!==version||
      mainEntry?.version!==version||mainEntry.optionalDependencies?.['@anthropic-ai/claude-code-linux-x64']!==version||
      lock?.packages?.['']?.dependencies?.['@anthropic-ai/claude-code']!==version||
      native.name!=='@anthropic-ai/claude-code-linux-x64'||native.version!==version||
      !Array.isArray(native.os)||!native.os.includes('linux')||!Array.isArray(native.cpu)||!native.cpu.includes('x64')||
      !Array.isArray(native.libc)||!native.libc.includes('glibc')||
      entry?.version!==version||entry.integrity!==policy.integrity||
      entry.resolved!==`https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-${version}.tgz`)throw Error();
    const file=path.join(root,'node_modules/@anthropic-ai/claude-code-linux-x64/claude'),stat=fs.lstatSync(file),real=fs.realpathSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==policy.size||!real.startsWith(root+path.sep)||
      (process.platform==='linux'&&!(stat.mode&0o111)))throw Error();
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let header,hash=crypto.createHash('sha256');
    try {
      const opened=fs.fstatSync(fd);if(opened.ino!==stat.ino||opened.dev!==stat.dev||opened.size!==stat.size)throw Error();
      const buffer=Buffer.allocUnsafe(1024*1024);let n;header=Buffer.alloc(0);
      while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0){if(!header.length)header=Buffer.from(buffer.subarray(0,64));hash.update(buffer.subarray(0,n));}
      if(header.length<20||header.subarray(0,4).toString('hex')!=='7f454c46'||header[4]!==2||header[5]!==1||header.readUInt16LE(18)!==62||hash.digest('hex')!==policy.sha256)throw Error();
    }finally{fs.closeSync(fd);}
    return {entrypoint:`${mounted}/node_modules/@anthropic-ai/claude-code-linux-x64/claude`,prefix:[]};
  }catch{throw fail('E_LOCAL_VALIDATION_REQUIRED');}
}
function probeContext(c){return {...context(c),verifyNativeProbe:(id,version)=>id==='codearts'
  ?require('./codearts-native.cjs').verifyInstalled(c,version):verifyToolSandbox(c,id,version)};}
function verifyToolSandbox(c,toolId,version,runner=spawnSync) {
  if(toolId==='codearts')return require('./codearts-native.cjs').validateSandbox(c,version);
  if(!supportedAgentTools.includes(toolId))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  if(!/^(?:sha256:)?[a-f0-9]{64}$/.test(c.aiImage||'')||!Number.isSafeInteger(c.aiUid)||c.aiUid<1||!Number.isSafeInteger(c.aiGid)||c.aiGid<1)throw fail('E_AI_SANDBOX_UNAVAILABLE');
  const tool=tools.listTools().find(t=>t.id===toolId);
  if(!tool||!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version||''))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const runtime=runtimeCommand(c,toolId,version);
  const args=['run','--pull=never','--rm','--network=none','--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--pids-limit=128',...require('../src/workload-budget.cjs').containerResources('probe'),'--cpus=1.5',
    '--user',`${c.aiUid}:${c.aiGid}`,'--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,
    '--mount',`type=bind,src=${path.dirname(c.trustedNodeBin)},dst=/runtime,ro`,
    '--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--env','HOME=/tmp','--env','NO_COLOR=1',
    '--entrypoint',runtime.entrypoint,c.aiImage,...runtime.prefix,'--version'];
  const r=runner('/usr/bin/podman',args,{encoding:'utf8',timeout:30000,maxBuffer:16384,shell:false,
    env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['ignore','pipe','ignore']});
  const found=String(r.stdout||'').match(/(?:^|\s|v)(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)(?:\s|$|\()/);
  if(r.error||r.status!==0||found?.[1]!==version)throw fail('E_LOCAL_VALIDATION_REQUIRED');
}
async function enableInstalledTool(c,toolId,version,deps={}) {
  if(!supportedAgentTools.includes(toolId))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const probe=await (deps.probe||tools.probeTool)({toolId,installRoot:c.installRoot},probeContext(c));
  if(probe.status!=='installed_not_authorized'||probe.version!==version)throw fail('E_AI_NOT_INSTALLED');
  (deps.verify||verifyToolSandbox)(c,toolId,version);
  const current=(deps.load||loadConfig)();
  if(current.aiImage!==c.aiImage||current.installRoot!==c.installRoot||current.trustedNodeBin!==c.trustedNodeBin||
    current.aiUid!==c.aiUid||current.aiGid!==c.aiGid)throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const allowed=Array.isArray(current.allowedRuntimeTools)?current.allowedRuntimeTools:[];
  if(allowed.some(id=>!supportedAgentTools.includes(id)))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const evidence=current.runtimeToolEvidence;
  if(evidence!==undefined&&(!evidence||typeof evidence!=='object'||Array.isArray(evidence)))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const next={...current,allowedRuntimeTools:[...new Set([...allowed,toolId])],
    runtimeToolEvidence:{...evidence,[toolId]:{version,imageId:c.aiImage}}};
  (deps.save||((value)=>put(CONFIG,value)))(next);
  return next;
}
function dshPatch(profile) {
  if(!profile||typeof profile.model!=='string'||profile.model==='default'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(profile.model)||
    typeof profile.endpoint!=='string'||!profile.credentialsRef)throw fail('E_AI_PROFILE');
  let endpoint;try{endpoint=new URL(profile.endpoint);}catch{throw fail('E_AI_ENDPOINT');}
  if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw fail('E_AI_ENDPOINT');
  // Pinned against the 0.2.1-rc.5 shipped base profile; disable every model-facing tool.
  const disabled=['tool-plugin-manager','tool-working-directory','tool-bash','tool-pwsh','tool-jobs','tool-fs',
    'tool-fs-search','tool-skill','tool-subagent-control','tool-subagent-list-agents','tool-subagent',
    'tool-subagent-fork','tool-workflow','tool-todo','tool-goal','tool-web','plan-mode','ptc-runtime','workflow-ptc','llm-deepseek','llm-deepseek-account'];
  return [
    {id:'agent-default-model',config:{provider:'harmony-custom',model:profile.model}},
    {id:'approval',config:{policy:'never'}},
    {id:'permission',config:{defaultPreset:'read-only',presets:{'read-only':{sandbox:'read-only',approval:'never'}}}},
    {id:'llm-pi-ai',config:{providers:{'harmony-custom':{apiKeyEnv:'DSH_PROVIDER_API_KEY',api:'openai-completions',
      baseURL:endpoint.href,models:[{id:profile.model}]}}}},
    ...disabled.map(id=>({id,disabled:true})),
  ];
}
function readImages(c,images) {
  if(images===undefined)return [];
  if(!Array.isArray(images)||images.length>3)throw fail('E_AI_IMAGES');
  if(images.length===0)return [];
  const root=path.resolve(path.dirname(c.foremanTaskFile||path.join(c.repoRoot,'local/jobs/tasks.json')),'attachments');
  return images.map(i=>{
    exact(i,['path','mimeType','sha256','bytes']);
    if(typeof i.path!=='string'||!path.isAbsolute(i.path)||!['image/png','image/jpeg','image/webp','image/gif'].includes(i.mimeType)||!Number.isSafeInteger(i.bytes)||i.bytes<1||i.bytes>2*1024*1024||!/^[a-f0-9]{64}$/.test(i.sha256))throw fail('E_AI_IMAGES');
    const file=path.resolve(i.path),rel=path.relative(root,file);
    if(!rel||rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel))throw fail('E_AI_IMAGES');
    let cursor=path.parse(root).root;
    for(const part of file.slice(cursor.length).split(path.sep)) {cursor=path.join(cursor,part);if(fs.lstatSync(cursor).isSymbolicLink())throw fail('E_AI_IMAGES');}
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {const actual=fs.realpathSync(`/proc/self/fd/${fd}`);const actualRel=path.relative(fs.realpathSync(root),actual);if(!actualRel||actualRel==='..'||actualRel.startsWith('..'+path.sep)||path.isAbsolute(actualRel))throw fail('E_AI_IMAGES');const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size!==i.bytes)throw fail('E_AI_IMAGES');const data=fs.readFileSync(fd);if(data.length!==i.bytes||crypto.createHash('sha256').update(data).digest('hex')!==i.sha256)throw fail('E_AI_IMAGES');return {mimeType:i.mimeType,data};} finally {fs.closeSync(fd);}
  });
}
async function invoke(c,p,text,images) {
  if(typeof text!=='string'||!text||Buffer.byteLength(text)>128*1024)throw fail('E_AI_INPUT');
  if(!runtimeAllowed(c,p.toolId,p.version))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  if(p.toolId==='codearts'){if(images?.length)throw fail('E_AI_IMAGES_UNSUPPORTED');return require('./codearts-runtime.cjs').invokeProfile(c,p,text);}
  if(typeof c.aiImage!=='string'||!c.aiImage||/\s/.test(c.aiImage))throw fail('E_AI_SANDBOX_UNAVAILABLE');
  const tool=tools.listTools().find(t=>t.id===p.toolId);
  const runtime=runtimeCommand(c,p.toolId,p.version);
  const name='hm-ai-'+crypto.randomBytes(10).toString('hex');
  const workRoot=c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work');
  if(!fs.existsSync(workRoot))fs.mkdirSync(workRoot,{mode:0o700});
  const workStat=fs.lstatSync(workRoot);
  if(!workStat.isDirectory()||workStat.isSymbolicLink()||workStat.uid!==0||(workStat.mode&0o077))throw fail('E_AI_WORKSPACE');
  const work=path.join(workRoot,name);fs.mkdirSync(work,{mode:0o700});fs.chownSync(work,c.aiUid,c.aiGid);
  const invocation=buildInvocation({toolId:p.toolId,model:p.model==='default'?undefined:p.model,text,images:readImages(c,images)});
  const environment={...invocation.environment};
  const patch=p.toolId==='deepseek_harness'?dshPatch(p):null;
  if(p.endpoint&&p.toolId!=='deepseek_harness'){
    const endpoint=new URL(p.endpoint);if(!['https:','http:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw fail('E_AI_ENDPOINT');
    if(p.toolId==='codebuddy'){environment.CODEBUDDY_BASE_URL=endpoint.href;delete environment.CODEBUDDY_INTERNET_ENVIRONMENT;}
    else if(p.toolId==='qwen')environment.OPENAI_BASE_URL=endpoint.href;
    else throw fail('E_AI_ENDPOINT');
  }
  const secret=credentials(c,p);
  if(Object.hasOwn(p,'credentialsDigest') && (secret===null?null:crypto.createHash('sha256').update(secret,'utf8').digest('hex'))!==p.credentialsDigest)throw fail('E_AI_PROFILE_CHANGED');
  if(secret){const key={codebuddy:'CODEBUDDY_API_KEY',qwen:'OPENAI_API_KEY',
    codex:'OPENAI_API_KEY',claude:'ANTHROPIC_API_KEY',gemini:'GEMINI_API_KEY',deepseek_harness:'DSH_PROVIDER_API_KEY'}[p.toolId];
    if(!key)throw fail('E_AI_CREDENTIALS');environment[key]=secret;}
  if(p.toolId==='deepseek_harness'&&!secret)throw fail('E_AI_CREDENTIALS');
  const patchFile=patch?path.join(workRoot,'.dsh-patch-'+crypto.randomBytes(12).toString('hex')):null;
  if(patchFile){const fd=fs.openSync(patchFile,'wx',0o644);try{fs.writeFileSync(fd,JSON.stringify(patch));fs.fchmodSync(fd,0o644);}finally{fs.closeSync(fd);}}
  const envFile=path.join(path.dirname(c.activeProfileFile),'.ai-env-'+crypto.randomBytes(12).toString('hex'));
  const envFd=fs.openSync(envFile,'wx',0o600);
  try{fs.writeFileSync(envFd,Object.entries(environment).map(([key,value])=>{
    if(!/^[A-Z_][A-Z0-9_]*$/.test(key)||typeof value!=='string'||/[\r\n\0]/.test(value))throw fail('E_AI_ENVIRONMENT');
    return key+'='+value;
  }).join('\n')+'\n');}finally{fs.closeSync(envFd);}
  const home=p.toolId==='deepseek_harness'?work:runtimeHome(c,p.toolId);
  const args=['run','--pull=never','--rm','-i','--name',name,'--label','io.harmony.role=ai',
    '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128',
    ...require('../src/workload-budget.cjs').containerResources('probe'),'--cpus=1.5','--user',`${c.aiUid}:${c.aiGid}`,
    '--mount',`type=bind,src=${home},dst=/home/ai,rw`,
    '--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,
    '--mount',`type=bind,src=${path.dirname(c.trustedNodeBin)},dst=/runtime,ro`,
    '--mount',`type=bind,src=${work},dst=/work,rw`,
    '--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--workdir','/work',
    '--env','HOME=/home/ai','--env','CODEX_HOME=/home/ai/.codex',
    '--env','PATH=/runtime/bin:/usr/local/bin:/usr/bin:/bin',
    '--env','DISABLE_AUTOUPDATER=1','--env','NO_COLOR=1','--entrypoint',runtime.entrypoint,c.aiImage,...runtime.prefix];
  if(patchFile)args.splice(args.indexOf('--entrypoint'),0,'--mount',`type=bind,src=${patchFile},dst=/run/harmony-dsh-patch.json,ro`);
  args.splice(args.indexOf('--entrypoint'),0,'--env-file',envFile);
  args.splice(args.length,0,...invocation.args);
  try{return await new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/podman',args,{shell:false,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});
    let out='',diagnostic='',bytes=0,done=false;const decoder=new StringDecoder('utf8');
    const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);for(const signal of ['SIGTERM','SIGINT'])process.removeListener(signal,onAbort);if(e)return reject(e);try{resolve(parseOutput(p.toolId,v+decoder.end()));}catch(error){reject(error);}};
    const stop=()=>{spawnSync('/usr/bin/podman',['stop','--time','2',name],{timeout:6000,stdio:'ignore'});};
    const onAbort=()=>{stop();child.kill('SIGTERM');finish(fail('E_AI_CANCELLED'));};
    for(const signal of ['SIGTERM','SIGINT'])process.once(signal,onAbort);
    const timer=setTimeout(()=>{stop();finish(fail('E_AI_TIMEOUT'));},c.aiTimeoutMs||180000);
    child.stdout.on('data',b=>{bytes+=b.length;if(bytes>128*1024){stop();finish(fail('E_AI_OUTPUT_LIMIT'));}else out+=decoder.write(b);});
    child.stderr.on('data',b=>{if(diagnostic.length<8192)diagnostic+=b.toString('utf8').slice(0,8192-diagnostic.length);});
    child.on('error',()=>finish(fail('E_AI_EXECUTABLE')));
    child.on('close',code=>code===0?finish(null,out.trim()):finish(fail(authDiagnostic(diagnostic)?'E_AI_UNAUTHORIZED':'E_AI_EXEC')));
    child.stdin.on('error',()=>{});child.stdin.end(invocation.stdin);
  });}finally{try{fs.unlinkSync(envFile);}catch{} if(patchFile)try{fs.unlinkSync(patchFile);}catch{} /* Workspace retained for bounded diagnosis. */}
}
function sessionAvailability(c,items){
 const all=snapshots(c).profiles,active=profile(c);let saved={};try{saved=readJson(aiStatusPath(c),{rootOnly:true,limit:262144});}catch{}
 return require('../src/conversation-availability.cjs').batch(c,items,{
  findProfile:selection=>{const p=(all[selection.profileId]||[]).find(p=>p.snapshotSha256===selection.snapshotSha256)||(active?.id===selection.profileId&&active.snapshotSha256===selection.snapshotSha256?active:null);return p?.toolId===selection.toolId?{...p,model:selection.model}:null;},
  executable:p=>{const t=tools.listTools().find(t=>t.id===p.toolId);return t?path.join(c.installRoot,p.toolId,'versions',p.version,'bin',t.executable):null;},
  supported:p=>factoryToolIds.includes(p.toolId),
  runtimeAllowed:p=>runtimeAllowed(c,p.toolId,p.version),validateRuntime:p=>runtimeCommand(c,p.toolId,p.version),
  credentialsMatch:p=>{snapshotFor(c,{profileId:p.id,toolId:p.toolId,model:p.model,snapshotSha256:p.snapshotSha256});return true;},
  lastStatus:p=>savedModelStatus(saved,p),home:p=>p.toolId==='codebuddy'?c.aiHome:path.join(path.dirname(c.aiHome),'ai-tool-homes',p.toolId)
 });
}
async function runAction(input,c,deps={}) {
  if(input?.op==='relay.enroll')return require('./relay-enrollment.cjs').enroll(c,input,deps.relayEnrollment||{});
  if(['devices.resolve','devices.observe','devices.list','devices.signing'].includes(input.op))return require('./device-access.cjs').access(c,input);
  if(input.op==='git.identity'){exact(input,['op']);return gitIdentity(c);}
  if(input.op==='git.credential')return gitCredential(c,input);
  if(['phone.status','phone.start','phone.issue'].includes(input.op)){
    exact(input,['op','descriptor']);
    const action=input.op.slice(6), agc=require('./agc-signing.cjs');
    const signing=agc.status(c);
    if(signing.state!=='ready'||!signing.projectSelected)return {state:'signing'};
    const payload={descriptor:input.descriptor};
    if(action==='issue')payload.account=agc.phoneInstallAccount(c);
    const script=path.join(__dirname,'phone-install.py');
    regular(script,{rootOnly:true});
    const result=spawnSync('/usr/bin/python3',['-I',script,action],{input:JSON.stringify(payload),
      encoding:'utf8',timeout:25000,maxBuffer:16384,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
    if(result.status!==0)throw fail('E_PHONE_SETUP');
    return JSON.parse(result.stdout);
  }
  if(input.op==='console.read'){const {op,...args}=input;return require('./console-read.cjs').execute(c,args,{...deps.consoleRead,availability:items=>sessionAvailability(c,items)});}
  if(input.op==='agent.availability'){exact(input,['op','items']);const pairing=readJson(c.foremanPairingFile||path.join(c.foremanHome,'relay-pairing.json'));if(!Array.isArray(input.items)||input.items.some(s=>s.ownerId!==pairing.ownerId||s.deviceId!==pairing.deviceId))throw fail('E_AUTH_IDENTITY');return sessionAvailability(c,input.items);}
  exact(input,['op','toolId','version','integrity','profile','profileId','model','serviceId','text','selection','images','id','code','tempToken','siteId','quit','config','requestId','nodeId','publicKeyPem','fingerprint']);
  if(input.serviceId!==undefined&&input.op!=='codearts.test')throw fail('E_HELPER_INPUT');
  if(input.images!==undefined && input.op!=='ai.run')throw fail('E_HELPER_INPUT');
  if(input.selection!==undefined && input.op!=='ai.run')throw fail('E_HELPER_INPUT');
  if(['push.status','push.start','push.poll','push.configure'].includes(input.op)){
    exact(input,input.op==='push.poll'?['op','id']:['op']);
    if(input.op==='push.configure')assertIdle(c);
    return require('./push-setup.cjs').execute(c,input.op.slice(5),input.op==='push.poll'?{id:input.id}:{});
  }
  if(['agc.status','agc.save','agc.check'].includes(input.op)){
    const agc=require('./agc-signing.cjs');
    exact(input,input.op==='agc.save'?['op','config']:['op']);
    if(input.op==='agc.save')return agc.save(c,input.config,deps.agc||{});
    if(input.op==='agc.status')return agc.status(c,deps.agc||{});
    return agc.check(c,deps.agc||{});
  }
  if(['signing.start','signing.status','signing.cancel','signing.callback','signing.account'].includes(input.op)){
    if(input.op==='signing.start')assertIdle(c);
    const {op,...payload}=input;
    return require('./signing-authorization.cjs').execute(c,op.slice('signing.'.length),payload);
  }
  if(['auth.start','auth.status','auth.cancel'].includes(input.op)){
    const authorization=require('./cli-authorization.cjs');
    if(input.op==='auth.start'){
      assertIdle(c);
      const probe=await tools.probeTool({toolId:input.toolId,installRoot:c.installRoot},probeContext(c));
      if(probe.status!=='installed_not_authorized')throw fail('E_AI_NOT_INSTALLED');
      // Starting an optional login must not erase verified credentials.
      // aiStatus separately checks credential revisions before reusing evidence.
      return authorization.start(c,{toolId:input.toolId,version:probe.version,id:input.id});
    }
    return input.op==='auth.status'?authorization.status(c,{id:input.id}):authorization.cancel(c,{id:input.id});
  }
  if(input.op==='tool.reuse'){
    exact(input,['op','toolId']);
    assertIdle(c);
    return require('./reuse-host-cli.cjs').reuseSystemTool(c,input.toolId);
  }
  if(input.op==='tool.plan'){

  exact(input,['op','toolId','version']);
    if(input.toolId==='codearts'){
      const native=require('./codearts-native.cjs').plan(c,input.toolId,input.version);
      if(!native)throw fail('E_OFFLINE_UNAVAILABLE');
      return native;
    }
    const local=require('./offline-cli.cjs').plan(c,input.toolId,input.version);
    if(local)return {...local,planId:crypto.randomUUID()};
    return tools.planInstall({toolId:input.toolId,version:input.version},context(c));
  }
  if(input.op==='tool.install')return locked(c,async()=>{
    if(input.toolId==='codearts'){const result=await require('./codearts-native.cjs').install(c,input.toolId,input.version,input.integrity,deps.codeartsNative||{});await enableInstalledTool(c,'codearts',result.version,deps.runtimeValidation||{});return result;}
    const local=require('./offline-cli.cjs').plan(c,input.toolId,input.version);
    if(local){if(local.integrity!==input.integrity)throw fail('E_PLAN_CHANGED');
      return require('./offline-cli.cjs').install(c,input.toolId,input.version,input.integrity);}
    const p=await tools.planInstall({toolId:input.toolId,version:input.version},context(c));
    if(typeof input.integrity!=='string'||p.integrity!==input.integrity)throw fail('E_PLAN_CHANGED');
    const result=await tools.installTool(p,context(c));
    await enableInstalledTool(c,input.toolId,result.version,deps.runtimeTool||{});
    return {...result,versionVerified:true};
  });
  if(input.op==='tool.probe')return tools.probeTool({toolId:input.toolId,installRoot:c.installRoot},probeContext(c));
  if(input.op==='node.status')return nodeStatus(c);
  if(input.op==='profile.activate'||input.op==='profile.prepare'){
    if(input.op==='profile.activate')assertIdle(c);const v=input.profile;if(input.op==='profile.activate'&&!factoryToolIds.includes(v?.toolId))throw fail('E_FACTORY_ADAPTER_UNAVAILABLE');exact(v,['id','toolId','model','credentialsRef','endpoint','models']);
    if(!/^[A-Za-z0-9_-]{1,48}$/.test(v.id||'')||typeof v.model!=='string'||!/^[-A-Za-z0-9._/:]{1,120}$/.test(v.model)||
      (v.credentialsRef&&!/^[A-Za-z0-9_-]{1,48}$/.test(v.credentialsRef)))throw fail('E_AI_PROFILE');
    if(v.toolId==='codearts'&&!runtimeAllowed(c,'codearts','26.11.1'))Object.assign(c,await enableInstalledTool(c,'codearts','26.11.1'));
    if(!supportedAgentTools.includes(v.toolId)||!Array.isArray(c.allowedRuntimeTools)||
      !c.allowedRuntimeTools.includes(v.toolId))throw fail('E_LOCAL_VALIDATION_REQUIRED');
    if(v.endpoint&&!['codebuddy','qwen','deepseek_harness','codearts'].includes(v.toolId))throw fail('E_AI_ENDPOINT');
    if(v.toolId==='deepseek_harness')dshPatch(v);
    if(v.models!==undefined&&(!Array.isArray(v.models)||!v.models.length||v.models.length>32||!v.models.includes(v.model)||new Set(v.models).size!==v.models.length||v.models.some(m=>typeof m!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(m)||v.toolId==='deepseek_harness'&&m.toLowerCase()==='default')))throw fail('E_AI_MODEL');
    const probe=await tools.probeTool({toolId:v.toolId,installRoot:c.installRoot},probeContext(c));
    if(probe.status!=='installed_not_authorized')throw fail('E_AI_NOT_INSTALLED');
    if(!runtimeAllowed(c,v.toolId,probe.version))throw fail('E_LOCAL_VALIDATION_REQUIRED');
    if(v.endpoint){const url=new URL(v.endpoint);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw fail('E_AI_ENDPOINT');}
    const next={id:v.id,toolId:v.toolId,model:v.model,credentialsRef:v.credentialsRef||null,version:probe.version,...(v.endpoint?{endpoint:v.endpoint}:{})};
    if(v.models)next.models=v.models;
    next.credentialsRevision=credentialRevision(c,next);
    next.credentialsDigest=credentialDigest(c,next);
    next.snapshotSha256=crypto.createHash('sha256').update(JSON.stringify(next)).digest('hex');
    await locked(c,async()=>{saveSnapshot(c,next);if(input.op==='profile.activate')put(c.activeProfileFile,next);});
    return {active:input.op==='profile.activate',ready:input.op==='profile.activate'&&aiStatus(c).ready===true,...bindings(next)};
  }
  if(input.op==='ai.status')return aiStatus(c);
  if(input.op==='ai.checks'){exact(input,['op']);return aiChecks(c);}
  if(input.op==='ai.capabilities')return aiCapabilities(c,deps);
  if(input.op==='codearts.check'||input.op==='codearts.test'){
    exact(input,input.op==='codearts.test'?['op','model','serviceId']:['op']);return require('./codearts-runtime.cjs').execute(c,input.op.endsWith('test')?'test':'check',input);
  }
  if(input.op==='ai.test'||input.op==='ai.run'){
    let p=input.op==='ai.run'&&input.selection?snapshotFor(c,input.selection):profile(c);
    if(input.op==='ai.test'&&input.profileId!==p?.id){const selected=snapshots(c).profiles[input.profileId]?.[0];if(!selected)throw fail('E_AI_PROFILE');p=snapshotFor(c,{profileId:selected.id,toolId:selected.toolId,model:selected.model,snapshotSha256:selected.snapshotSha256});}
    if(!p)throw fail('E_AI_NOT_CONFIGURED');if(input.op==='ai.test'&&input.model!==undefined)p=snapshotFor(c,{profileId:p.id,toolId:p.toolId,model:input.model,snapshotSha256:p.snapshotSha256});
    // A queued conversation must never silently run under a newly activated
    // profile. The caller can retry after choosing the new configuration.
    if(input.op==='ai.test'&&input.profileId!==p.id)throw fail('E_AI_PROFILE');
    let text;
    try {text=await (deps.invokeAi||invoke)(c,p,input.op==='ai.test'?'只回复 CLOUD_NODE_OK，不要使用工具。':input.text,input.images);}
    catch(error){
      if(error.code!=='E_AI_INPUT')recordAiStatus(c,p,{authorized:authorizationFailure(error)?false:null,ready:false,errorCode:error.code});
      throw error;
    }
    if(input.op==='ai.run'){
      recordAiStatus(c,p,{authorized:true,ready:true});
      return {text,...bindings(p)};
    }
    const ready=text.includes('CLOUD_NODE_OK');
    recordAiStatus(c,p,{authorized:true,ready});
    return {...bindings(p),authorized:true,ready,checkedAt:new Date().toISOString()};
  }
  throw fail('E_HELPER_OPERATION');
}
async function main(){
  if(process.platform!=='linux'||process.getuid()!==0||process.argv.length!==2)throw fail('E_HELPER_PRIVILEGE');
  const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
  const iterator=lines[Symbol.asyncIterator]();
  const first=await iterator.next();if(first.done||Buffer.byteLength(first.value)>160*1024)throw fail('E_HELPER_INPUT');
  const input=JSON.parse(first.value), config=loadConfig();
  authorizeCaller(input?.op,config);
  if(['studio.build','studio.checkpoint'].includes(input.op)){
    exact(input,['op','ownerId','deviceId','sessionId','permissionMode','toolId','studio']);
    const runtime=require('../src/studio-runtime.cjs');
    const value=input.op==='studio.build'?runtime.formalBuild(config,input):runtime.frozenCheckpoint(config,input);
    process.stdout.write(JSON.stringify({ok:true,data:value})+'\n');return;
  }
  if(input.op==='agent.open'){
    let control;const queued=[];
    const controls=(async()=>{for await(const line of iterator){if(Buffer.byteLength(line)>3*1024*1024)throw fail('E_HELPER_INPUT');const v=JSON.parse(line);if(control)void control(v);else{if(queued.length>=4)throw fail('E_HELPER_INPUT');queued.push(v);}}})();
    controls.catch(()=>process.stdin.destroy());
    await require('./agent-session.cjs').openConversation(input,config,
      {snapshotFor,profile,runtimeAllowed,runtimeCommand,runtimeHome,credentials,readImages,recordAiStatus,authorizationFailure,authDiagnostic},
      {emit:value=>process.stdout.write(JSON.stringify(value)+'\n'),onControl:fn=>{control=fn;for(const v of queued.splice(0))void fn(v);}});
    lines.close();return;
  }
  lines.close();
  const data=await runAction(input,config);
  process.stdout.write(JSON.stringify({ok:true,data}));
}
if(require.main===module)main().catch(e=>{const raw=String(e.code||'HELPER_FAILED');const code=raw.startsWith('E_')?raw:'E_TOOL_'+raw;
  process.stdout.write(JSON.stringify({ok:false,error:{code:/^E_[A-Z0-9_]{1,60}$/.test(code)?code:'E_HELPER_FAILED'}})+'\n');process.stdin.destroy();process.exitCode=1;});
module.exports={loadConfig,runAction,taskCounts,aiStatus,recordAiStatus,credentials,authDiagnostic,authorizeCaller,enableInstalledTool,verifyToolSandbox,runtimeAllowed,runtimeHome,runtimeCommand,dshPatch,gitIdentity,locked};
