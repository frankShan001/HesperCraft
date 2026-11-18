'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pipeline, CHUNK_BYTES, parseManifest } = require('../src/pipeline');

const INDEX = 'entry/src/main/ets/pages/Index.ets';
const IDENTITY = { bundleName: 'com.example.approved', versionCode: 2000002, versionName: '2.0.2' };

async function fixture(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'harmony-pipeline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const templateDir = path.join(root, 'template');
  const profile = path.join(root, 'identity.json5');
  await fs.mkdir(path.join(templateDir, 'AppScope'), { recursive: true });
  await fs.mkdir(path.join(templateDir, 'entry/src/main/ets/pages'), { recursive: true });
  await fs.writeFile(path.join(templateDir, 'AppScope/app.json5'), JSON.stringify({ app: {
    bundleName: IDENTITY.bundleName, versionCode: 2000001, versionName: '2.0.1',
  } }));
  await fs.writeFile(path.join(templateDir, INDEX), 'old page');
  await fs.writeFile(path.join(templateDir, 'hvigorfile.ts'), 'trusted build hook');
  await fs.writeFile(path.join(templateDir, 'entry/build-profile.json5'), 'trusted module build configuration');
  await fs.writeFile(path.join(templateDir, 'build-profile.json5'), 'template profile must not copy');
  await fs.writeFile(profile, 'private profile fixture');
  const events = [];
  const calls = [];
  const provider = { call(_prompt, done) { calls.push('generate'); done(null, JSON.stringify({
    files: [{ path: INDEX, content: '@Entry\n@Component\nstruct Index {}' }],
  })); } };
  const runner = {
    async build({ workspace }) {
      calls.push('build');
      assert.equal(await fs.readFile(path.join(workspace, 'build-profile.json5'), 'utf8'), 'private profile fixture');
      assert.equal(await fs.readFile(path.join(workspace, 'entry/build-profile.json5'), 'utf8'),
        'trusted module build configuration');
      assert.equal(await fs.readFile(path.join(workspace, INDEX), 'utf8'), '@Entry\n@Component\nstruct Index {}');
      assert.equal(JSON.parse(await fs.readFile(path.join(workspace, 'AppScope/app.json5'), 'utf8')).app.versionCode,
        IDENTITY.versionCode);
      const hapPath = path.join(workspace, 'entry/build/default/outputs/default/entry-default-signed.hap');
      await fs.mkdir(path.dirname(hapPath), { recursive: true });
      await fs.writeFile(hapPath, 'signed fixture');
      return { hapPath };
    },
    async verifySignedHap() { calls.push('signing'); return { verified: true, ...IDENTITY }; },
  };
  const device = {
    async install({ hapPath, sha256, chunkBytes, emit }) {
      calls.push('install');
      assert.equal(chunkBytes, CHUNK_BYTES);
      assert.equal(sha256, crypto.createHash('sha256').update(await fs.readFile(hapPath)).digest('hex'));
      await emit({ stage: 'installing' });
      await emit({ stage: 'verifying' });
      return { receivedSha256: sha256, installedBundleName: IDENTITY.bundleName,
        installedVersionCode: IDENTITY.versionCode, installedVersionName: IDENTITY.versionName };
    },
  };
  const pipeline = new Pipeline({ workspaceRoot: path.join(root, 'tasks'), defaultAppId: 'approved',
    identityResolver: () => ({ templateDir, buildProfilePath: profile, ...IDENTITY }), runner, device,
    ...overrides });
  const task = { taskId: 'task-1', appId:'approved', text: '做一个本地计数器', kind: 'create' };
  const emit = async event => { events.push(event); };
  return { root, templateDir, profile, events, calls, provider, runner, device, pipeline, task, emit };
}

test('copies a trusted template, writes JSON files, verifies signature and installed identity in order', async t => {
  const f = await fixture(t);
  const result = await f.pipeline.run(f.task, { emit: f.emit, provider: f.provider });
  assert.deepEqual(f.calls, ['generate', 'build', 'signing', 'install']);
  assert.deepEqual(f.events.map(value => value.stage), [
    'preparing', 'preparing', 'generating', 'checking', 'building', 'signing', 'transferring',
    'installing', 'verifying', 'succeeded',
  ]);
  assert.equal(typeof f.events[1].evidence.workspace, 'string');
  assert.equal(result.bundleName, IDENTITY.bundleName);
  assert.equal(result.versionCode, IDENTITY.versionCode);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
});
test('generation cancellation exits before build or device install',async t=>{
  const f=await fixture(t),controller=new AbortController();
  const provider={call(_prompt,done,{signal}){signal.addEventListener('abort',()=>done(Object.assign(new Error(),{code:'E_TASK_CANCELLED'})),{once:true});}};
  const emit=async event=>{f.events.push(event);if(event.stage==='generating')controller.abort();};
  await assert.rejects(f.pipeline.run(f.task,{emit,provider,signal:controller.signal}),{code:'E_TASK_CANCELLED'});
  assert(!f.calls.includes('build'));assert(!f.calls.includes('install'));
  assert(!f.events.some(e=>e.stage==='failed'));
});
test('identity preparation completes before requested cancellation stops workspace and device work',async t=>{
  let entered;const ready=new Promise(resolve=>{entered=resolve;});let release;
  const hold=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{identityResolver:async()=>{entered();await hold;return {
    templateDir:f.templateDir,buildProfilePath:f.profile,...IDENTITY};}});
  const controller=new AbortController();
  const pending=f.pipeline.run(f.task,{emit:f.emit,provider:f.provider,signal:controller.signal});
  await ready;controller.abort();release();
  await assert.rejects(pending,{code:'E_TASK_CANCELLED'});
  assert.deepEqual(f.calls,[]);assert(!f.events.some(e=>e.stage==='failed'));
});
test('build cancellation stops before signing checkpoint and installation',async t=>{
  const f=await fixture(t),controller=new AbortController();
  f.runner.build=async({signal})=>await new Promise((_resolve,reject)=>{
    if(signal.aborted){reject(Object.assign(new Error(),{code:'E_TASK_CANCELLED'}));return;}
    signal.addEventListener('abort',()=>reject(Object.assign(new Error(),{code:'E_TASK_CANCELLED'})),{once:true});
  });
  const emit=async event=>{f.events.push(event);if(event.stage==='building')controller.abort();};
  await assert.rejects(f.pipeline.run(f.task,{emit,provider:f.provider,signal:controller.signal}),{code:'E_TASK_CANCELLED'});
  assert(!f.calls.includes('signing'));assert(!f.calls.includes('install'));
  assert(!f.events.some(e=>e.stage==='transferring'));
});

test('rejects path escape and privileged files before building', async t => {
  for (const forbidden of ['../outside.ets', 'entry/src/main/ets/pages/../../../../hvigorfile.ts',
    'entry/src/main/ets/pages/Index.ets\\..\\..\\hvigorfile.ts', 'build-profile.json5',
    'entry/oh-package.json5', 'entry/src/main/ets/entryability/EntryAbility.ets']) {
    const f = await fixture(t);
    f.provider.call = (_prompt, done) => done(null, JSON.stringify({ files: [{ path: forbidden, content: 'x' }] }));
    await assert.rejects(f.pipeline.run(f.task, { emit: f.emit, provider: f.provider }),
      error => error.code === 'E_GENERATION_PATH');
    assert(!f.calls.includes('build'));
    assert.equal(f.events.at(-1).stage, 'failed');
  }
});

test('unsigned artifact and mismatched installed version never report success', async t => {
  const unsigned = await fixture(t);
  unsigned.runner.verifySignedHap = async () => ({ verified: false, ...IDENTITY });
  await assert.rejects(unsigned.pipeline.run(unsigned.task, { emit: unsigned.emit, provider: unsigned.provider }),
    error => error.code === 'E_SIGNING_VERIFY');
  assert(!unsigned.calls.includes('install'));
  assert(!unsigned.events.some(value => value.stage === 'succeeded'));

  const mismatch = await fixture(t);
  mismatch.device.install = async ({ sha256, emit }) => {
    await emit({ stage: 'installing' });
    await emit({ stage: 'verifying' });
    return { receivedSha256: sha256, installedBundleName: IDENTITY.bundleName,
      installedVersionCode: 1, installedVersionName: IDENTITY.versionName };
  };
  await assert.rejects(mismatch.pipeline.run(mismatch.task, { emit: mismatch.emit, provider: mismatch.provider }),
    error => error.code === 'E_INSTALL_VERIFY');
  assert(!mismatch.events.some(value => value.stage === 'succeeded'));
});

test('build failure stops before signing and delivery and exposes only a safe error', async t => {
  const f = await fixture(t);
  f.runner.build = async () => { throw new Error('secret build output must not escape'); };
  await assert.rejects(f.pipeline.run(f.task, { emit: f.emit, provider: f.provider }), error => {
    assert.equal(error.code, 'E_BUILD_FAILED');
    assert(!error.message.includes('secret build output'));
    return true;
  });
  assert(!f.calls.includes('signing'));
  assert(!f.calls.includes('install'));
  assert(!f.events.some(value => value.stage === 'succeeded'));
});

test('an unbound identity or failed persistence stops later side effects', async t => {
  const unbound = await fixture(t, { identityResolver: () => undefined });
  await assert.rejects(unbound.pipeline.run(unbound.task, { emit: unbound.emit, provider: unbound.provider }),
    error => error.code === 'E_IDENTITY_UNAVAILABLE');
  assert.deepEqual(unbound.calls, []);

  const persistence = await fixture(t);
  await assert.rejects(persistence.pipeline.run(persistence.task, {
    provider: persistence.provider, emit: async () => { throw new Error('disk failed'); },
  }), error => error.code === 'E_TASK_PERSIST');
  assert.deepEqual(persistence.calls, []);
});
test('resume verifies retained HAP and identity without regenerating or rebuilding', async t => {
  const f = await fixture(t);
  f.pipeline.identityResolver = () => ({templateDir:f.templateDir,buildProfilePath:f.profile,...IDENTITY,certSha256:'a'.repeat(64)});
  f.pipeline.device = { async install() { throw Object.assign(new Error('offline'),{code:'E_DEVICE_CHANNEL'}); } };
  await assert.rejects(f.pipeline.run(f.task,{emit:f.emit,provider:f.provider}),{code:'E_DEVICE_CHANNEL'});
  const checkpoint=f.events.find(e=>e.stage==='transferring').evidence;
  const workspace=f.events.find(e=>e.evidence?.workspace).evidence.workspace;
  const task={...f.task,stage:'resume_queued',workspace,artifact:{checkpointVersion:1,path:checkpoint.artifactPath,sha256:checkpoint.sha256,bytes:checkpoint.artifactBytes,appId:checkpoint.appId,bundleName:checkpoint.bundleName,versionCode:checkpoint.versionCode,versionName:checkpoint.versionName,certSha256:checkpoint.certSha256,installationPossible:false}};
  f.pipeline.device=f.device;
  const value=await f.pipeline.resume(task,{emit:f.emit});
  assert.equal(value.versionCode,IDENTITY.versionCode);
  assert.deepEqual(f.calls,['generate','build','signing','signing','install']);
});
test('resume rejects modified artifact, wrong identity and installation uncertainty', async t => {
  const f=await fixture(t);f.pipeline.identityResolver=()=>({templateDir:f.templateDir,buildProfilePath:f.profile,...IDENTITY,certSha256:'a'.repeat(64)});
  f.pipeline.device={async install(){throw Object.assign(new Error(),{code:'E_DEVICE_CHANNEL'});}};
  await assert.rejects(f.pipeline.run(f.task,{emit:f.emit,provider:f.provider}),{code:'E_DEVICE_CHANNEL'});
  const c=f.events.find(e=>e.stage==='transferring').evidence; const workspace=f.events.find(e=>e.evidence?.workspace).evidence.workspace;
  const task={...f.task,stage:'resume_queued',workspace,artifact:{checkpointVersion:1,path:c.artifactPath,sha256:c.sha256,bytes:c.artifactBytes,appId:c.appId,bundleName:c.bundleName,versionCode:c.versionCode,versionName:c.versionName,certSha256:c.certSha256,installationPossible:false}};
  await fs.writeFile(c.artifactPath,'tampered');
  await assert.rejects(f.pipeline.resume(task,{emit:f.emit}),{code:'E_RESUME_ARTIFACT'});
  await fs.writeFile(c.artifactPath,'signed fixture');
  await assert.rejects(f.pipeline.resume({...task,artifact:{...task.artifact,bundleName:'com.example.other'}},{emit:f.emit}),{code:'E_RESUME_IDENTITY'});
  await assert.rejects(f.pipeline.resume({...task,artifact:{...task.artifact,installationPossible:true}},{emit:f.emit}),{code:'E_RESUME_UNCERTAIN'});
  assert(!f.calls.includes('install'));
});
test('improve uses a verified successful source baseline in a new workspace and retains the base', async t => {
  const f=await fixture(t);const pin='a'.repeat(64);let version=IDENTITY.versionCode;
  f.pipeline.identityResolver=()=>({templateDir:f.templateDir,buildProfilePath:f.profile,...IDENTITY,versionCode:version,versionName:version===IDENTITY.versionCode?IDENTITY.versionName:'2.0.3',certSha256:pin});
  const first={...f.task,ownerId:'owner',deviceId:'device'};
  await f.pipeline.run(first,{emit:f.emit,provider:f.provider});
  const c=f.events.find(e=>e.stage==='transferring').evidence;const workspace=f.events.find(e=>e.evidence?.workspace).evidence.workspace;
  const base={...first,state:'succeeded',workspace,artifact:{appId:c.appId,bundleName:c.bundleName,versionCode:c.versionCode,versionName:c.versionName,certSha256:c.certSha256,sourceFiles:c.sourceFiles}};
  const before=await fs.readFile(path.join(workspace,INDEX),'utf8'); version++;
  let prompt='';const provider={call(text,done){prompt=text;done(null,JSON.stringify({files:[{path:INDEX,content:'improved page'}]}));}};
  f.pipeline.runner={async build({workspace:next,identity}){assert.notEqual(next,workspace);assert.equal(await fs.readFile(path.join(next,INDEX),'utf8'),'improved page');const hapPath=path.join(next,'entry/build/default/outputs/default/entry-default-signed.hap');await fs.mkdir(path.dirname(hapPath),{recursive:true});await fs.writeFile(hapPath,'improved artifact');return {hapPath};},async verifySignedHap({identity}) {return {verified:true,bundleName:identity.bundleName,versionCode:identity.versionCode,versionName:identity.versionName};}};
  f.pipeline.device={async install({sha256,bundleName,versionCode,versionName}) {return {receivedSha256:sha256,installedBundleName:bundleName,installedVersionCode:versionCode,installedVersionName:versionName};}};
  const improve={taskId:'task-2',appId:'approved',ownerId:'owner',deviceId:'device',kind:'improve',baseTaskId:first.taskId,text:'增加重置按钮'};
  const result=await f.pipeline.run(improve,{emit:f.emit,provider,baseTask:base});
  assert.equal(result.versionCode,version);assert(prompt.includes(JSON.stringify(before)));assert.equal(await fs.readFile(path.join(workspace,INDEX),'utf8'),before);
  await fs.writeFile(path.join(workspace,INDEX),'tampered');
  await assert.rejects(f.pipeline.run({...improve,taskId:'task-3'},{emit:f.emit,provider,baseTask:base}),{code:'E_IMPROVE_BASE_CHANGED'});
  await assert.rejects(f.pipeline.run({...improve,taskId:'task-4',deviceId:'other'},{emit:f.emit,provider,baseTask:base}),{code:'E_IMPROVE_BASE'});
});
test('generated string resources cannot replace two app names; improve keeps its name',async t=>{
  const names=['记事本','计时器'];
  for(const name of names) {
    const f=await fixture(t),pin='c'.repeat(64);let version=IDENTITY.versionCode,builds=0;
    const appStrings=path.join(f.templateDir,'AppScope/resources/base/element/string.json');
    const entryStrings=path.join(f.templateDir,'entry/src/main/resources/base/element/string.json');
    await fs.mkdir(path.dirname(appStrings),{recursive:true});await fs.mkdir(path.dirname(entryStrings),{recursive:true});
    await fs.writeFile(appStrings,JSON.stringify({string:[{name:'app_name',value:'旧模板名'}]}));
    await fs.writeFile(entryStrings,JSON.stringify({string:[{name:'EntryAbility_label',value:'旧模板名'}]}));
    f.pipeline.identityResolver=()=>({templateDir:f.templateDir,buildProfilePath:f.profile,...IDENTITY,
      versionCode:version,versionName:version===IDENTITY.versionCode?'2.0.2':'2.0.3',certSha256:pin,displayName:name});
    const generated=JSON.stringify({files:[{path:INDEX,content:'@Entry\n@Component\nstruct Index {}'},
      {path:'entry/src/main/resources/base/element/string.json',content:JSON.stringify({string:[
        {name:'EntryAbility_label',value:'恶意改名'},{name:'module_desc',value:'恶意改名'},
        {name:'EntryAbility_desc',value:'恶意改名'},{name:'business_hint',value:'业务文案'}]})}]});
    const provider={call(_prompt,done){done(null,generated);}};
    f.pipeline.runner={async build({workspace,identity}){
      builds++;
      const scope=JSON.parse(await fs.readFile(path.join(workspace,'AppScope/resources/base/element/string.json'),'utf8')).string;
      const entry=JSON.parse(await fs.readFile(path.join(workspace,'entry/src/main/resources/base/element/string.json'),'utf8')).string;
      assert.equal(scope.find(item=>item.name==='app_name').value,name);
      for(const key of ['EntryAbility_label','module_desc'])assert.equal(entry.find(item=>item.name===key).value,name);
      assert.equal(entry.find(item=>item.name==='EntryAbility_desc').value,name+'应用');
      assert.equal(entry.find(item=>item.name==='business_hint').value,'业务文案');
      const metadata=JSON.parse(await fs.readFile(path.join(workspace,'AppScope/app.json5'),'utf8')).app;
      assert.equal(metadata.bundleName,identity.bundleName);assert.equal(metadata.versionCode,identity.versionCode);
      const hapPath=path.join(workspace,'entry/build/default/outputs/default/entry-default-signed.hap');
      await fs.mkdir(path.dirname(hapPath),{recursive:true});await fs.writeFile(hapPath,'signed fixture');return {hapPath};
    },async verifySignedHap({identity}){return {verified:true,bundleName:identity.bundleName,
      versionCode:identity.versionCode,versionName:identity.versionName};}};
    f.pipeline.device={async install({sha256,bundleName,versionCode,versionName}){
      return {receivedSha256:sha256,installedBundleName:bundleName,
        installedVersionCode:versionCode,installedVersionName:versionName};}};
    const first={...f.task,ownerId:'owner',deviceId:'device'};
    await f.pipeline.run(first,{emit:f.emit,provider});
    const checkpoint=f.events.find(e=>e.stage==='transferring').evidence;
    const workspace=f.events.find(e=>e.evidence?.workspace).evidence.workspace;
    const base={...first,state:'succeeded',workspace,artifact:{appId:checkpoint.appId,bundleName:checkpoint.bundleName,
      versionCode:checkpoint.versionCode,versionName:checkpoint.versionName,certSha256:checkpoint.certSha256,
      sourceFiles:checkpoint.sourceFiles}};
    version++;
    await f.pipeline.run({taskId:'improve-task',appId:'approved',ownerId:'owner',deviceId:'device',kind:'improve',
      baseTaskId:first.taskId,text:'继续修改'}, {emit:f.emit,provider,baseTask:base});
    assert.equal(builds,2);
  }
});
test('repair output preserves bound Ability label while retaining business strings',async t=>{
  const f=await fixture(t),name='回修工具';let builds=0,calls=0;
  const appStrings=path.join(f.templateDir,'AppScope/resources/base/element/string.json');
  const entryStrings=path.join(f.templateDir,'entry/src/main/resources/base/element/string.json');
  await fs.mkdir(path.dirname(appStrings),{recursive:true});await fs.mkdir(path.dirname(entryStrings),{recursive:true});
  await fs.writeFile(appStrings,JSON.stringify({string:[{name:'app_name',value:'旧名'}]}));
  await fs.writeFile(entryStrings,JSON.stringify({string:[{name:'EntryAbility_label',value:'旧名'}]}));
  f.pipeline.identityResolver=()=>({templateDir:f.templateDir,buildProfilePath:f.profile,...IDENTITY,displayName:name});
  const provider={call(_prompt,done){calls++;done(null,JSON.stringify({files:[
    {path:INDEX,content:'@Entry\n@Component\nstruct Index {}'},
    {path:'entry/src/main/resources/base/element/string.json',content:JSON.stringify({string:[
      {name:'EntryAbility_label',value:'回修恶意改名'},{name:'business_hint',value:'业务文案'}]})}]}));}};
  const original=f.runner.build.bind(f.runner);
  f.runner.build=async args=>{builds++;
    const strings=JSON.parse(await fs.readFile(path.join(args.workspace,'entry/src/main/resources/base/element/string.json'),'utf8')).string;
    assert.equal(strings.find(item=>item.name==='EntryAbility_label').value,name);
    assert.equal(strings.find(item=>item.name==='business_hint').value,'业务文案');
    if(builds===1){const log=path.join(args.workspace,'.tool-logs/build.log');await fs.mkdir(path.dirname(log),{recursive:true});
      await fs.writeFile(log,'ERROR ArkTS1234');throw Object.assign(new Error(),{code:'E_COMMAND_FAILED'});}
    return original(args);
  };
  await f.pipeline.run(f.task,{emit:f.emit,provider});
  assert.equal(builds,2);assert.equal(calls,2);
});

test('build source mutation prevents checkpoint and installation', async t => {
  const f=await fixture(t);const build=f.runner.build;
  f.runner.build=async args=>{const result=await build(args);await fs.writeFile(path.join(args.workspace,INDEX),'unexpected change');return result;};
  await assert.rejects(f.pipeline.run(f.task,{emit:f.emit,provider:f.provider}),{code:'E_BUILD_SOURCE_CHANGED'});
  assert(!f.calls.includes('install'));assert(!f.events.some(value=>value.stage==='transferring'));
});
test('one bounded repair uses only safe compiler codes and retains file allowlist', async t => {
  const f=await fixture(t);let builds=0, prompts=[];
  const original=f.runner.build;
  f.runner.build=async args=>{builds++;if(builds===1){const dir=path.join(args.workspace,'.tool-logs');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'build.log'),'ERROR ArkTS1234 private-secret-marker C:\\sensitive\\path');throw Object.assign(new Error('private-secret-marker'),{code:'E_COMMAND_FAILED'});}return original(args);};
  const provider={call(prompt,done){prompts.push(prompt);done(null,JSON.stringify({files:[{path:INDEX,content:'@Entry\n@Component\nstruct Index {}'}],userSummary:prompts.length===1?'初版说明':'回修后说明'}));}};
  const result=await f.pipeline.run(f.task,{emit:f.emit,provider});assert.equal(result.userSummary,'回修后说明');assert.equal(result.versionCode,IDENTITY.versionCode);assert.equal(builds,2);assert.equal(prompts.length,2);
  assert(prompts[1].includes('ArkTS1234'));assert(!prompts[1].includes('private-secret-marker'));assert(!prompts[1].includes('sensitive'));
  assert(f.events.some(event=>event.stage==='repairing'));
});
test('repair is bounded to one attempt and cannot write outside allowed files', async t => {
  const f=await fixture(t);let builds=0,calls=0;
  f.runner.build=async args=>{builds++;const dir=path.join(args.workspace,'.tool-logs');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'build.log'),'ERROR ArkTS1234');throw Object.assign(new Error(),{code:'E_COMMAND_FAILED'});};
  const provider={call(_prompt,done){calls++;done(null,JSON.stringify({files:[{path:INDEX,content:'page'}]}));}};
  await assert.rejects(f.pipeline.run(f.task,{emit:f.emit,provider}),{code:'E_BUILD_FAILED'});assert.equal(builds,2);assert.equal(calls,2);
  const g=await fixture(t);let requests=0;
  g.runner.build=async args=>{const dir=path.join(args.workspace,'.tool-logs');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'build.log'),'ERROR ArkTS1234');throw Object.assign(new Error(),{code:'E_COMMAND_FAILED'});};
  const bad={call(_prompt,done){requests++;done(null,JSON.stringify({files:[{path:requests===1?INDEX:'hvigorfile.ts',content:'x'}]}));}};
  await assert.rejects(g.pipeline.run(g.task,{emit:g.emit,provider:bad}),{code:'E_GENERATION_PATH'});
});
test('build failures without recognized compiler codes are not sent to AI for repair', async t => {
  const f=await fixture(t);let builds=0,calls=0;
  f.runner.build=async args=>{builds++;const dir=path.join(args.workspace,'.tool-logs');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'build.log'),'ERROR signing password private-marker');throw Object.assign(new Error(),{code:'E_COMMAND_FAILED'});};
  const provider={call(_prompt,done){calls++;done(null,JSON.stringify({files:[{path:INDEX,content:'page'}]}));}};
  await assert.rejects(f.pipeline.run(f.task,{emit:f.emit,provider}),{code:'E_BUILD_FAILED'});assert.equal(builds,1);assert.equal(calls,1);assert(!f.events.some(event=>event.stage==='repairing'));
});
test('untyped ArkTS undefined-name diagnostic becomes a fixed safe category', async t => {
  const f=await fixture(t);let builds=0,prompts=[];const original=f.runner.build;
  f.runner.build=async args=>{builds++;if(builds===1){const dir=path.join(args.workspace,'.tool-logs');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'build.log'),"ArkTS:ERROR Cannot find name 'private-symbol'\nArkTS Compiler Error");throw Object.assign(new Error(),{code:'E_COMMAND_FAILED'});}return original(args);};
  const provider={call(prompt,done){prompts.push(prompt);done(null,JSON.stringify({files:[{path:INDEX,content:'@Entry\n@Component\nstruct Index {}'}]}));}};
  await f.pipeline.run(f.task,{emit:f.emit,provider});assert.equal(builds,2);assert(prompts[1].includes('ARKTS_UNDEFINED_NAME'));assert(!prompts[1].includes('private-symbol'));
});
test('hard-linked business source is rejected rather than modifying another file', async t => {
  const f=await fixture(t);const original=f.runner.build;
  f.runner.build=async args=>{const result=await original(args);const target=path.join(args.workspace,INDEX);await fs.unlink(target);await fs.link(f.profile,target);return result;};
  await assert.rejects(f.pipeline.run(f.task,{emit:f.emit,provider:f.provider}),{code:'E_IMPROVE_SOURCE'});
  assert.equal(await fs.readFile(f.profile,'utf8'),'private profile fixture');assert(!f.calls.includes('install'));
});
test('Windows CLI rejects oversized improve input before launching a new process', async t => {
  if (process.platform !== 'win32') return t.skip('Windows command-line bound');
  const f=await fixture(t),pin='a'.repeat(64);let version=1,calls=0;
  f.pipeline.identityResolver=()=>({templateDir:f.templateDir,buildProfilePath:f.profile,bundleName:'com.example.approved',versionCode:version,versionName:'1.0.'+version,certSha256:pin});
  f.pipeline.runner={async build({workspace}){const hapPath=path.join(workspace,'entry/build/default/outputs/default/entry-default-signed.hap');await fs.mkdir(path.dirname(hapPath),{recursive:true});await fs.writeFile(hapPath,'signed');return {hapPath};},async verifySignedHap({identity}){return {verified:true,bundleName:identity.bundleName,versionCode:identity.versionCode,versionName:identity.versionName};}};
  f.pipeline.device={async install({sha256,bundleName,versionCode,versionName}){return {receivedSha256:sha256,installedBundleName:bundleName,installedVersionCode:versionCode,installedVersionName:versionName};}};
  const provider={name:'cli',call(_prompt,done){calls++;done(null,JSON.stringify({files:[{path:INDEX,content:'x'.repeat(25000)}]}));}};
  const first={...f.task,ownerId:'owner',deviceId:'device'};await f.pipeline.run(first,{emit:f.emit,provider});
  const c=f.events.find(e=>e.stage==='transferring').evidence,workspace=f.events.find(e=>e.evidence?.workspace).evidence.workspace;
  const baseTask={...first,state:'succeeded',workspace,artifact:{appId:c.appId,bundleName:c.bundleName,versionCode:c.versionCode,versionName:c.versionName,certSha256:c.certSha256,sourceFiles:c.sourceFiles}};version=2;
  await assert.rejects(f.pipeline.run({taskId:'task-2',appId:'approved',ownerId:'owner',deviceId:'device',kind:'improve',baseTaskId:first.taskId,text:'add'}, {emit:f.emit,provider,baseTask}),{code:'E_AI_INPUT_LIMIT'});
  assert.equal(calls,1);
});


test('generation summary schema is bounded and rejects unknown fields', () => {
  const files = [{path: INDEX, content:'page'}];
  assert.deepEqual(parseManifest(JSON.stringify({files})), files);
  assert.deepEqual(parseManifest(JSON.stringify({userSummary:'计数器',files})), files);
  for (const extra of [{userSummary:''},{userSummary:'x'.repeat(2001)},{userSummary:42},
    {userSummary:'bad\u0000value'},{userSummary:null},{thought:'private'}]) {
    assert.throws(() => parseManifest(JSON.stringify({files,...extra})), {code:'E_GENERATION_FORMAT'});
  }
});

test('generation description passes through successful verified delivery and its checkpoint', async t => {
  const f = await fixture(t);
  const provider = {call(prompt, done) {
    assert.match(prompt, /userSummary/); assert.match(prompt, /不要包含内部思考/);
    done(null, JSON.stringify({files:[{path:INDEX,content:'@Entry\n@Component\nstruct Index {}'}],userSummary:'提供计数与重置。'}));
  }};
  const result = await f.pipeline.run(f.task,{emit:f.emit,provider});
  assert.equal(result.userSummary,'提供计数与重置。');
  assert.equal(f.events.find(e=>e.stage==='transferring').evidence.userSummary,result.userSummary);
});

test('personal app icons use the AI drawing and reject an empty design',()=>{
 const {renderIcon}=require('../src/launcher-icon');
 const draw=color=>renderIcon(JSON.stringify({background:'#142B45',shapes:[{color,points:[[108,40],[165,150],[50,150]]}]}));
 const first=draw('#F2DC91');
 assert.equal(first.readUInt32BE(16),216);assert.equal(first.readUInt32BE(20),216);
 assert.notDeepEqual(first,draw('#56CFBB'));
 assert.throws(()=>draw('#142B45'),{code:'E_APP_ICON_DESIGN'});
});
