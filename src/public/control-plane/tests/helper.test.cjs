const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {taskCounts,runAction,aiStatus,authDiagnostic,authorizeCaller}=require('../scripts/node-helper.cjs');

test('privileged helper separates node management from Foreman execution',()=>{
  const c={controlUid:801,foremanUid:802};
  assert.equal(authorizeCaller('tool.install',c,{SUDO_UID:'801'}),'control');
  assert.equal(authorizeCaller('auth.start',c,{SUDO_UID:'801'}),'control');
  assert.equal(authorizeCaller('ai.run',c,{SUDO_UID:'802'}),'foreman');
  assert.equal(authorizeCaller('ai.status',c,{SUDO_UID:'802'}),'foreman');
  for(const op of ['tool.install','profile.activate','auth.start','signing.start','node.status'])
    assert.throws(()=>authorizeCaller(op,c,{SUDO_UID:'802'}),{code:'E_HELPER_CALLER'});
  assert.throws(()=>authorizeCaller('ai.run',c,{SUDO_UID:'801'}),{code:'E_HELPER_CALLER'});
});

test('unknown or ambiguous sudo caller cannot use the privileged helper',()=>{
  const c={controlUid:801,foremanUid:802};
  for(const env of [{SUDO_UID:'803'},{SUDO_UID:'-1'},{SUDO_UID:'0801'},{SUDO_UID:'root'},{SUDO_USER:'harmony-control'}])
    assert.throws(()=>authorizeCaller('ai.status',c,env),{code:'E_HELPER_CALLER'});
  assert.throws(()=>authorizeCaller('ai.status',{controlUid:802,foremanUid:802},{SUDO_UID:'802'}),{code:'E_HELPER_CALLER'});
  assert.equal(authorizeCaller('node.status',c,{}),'host');
  assert.equal(authorizeCaller('node.status',c,{SUDO_UID:'0'}),'host');
});

function aiFixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'node-helper-ai-status-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const c={activeProfileFile:path.join(dir,'active-profile.json'),aiStatusFile:path.join(dir,'ai-status.json'),stateDir:dir,aiImage:'test-image',allowedRuntimeTools:['codebuddy','qwen'],runtimeToolEvidence:{codebuddy:{version:'2.179.3',imageId:'test-image'},qwen:{version:'1.2.3',imageId:'test-image'}}};
  const profile={id:'account-codebuddy',toolId:'codebuddy',version:'2.179.3',model:'default',
    credentialsRef:null,credentialsRevision:null};
  profile.snapshotSha256=crypto.createHash('sha256').update(JSON.stringify(profile)).digest('hex');
  fs.writeFileSync(c.activeProfileFile,JSON.stringify(profile),{mode:0o600});
  return {c,profile};
}

test('profile activation checks the same default task store as Foreman',async()=>{
  const repoRoot=fs.mkdtempSync(path.join(os.tmpdir(),'node-helper-busy-'));
  try {
    const dir=path.join(repoRoot,'local/jobs');fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'tasks.json'),JSON.stringify({tasks:[{state:'queued'},{state:'running'},{state:'succeeded'}]}));
    assert.deepEqual(taskCounts({repoRoot}),{queued:1,running:1,succeeded:1,failed:0});
    await assert.rejects(runAction({op:'profile.activate',profile:{}},{repoRoot}),{code:'E_NODE_BUSY'});
  } finally {fs.rmSync(repoRoot,{recursive:true,force:true});}
});

test('profile activation requires an implemented adapter and local runtime permission',async()=>{
  const c={repoRoot:os.tmpdir(),allowedRuntimeTools:['codebuddy','qwen','codex','claude','gemini']};
  await assert.rejects(runAction({op:'profile.activate',profile:{id:'unsupported',toolId:'opencode',model:'default'}},c),{code:'E_FACTORY_ADAPTER_UNAVAILABLE'});
  await assert.rejects(runAction({op:'profile.activate',profile:{id:'blocked',toolId:'codex',model:'default'}},{...c,allowedRuntimeTools:['codebuddy','qwen']}),{code:'E_FACTORY_ADAPTER_UNAVAILABLE'});
  await assert.rejects(runAction({op:'profile.prepare',profile:{id:'endpoint',toolId:'claude',model:'default',endpoint:'https://example.com'}},c),{code:'E_AI_ENDPOINT'});
});

test('helper rejects commands and runtime identities supplied by callers',async()=>{
  await assert.rejects(runAction({op:'tool.install',command:'arbitrary'},{}),{code:'E_HELPER_INPUT'});
  await assert.rejects(runAction({op:'node.status',installerUid:0},{}),{code:'E_HELPER_INPUT'});
});

test('successful real run refreshes ready status for the exact active binding',async t=>{
  const {c,profile}=aiFixture(t);
  const result=await runAction({op:'ai.run',text:'task'},c,{invokeAi:async()=> '完成'});
  assert.equal(result.text,'完成');
  assert.equal(result.snapshotSha256,profile.snapshotSha256);
  const status=aiStatus(c);
  assert.equal(status.ready,true);
  assert.equal(status.authorized,true);
  assert.equal(status.profileId,profile.id);
  assert.equal(status.toolId,profile.toolId);
  assert.equal(status.version,profile.version);
  assert.equal(status.model,profile.model);
  assert.ok(Number.isFinite(Date.parse(status.lastCheckedAt)));
});

test('selected chat rejects a changed profile before invoking the model',async t=>{
  const {c,profile}=aiFixture(t);
  let calls=0;
  const selection={profileId:profile.id,toolId:profile.toolId,model:profile.model,snapshotSha256:profile.snapshotSha256};
  await runAction({op:'ai.run',text:'task',selection},c,{invokeAi:async()=>{calls++;return 'ok';}});
  await assert.rejects(runAction({op:'ai.run',text:'task',selection:{...selection,snapshotSha256:'b'.repeat(64)}},c,{invokeAi:async()=>{calls++;return 'bad';}}),{code:'E_AI_PROFILE_CHANGED'});
  assert.equal(calls,1);
});
test('official CLI models remain bound to the trusted account snapshot without changing it',async t=>{
 const {c,profile}=aiFixture(t),before=fs.readFileSync(c.activeProfileFile);
 // A prepared but not activated revision must not replace the active account's model list.
 const prepared={...profile,credentialsDigest:null};delete prepared.snapshotSha256;
 prepared.snapshotSha256=crypto.createHash('sha256').update(JSON.stringify(prepared)).digest('hex');
 fs.writeFileSync(path.join(c.stateDir,'ai-profile-snapshots.json'),JSON.stringify({version:1,profiles:{[profile.id]:[prepared,profile]}}));
 fs.writeFileSync(path.join(c.stateDir,'ai-model-catalog.json'),JSON.stringify({version:1,profiles:{[profile.id]:{
  snapshotSha256:profile.snapshotSha256,version:profile.version,checkedAt:Date.now(),currentModelId:'model-one',
  models:[{model:'model-one',name:'One',images:true},{model:'model-two',name:'Two',images:false}]
 }}}),{mode:0o600});
 const caps=await runAction({op:'ai.capabilities'},c,{checkRuntime:()=>{}});assert.equal(caps.choices.length,2);assert.equal(caps.defaultSelection.model,'model-one');
 let used;const selection={profileId:profile.id,toolId:profile.toolId,model:'model-two',snapshotSha256:profile.snapshotSha256};
 await runAction({op:'ai.run',text:'hello',selection},c,{invokeAi:async(_c,p)=>{used=p.model;return 'ok';}});assert.equal(used,'model-two');
 await assert.rejects(runAction({op:'ai.run',text:'hello',selection:{...selection,model:'invented'}},c),{code:'E_AI_PROFILE_CHANGED'});
 assert.deepEqual(fs.readFileSync(c.activeProfileFile),before);
});

test('multiple trusted profiles and historical revisions run by exact snapshot; rotated secrets fail closed',async t=>{
  const {c,profile}=aiFixture(t);
  const raw={id:'account-qwen',toolId:'qwen',version:'1.2.3',model:'model-one',credentialsRef:null,credentialsRevision:null};
  const second={...raw,snapshotSha256:crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex')};
  const nextRaw={...raw,model:'model-two'};
  const next={...nextRaw,snapshotSha256:crypto.createHash('sha256').update(JSON.stringify(nextRaw)).digest('hex')};
  fs.writeFileSync(path.join(c.stateDir,'ai-profile-snapshots.json'),JSON.stringify({version:1,profiles:{[profile.id]:[profile],[second.id]:[next,second]}}));
  const caps=await runAction({op:'ai.capabilities'},c,{checkRuntime:()=>{}});
  assert.deepEqual(caps.choices.map(x=>x.model).sort(),['default','model-two']);
  assert.equal(caps.defaultSelection.profileId,profile.id);
  const selected={profileId:second.id,toolId:second.toolId,model:second.model,snapshotSha256:second.snapshotSha256};
  let called;
  await runAction({op:'ai.run',text:'task',selection:selected},c,{invokeAi:async(_c,p)=>{called=p.model;return 'ok';}});
  assert.equal(called,'model-one');
  await assert.rejects(runAction({op:'ai.run',text:'task',selection:{...selected,profileId:profile.id}},c),{code:'E_AI_PROFILE_CHANGED'});
  fs.mkdirSync(path.join(c.stateDir,'secrets'));
  const secret=path.join(c.stateDir,'secrets','key');fs.writeFileSync(secret,'old');
  const stat=fs.statSync(secret),secretRaw={...raw,credentialsRef:'key',credentialsRevision:`${stat.ino}:${stat.mtimeMs}:${stat.size}`};
  const secretProfile={...secretRaw,snapshotSha256:crypto.createHash('sha256').update(JSON.stringify(secretRaw)).digest('hex')};
  fs.writeFileSync(path.join(c.stateDir,'ai-profile-snapshots.json'),JSON.stringify({version:1,profiles:{[second.id]:[secretProfile]}}));
  fs.writeFileSync(secret,'replaced-longer');
  await assert.rejects(runAction({op:'ai.run',text:'task',selection:{...selected,snapshotSha256:secretProfile.snapshotSha256}},c),{code:'E_AI_PROFILE_CHANGED'});
  const changedStat=fs.statSync(secret),forgedRevision={...secretRaw,
    credentialsRevision:`${changedStat.ino}:${changedStat.mtimeMs}:${changedStat.size}`,
    credentialsDigest:crypto.createHash('sha256').update('old').digest('hex')};
  const digestBound={...forgedRevision,snapshotSha256:crypto.createHash('sha256').update(JSON.stringify(forgedRevision)).digest('hex')};
  fs.writeFileSync(path.join(c.stateDir,'ai-profile-snapshots.json'),JSON.stringify({version:1,profiles:{[second.id]:[digestBound]}}));
  await assert.rejects(runAction({op:'ai.run',text:'task',selection:{...selected,snapshotSha256:digestBound.snapshotSha256}},c),{code:'E_AI_PROFILE_CHANGED'});
});

test('failed run clears last-call readiness but retains authorization until a definite login error',async t=>{
  const {c}=aiFixture(t);
  await runAction({op:'ai.run',text:'first'},c,{invokeAi:async()=> 'ok'});
  await assert.rejects(runAction({op:'ai.run',text:'second'},c,{invokeAi:async()=>{
    throw Object.assign(Error(),{code:'E_AI_EXEC'});
  }}),{code:'E_AI_EXEC'});
  assert.equal(aiStatus(c).ready,false);
  assert.equal(aiStatus(c).authorized,true);
  assert.equal(aiStatus(c).lastErrorCode,'E_AI_EXEC');
  await assert.rejects(runAction({op:'ai.run',text:'third'},c,{invokeAi:async()=>{
    throw Object.assign(Error(),{code:'E_AI_UNAUTHORIZED'});
  }}),{code:'E_AI_UNAUTHORIZED'});
  assert.equal(aiStatus(c).ready,false);
  assert.equal(aiStatus(c).authorized,false);
});

test('all six CLI adapters retain successful status across time and profile switching',async t=>{
  const {c,profile}=aiFixture(t);
  for(const toolId of ['codebuddy','qwen','codex','claude','gemini','deepseek_harness']){
    const p={...profile,id:'account-'+toolId,toolId,snapshotSha256:crypto.createHash('sha256').update(toolId).digest('hex')};fs.writeFileSync(c.activeProfileFile,JSON.stringify(p));
    await runAction({op:'ai.run',text:'fixture'},c,{invokeAi:async()=> 'ok'});assert.equal(aiStatus(c).authorized,true);assert.equal(aiStatus(c).ready,true);
  }
  const file=c.aiStatusFile,saved=JSON.parse(fs.readFileSync(file));for(const v of Object.values(saved.profiles))v.checkedAt='2025-01-01T00:00:00Z';fs.writeFileSync(file,JSON.stringify(saved));
  const p={...profile,id:'account-codebuddy',toolId:'codebuddy',snapshotSha256:crypto.createHash('sha256').update('codebuddy').digest('hex')};fs.writeFileSync(c.activeProfileFile,JSON.stringify(p));assert.equal(aiStatus(c).ready,true);assert.equal(aiStatus(c).lastOutcome,'succeeded');
  fs.writeFileSync(c.activeProfileFile,JSON.stringify({...p,snapshotSha256:'c'.repeat(64)}));assert.equal(aiStatus(c).ready,false);assert.equal(aiStatus(c).authorized,null);
});

test('one shared service snapshot exposes all configured models without creating per-model profiles',async t=>{
 const {c,profile}=aiFixture(t);const {snapshotSha256,...raw}=profile;const value={...raw,id:'shared-qwen',toolId:'qwen',version:'1.2.3',model:'model-a',models:['model-a','model-b']};value.snapshotSha256=crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');fs.writeFileSync(c.activeProfileFile,JSON.stringify(value));
 const before=fs.readFileSync(c.activeProfileFile),caps=await runAction({op:'ai.capabilities'},c,{checkRuntime:()=>{}});assert.deepEqual(caps.choices.map(m=>m.model),['model-a','model-b']);assert.equal(new Set(caps.choices.map(m=>m.profileId)).size,1);
 const selection={profileId:value.id,toolId:value.toolId,model:'model-b',snapshotSha256:value.snapshotSha256};let used;await runAction({op:'ai.run',text:'fixture',selection},c,{invokeAi:async(_c,p)=>{used=p.model;return 'ok';}});assert.equal(used,'model-b');assert.equal(aiStatus(c).ready,false);assert.deepEqual(fs.readFileSync(c.activeProfileFile),before);
 await assert.rejects(runAction({op:'ai.run',text:'fixture',selection:{...selection,model:'invented'}},c,{invokeAi:async()=>{throw Error('Must not run');}}),{code:'E_AI_PROFILE_CHANGED'});
});

test('bad input does not invalidate a prior model run; changed profile cannot be certified',async t=>{
  const {c,profile}=aiFixture(t);
  await runAction({op:'ai.run',text:'first'},c,{invokeAi:async()=> 'ok'});
  await assert.rejects(runAction({op:'ai.run',text:''},c,{invokeAi:async()=>{
    throw Object.assign(Error(),{code:'E_AI_INPUT'});
  }}),{code:'E_AI_INPUT'});
  assert.equal(aiStatus(c).ready,true);
  const changed={...profile,model:'another',snapshotSha256:'b'.repeat(64)};
  const result=await runAction({op:'ai.run',text:'last'},c,{invokeAi:async()=>{
    fs.writeFileSync(c.activeProfileFile,JSON.stringify(changed),{mode:0o600});
    return 'old profile text';
  }});
  assert.equal(result.text,'old profile text');
  assert.equal(aiStatus(c).ready,false);
});

test('test marker and auth diagnostics stay separate from generic failures',async t=>{
  const {c,profile}=aiFixture(t);
  const result=await runAction({op:'ai.test',profileId:profile.id},c,{invokeAi:async()=> 'CLOUD_NODE_OK'});
  assert.equal(result.ready,true);
  assert.equal(aiStatus(c).ready,true);
  assert.equal(authDiagnostic('HTTP 401 Unauthorized'),true);
  assert.equal(authDiagnostic('Invalid API key'),true);
  assert.equal(authDiagnostic('HTTP 403 quota exceeded'),false);
  assert.equal(authDiagnostic('No such file or directory'),false);
});

test('only the selected installed and sandbox-verified supported CLI is enabled at its exact version and image',async()=>{
  const {enableInstalledTool,runtimeAllowed}=require('../scripts/node-helper.cjs');
  const c={installRoot:'/fixture/tools',trustedNodeBin:'/fixture/node/bin',aiImage:'sha256:'+'a'.repeat(64),aiUid:123,aiGid:124};
  for(const toolId of ['codebuddy','qwen','codex','claude','gemini']){
    let saved;const checks=[];
    const deps={probe:async input=>{assert.equal(input.toolId,toolId);return {status:'installed_not_authorized',version:'1.2.3'};},
      verify:(_c,id,version)=>checks.push([id,version]),load:()=>({...c,allowedRuntimeTools:[]}),save:value=>{saved=value;}};
    await enableInstalledTool(c,toolId,'1.2.3',deps);
    assert.deepEqual(checks,[[toolId,'1.2.3']]);assert.deepEqual(saved.allowedRuntimeTools,[toolId]);
    assert(runtimeAllowed(saved,toolId,'1.2.3'));assert(!runtimeAllowed(saved,toolId,'1.2.4'));
    assert(!runtimeAllowed({...saved,runtimeToolEvidence:undefined},toolId,'1.2.3'));
    assert(!runtimeAllowed({...saved,aiImage:'sha256:'+'b'.repeat(64)},toolId,'1.2.3'));
  }
});
test('CLI runtime permission is not committed on unsupported, mismatch, sandbox or config failure',async()=>{
  const {enableInstalledTool}=require('../scripts/node-helper.cjs');const c={installRoot:'/fixture',trustedNodeBin:'/node',aiImage:'sha256:'+'a'.repeat(64),aiUid:1,aiGid:2};let saved=0;
  const base={probe:async()=>({status:'installed_not_authorized',version:'1.2.3'}),verify(){},load:()=>c,save(){saved++;}};
  await assert.rejects(enableInstalledTool(c,'unknown','1.2.3',base),{code:'E_LOCAL_VALIDATION_REQUIRED'});
  await assert.rejects(enableInstalledTool(c,'codex','1.2.4',base),{code:'E_AI_NOT_INSTALLED'});
  await assert.rejects(enableInstalledTool(c,'codex','1.2.3',{...base,verify(){throw Object.assign(Error(),{code:'E_LOCAL_VALIDATION_REQUIRED'});}}),{code:'E_LOCAL_VALIDATION_REQUIRED'});
  await assert.rejects(enableInstalledTool(c,'codex','1.2.3',{...base,load:()=>({...c,aiImage:'sha256:'+'b'.repeat(64)})}),{code:'E_LOCAL_VALIDATION_REQUIRED'});
  assert.equal(saved,0);
});

test('CLI version probe runs non-root with fixed offline sandbox and no credential mounts',t=>{
  t.mock.method(require('../src/workload-budget.cjs'),'containerResources',()=>['--memory=512m','--memory-swap=640m']);
  const {verifyToolSandbox}=require('../scripts/node-helper.cjs');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-cli-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const root=path.join(dir,'codex','versions','1.2.3','bin');fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,'codex'),'fixture');
  const c={installRoot:dir,trustedNodeBin:path.join(dir,'node','bin'),aiImage:'sha256:'+'a'.repeat(64),aiUid:123,aiGid:124};
  verifyToolSandbox(c,'codex','1.2.3',(command,args,opts)=>{
    assert.equal(command,'/usr/bin/podman');for(const flag of ['--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','123:124'])assert(args.includes(flag));
    assert.equal(args.at(-1),'--version');assert(!args.some(v=>v.includes('aiHome')||v.includes('secrets')));assert.equal(opts.shell,false);
    return {status:0,stdout:'codex 1.2.3\n'};
  });
  assert.throws(()=>verifyToolSandbox(c,'codex','1.2.3',()=>({status:0,stdout:'codex 1.2.4'})),{code:'E_LOCAL_VALIDATION_REQUIRED'});
  verifyToolSandbox({...c,aiImage:'a'.repeat(64)},'codex','1.2.3',(_cmd,args)=>{
    assert(args.includes('a'.repeat(64)));assert(args.includes('--pull=never'));
    return {status:0,stdout:'codex 1.2.3\n'};
  });
  assert.throws(()=>verifyToolSandbox({...c,aiImage:'image:latest'},'codex','1.2.3'),{code:'E_AI_SANDBOX_UNAVAILABLE'});
});

test('CLI runtimes use separate HOME directories while CodeBuddy keeps its official login HOME',
  {skip:process.platform==='win32'?'POSIX ownership and mode required':false},t=>{
  const {runtimeHome}=require('../scripts/node-helper.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-homes-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const aiHome=path.join(dir,'ai-home');fs.mkdirSync(aiHome,{mode:0o700});
  const owner=fs.lstatSync(aiHome),c={aiHome,aiUid:owner.uid,aiGid:owner.gid};
  assert.equal(runtimeHome(c,'codebuddy'),aiHome);
  const qwen=runtimeHome(c,'qwen'),codex=runtimeHome(c,'codex');
  assert.notEqual(qwen,aiHome);assert.notEqual(codex,aiHome);assert.notEqual(qwen,codex);
  assert.equal(runtimeHome(c,'qwen'),qwen);
  assert.throws(()=>runtimeHome({...c,aiUid:owner.uid+1},'qwen'),{code:'E_AI_HOME'});
});

test('Claude native selection requires exact metadata, package integrity and pinned ELF content',t=>{
 const {runtimeCommand}=require('../scripts/node-helper.cjs'),crypto=require('node:crypto');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'claude-native-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.join(dir,'claude','versions','2.1.318'),main=path.join(root,'node_modules','@anthropic-ai','claude-code'),native=path.join(root,'node_modules','@anthropic-ai','claude-code-linux-x64');
 fs.mkdirSync(path.join(root,'bin'),{recursive:true});fs.mkdirSync(main,{recursive:true});fs.mkdirSync(native,{recursive:true});fs.writeFileSync(path.join(root,'bin','claude'),'stub');
 const elf=Buffer.alloc(64);Buffer.from('7f454c46','hex').copy(elf);elf[4]=2;elf[5]=1;elf.writeUInt16LE(62,18);const file=path.join(native,'claude');fs.writeFileSync(file,elf,{mode:0o755});fs.chmodSync(file,0o755);
 const pkg='@anthropic-ai/claude-code-linux-x64',integrity='sha512-test';
 fs.writeFileSync(path.join(main,'package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version:'2.1.318',bin:{claude:'bin/claude.exe'},optionalDependencies:{[pkg]:'2.1.318'}}));
 fs.writeFileSync(path.join(native,'package.json'),JSON.stringify({name:pkg,version:'2.1.318',os:['linux'],cpu:['x64'],libc:['glibc']}));
 fs.writeFileSync(path.join(root,'package-lock.json'),JSON.stringify({packages:{'':{dependencies:{'@anthropic-ai/claude-code':'2.1.318'}},'node_modules/@anthropic-ai/claude-code':{version:'2.1.318',optionalDependencies:{[pkg]:'2.1.318'}},['node_modules/'+pkg]:{version:'2.1.318',integrity,resolved:'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.318.tgz'}}}));
 const c={installRoot:dir},policy={version:'2.1.318',size:elf.length,sha256:crypto.createHash('sha256').update(elf).digest('hex'),integrity};
 const command=runtimeCommand(c,'claude','2.1.318',policy);assert.match(command.entrypoint,/claude-code-linux-x64\/claude$/);assert.deepEqual(command.prefix,[]);
 assert.throws(()=>runtimeCommand(c,'claude','2.1.318',{...policy,sha256:'0'.repeat(64)}),{code:'E_LOCAL_VALIDATION_REQUIRED'});
 fs.writeFileSync(path.join(native,'package.json'),JSON.stringify({name:pkg,version:'2.1.319',os:['linux'],cpu:['x64'],libc:['glibc']}));
 assert.throws(()=>runtimeCommand(c,'claude','2.1.318',policy),{code:'E_LOCAL_VALIDATION_REQUIRED'});
});


test('DeepSeek Harness patch requires an owner-selected HTTPS model and contains no secret',()=>{
  const {dshPatch}=require('../scripts/node-helper.cjs');
  const profile={model:'user-model',endpoint:'https://gateway.example/v1',credentialsRef:'owner-key'};
  const patch=dshPatch(profile),model=patch.find(v=>v.id==='agent-default-model'),routes=patch.find(v=>v.id==='llm-pi-ai');
  assert.equal(model.config.provider,'harmony-custom');assert.equal(model.config.model,'user-model');
  assert.equal(routes.config.providers['harmony-custom'].apiKeyEnv,'DSH_PROVIDER_API_KEY');
  assert.equal(routes.config.providers['harmony-custom'].baseURL,'https://gateway.example/v1');
  for(const id of ['tool-web','tool-bash','tool-fs','tool-subagent','plan-mode','ptc-runtime','workflow-ptc','llm-deepseek'])assert(patch.some(v=>v.id===id&&v.disabled===true));
  assert.equal(patch.find(v=>v.id==='approval').config.policy,'never');
  assert.deepEqual(patch.find(v=>v.id==='permission').config.presets['read-only'],{sandbox:'read-only',approval:'never'});
  assert(!JSON.stringify(patch).includes('owner-key'));
  for(const bad of [{...profile,endpoint:'http://gateway.example/v1'},{...profile,endpoint:'https://user:secret@gateway.example/v1'},
    {...profile,model:'default'},{...profile,credentialsRef:null}])assert.throws(()=>dshPatch(bad));
});


test('an inactive CLI and alternate model can be tested without switching or certifying the active account',async t=>{
 const {c,profile}=aiFixture(t),before=fs.readFileSync(c.activeProfileFile);
 const other={id:'shared-qwen',toolId:'qwen',version:'1.2.3',model:'model-a',models:['model-a','model-b'],credentialsRef:null,credentialsRevision:null};other.snapshotSha256=crypto.createHash('sha256').update(JSON.stringify(other)).digest('hex');
 fs.writeFileSync(path.join(c.stateDir,'ai-profile-snapshots.json'),JSON.stringify({version:1,profiles:{[other.id]:[other]}}),{mode:0o600});
 await runAction({op:'ai.run',text:'fixture'},c,{invokeAi:async()=> 'ok'});const status=aiStatus(c);let used;
 const result=await runAction({op:'ai.test',profileId:other.id,model:'model-b'},c,{invokeAi:async(_c,p)=>{used=p;return 'CLOUD_NODE_OK';}});
 assert.equal(result.ready,true);assert.equal(used.model,'model-b');const reported=await runAction({op:'ai.checks'},c);assert.equal(reported.checks[other.id].ready,true);assert.equal(reported.checks[other.id].model,'model-b');assert.deepEqual(fs.readFileSync(c.activeProfileFile),before);assert.deepEqual(aiStatus(c),status);const {snapshotSha256,...raw}=other;const activated={...raw,model:'model-b'};activated.snapshotSha256=crypto.createHash('sha256').update(JSON.stringify(activated)).digest('hex');fs.writeFileSync(c.activeProfileFile,JSON.stringify(activated));assert.equal(aiStatus(c).ready,true);for(const change of [{version:'1.2.4'},{endpoint:'https://changed.example/v1'},{credentialsRevision:'changed'}]){fs.writeFileSync(c.activeProfileFile,JSON.stringify({...activated,...change}));assert.equal(aiStatus(c).ready,false);}fs.writeFileSync(c.activeProfileFile,JSON.stringify(activated));
 await assert.rejects(runAction({op:'ai.test',profileId:other.id,model:'invented'},c),{code:'E_AI_PROFILE_CHANGED'});
});
