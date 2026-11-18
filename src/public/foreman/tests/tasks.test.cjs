'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskStore } = require('../src/tasks');
function setup(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-task-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
const input = { ownerId: 'owner', deviceId: 'device', requestId: 'request-1', text: '需求', appId:'approved' };
test('durable snapshots, idempotency, device isolation and sequence', t => {
  const dir = setup(t); let store = new TaskStore(dir);
  const first = store.create(input); assert.equal(first.created, true);
  const finished = store.transition(first.task.taskId, { state: 'completed', stage: 'done', result: { status: 'ok' } });
  assert.equal(finished.seq, 2); store.close(); store = new TaskStore(dir);
  assert.throws(()=>store.create({ ...input, text: '不同内容' }),{code:'E_TASK_REQUEST_CONFLICT'});
  const repeated = store.create(input);
  assert.equal(repeated.created, false); assert.equal(repeated.task.taskId, first.task.taskId);
  assert.equal(repeated.task.state, 'completed'); assert.deepEqual(store.pending(), []);
  assert.throws(() => store.get(first.task.taskId, 'owner', 'other'), { code: 'E_TASK_NOT_FOUND' });
  assert.deepEqual(store.list('owner', 'other'), []);
  assert.equal(store.list('owner', 'device', 1)[0].seq, 2);
  const next = store.create({ ...input, requestId: 'request-2' }); assert.equal(next.task.seq, 3);
  store.close();
});
test('restart interrupts running work but retains queued work', t => {
  const dir = setup(t); let store = new TaskStore(dir);
  const running = store.create(input).task;
  store.transition(running.taskId, { state: 'running', stage: 'building' });
  const queued = store.create({ ...input, requestId: 'queued' }).task;
  store.close(); store = new TaskStore(dir);
  const recovered = store.get(running.taskId, 'owner', 'device');
  assert.equal(recovered.state, 'interrupted'); assert.equal(recovered.error.code, 'E_TASK_INTERRUPTED');
  assert.match(recovered.error.message, /检查/); assert.equal(recovered.seq, 4);
  assert.equal(store.list('owner', 'device').length, 2);
  assert.deepEqual(store.pending().map(item => item.taskId), [queued.taskId]); store.close();
  store = new TaskStore(dir); assert.equal(store.get(running.taskId, 'owner', 'device').seq, 4); store.close();
});
test('lock competition and invalid inputs or damaged files fail safely', t => {
  const dir = setup(t); const store = new TaskStore(dir);
  assert.throws(() => new TaskStore(dir), { code: 'E_TASK_LOCKED' });
  assert.throws(() => store.create({ ...input, requestId: '../bad' }), { code: 'E_TASK_ID' });
  store.close(); fs.writeFileSync(path.join(dir, 'tasks.json'), '{broken');
  assert.throws(() => new TaskStore(dir), { code: 'E_TASK_CORRUPT' });
  assert.equal(fs.existsSync(path.join(dir, '.task-store.lock')), false);
});
test('a live task-store owner is rejected without opening a recovery gate',t=>{
  const dir=setup(t),store=new TaskStore(dir),gate=path.join(dir,'.task-store.lock.recovery');
  const original=fs.openSync;let recoveryOpens=0;
  try {
    fs.openSync=function(target,...args){if(target===gate)recoveryOpens++;return original.call(this,target,...args);};
    assert.throws(()=>new TaskStore(dir),{code:'E_TASK_LOCKED'});
  } finally {fs.openSync=original;}
  assert.equal(recoveryOpens,0);assert.equal(fs.existsSync(gate),false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'.task-store.lock'),'utf8')).pid,process.pid);
  store.close();
});
test('unknown task-store lock ownership remains fail closed',t=>{
  const dir=setup(t),lock=path.join(dir,'.task-store.lock');
  fs.writeFileSync(lock,JSON.stringify({pid:123,token:'a'.repeat(48)}));
  const original=process.kill;
  try {process.kill=()=>{throw Object.assign(new Error('denied'),{code:'EPERM'});};
    assert.throws(()=>new TaskStore(dir),{code:'E_TASK_LOCKED'});
  } finally {process.kill=original;}
  assert.equal(JSON.parse(fs.readFileSync(lock,'utf8')).pid,123);
  assert.equal(fs.existsSync(lock+'.recovery'),false);
});
test('failed persistence does not acknowledge or change memory', t => {
  const dir = setup(t); const store = new TaskStore(dir); const task = store.create(input).task;
  const save = store.save; store.save = () => { const e = new Error('failed'); e.code = 'E_TASK_WRITE'; throw e; };
  assert.throws(() => store.transition(task.taskId, { state: 'running' }), { code: 'E_TASK_WRITE' });
  assert.equal(store.get(task.taskId, 'owner', 'device').state, 'queued'); store.save = save; store.close();
  const reopened = new TaskStore(dir); assert.equal(reopened.get(task.taskId, 'owner', 'device').state, 'queued'); reopened.close();
});
test('Windows transient rename failures retry atomically and preserve acknowledged snapshots', t => {
  const dir = setup(t), store = new TaskStore(dir), task = store.create(input).task;
  const originalRename = fs.renameSync, platform = Object.getOwnPropertyDescriptor(process, 'platform');
  let attempts = 0;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    fs.renameSync = (...args) => {
      if (++attempts <= 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return originalRename(...args);
    };
    store.transition(task.taskId, { state: 'running' });
    assert.equal(attempts, 3);
    const prior = fs.readFileSync(path.join(dir, 'tasks.json'));
    attempts = 0;
    fs.renameSync = () => { attempts++; throw Object.assign(new Error('busy'), { code: 'EPERM' }); };
    assert.throws(() => store.transition(task.taskId, { state: 'failed' }), { code: 'E_TASK_WRITE' });
    assert.equal(attempts, 5);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'tasks.json')), prior);
    assert.equal(store.get(task.taskId, 'owner', 'device').state, 'running');
    assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.tmp')).length, 0);
  } finally {
    fs.renameSync = originalRename; Object.defineProperty(process, 'platform', platform); store.close();
  }
});
test('rename does not retry unrelated errors or sharing errors on other platforms', t => {
  const dir = setup(t), store = new TaskStore(dir), task = store.create(input).task;
  const originalRename = fs.renameSync, platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    for (const [system, code] of [['win32', 'EIO'], ['linux', 'EBUSY']]) {
      let attempts = 0;
      Object.defineProperty(process, 'platform', { value: system });
      fs.renameSync = () => { attempts++; throw Object.assign(new Error('failure'), { code }); };
      assert.throws(() => store.transition(task.taskId, { state: 'running' }), { code: 'E_TASK_WRITE' });
      assert.equal(attempts, 1);
      assert.equal(store.get(task.taskId, 'owner', 'device').state, 'queued');
    }
  } finally {
    fs.renameSync = originalRename; Object.defineProperty(process, 'platform', platform); store.close();
  }
});
test('abrupt process exit reclaims stale lock and marks running task interrupted', t => {
  const { spawnSync } = require('node:child_process');
  const dir = setup(t);
  const code = `const {TaskStore}=require(${JSON.stringify(path.resolve(__dirname, '../src/tasks'))}); const s=new TaskStore(process.argv[1]); const t=s.create({ownerId:'owner',deviceId:'device',requestId:'crash',text:'request',appId:'approved'}).task; s.transition(t.taskId,{state:'running',stage:'building'});`;
  const child = spawnSync(process.execPath, ['-e', code, dir], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const store = new TaskStore(dir);
  assert.equal(store.list('owner', 'device')[0].error.code, 'E_TASK_INTERRUPTED');
  store.close();
});
test('explicit resume survives restart, enforces identity scope and refuses uncertain install', t => {
  const dir = setup(t); let store = new TaskStore(dir);
  const task = store.create(input).task;
  const artifact = { checkpointVersion:1, path:'workspace/signed.hap', sha256:'a'.repeat(64), bytes:10,
    appId:'approved', bundleName:'com.example.app',versionCode:1,versionName:'1.0.0',certSha256:'a'.repeat(64),installationPossible:false };
  store.transition(task.taskId,{state:'running',stage:'transferring',workspace:'workspace',artifact});
  store.close(); store = new TaskStore(dir);
  assert.throws(()=>store.requestResume(task.taskId,'owner','other'),{code:'E_TASK_NOT_FOUND'});
  const resumed=store.requestResume(task.taskId,'owner','device'); assert.equal(resumed.stage,'resume_queued');
  assert.equal(store.requestResume(task.taskId,'owner','device').seq,resumed.seq);
  store.transition(task.taskId,{state:'running',stage:'installing',artifact:{...artifact,installationPossible:true}});
  store.close(); store=new TaskStore(dir);
  assert.throws(()=>store.requestResume(task.taskId,'owner','device'),{code:'E_RESUME_UNCERTAIN'});store.close();
});
test('improve binds only a successful same-device source baseline and preserves idempotency', t => {
  const dir=setup(t), store=new TaskStore(dir);const base=store.create(input).task;
  store.transition(base.taskId,{state:'succeeded',stage:'succeeded',workspace:'private-workspace',artifact:{appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}],certSha256:'b'.repeat(64)}});
  assert.throws(()=>store.create({...input,requestId:'change-1',kind:'improve',baseTaskId:base.taskId,deviceId:'other'}),{code:'E_IMPROVE_BASE'});
  const first=store.create({...input,requestId:'change-1',kind:'improve',baseTaskId:base.taskId});assert.equal(first.created,true);assert.equal(first.task.baseTaskId,base.taskId);
  const second=store.create({...input,requestId:'change-1',kind:'improve',baseTaskId:base.taskId});assert.equal(second.created,false);assert.equal(second.task.taskId,first.task.taskId);
  store.close();const reopened=new TaskStore(dir);assert.equal(reopened.get(first.task.taskId,'owner','device').baseTaskId,base.taskId);reopened.close();
});
test('queued cancellation is scoped, durable and never claims running work stopped', t => {
  const dir=setup(t);let store=new TaskStore(dir);const task=store.create(input).task;
  assert.throws(()=>store.cancelQueued(task.taskId,'owner','other'),{code:'E_TASK_NOT_FOUND'});
  const cancelled=store.cancelQueued(task.taskId,'owner','device');assert.equal(cancelled.state,'cancelled');
  assert.equal(store.cancelQueued(task.taskId,'owner','device').seq,cancelled.seq);assert.deepEqual(store.pending(),[]);
  const running=store.create({...input,requestId:'running'}).task;store.transition(running.taskId,{state:'running',stage:'building'});
  assert.throws(()=>store.cancelQueued(running.taskId,'owner','device'),{code:'E_CANCEL_RUNNING'});
  store.close();store=new TaskStore(dir);assert.equal(store.get(task.taskId,'owner','device').state,'cancelled');store.close();
});
test('legacy successful task without source provenance is not silently adopted as improve base', t => {
  const dir=setup(t), store=new TaskStore(dir), old=store.create(input).task;
  store.transition(old.taskId,{state:'succeeded',stage:'succeeded',workspace:'legacy-workspace',artifact:{path:'legacy.hap',sha256:'a'.repeat(64),bytes:1}});
  assert.throws(()=>store.create({...input,requestId:'change',kind:'improve',baseTaskId:old.taskId}),{code:'E_IMPROVE_BASE'});
  assert.equal(store.list('owner','device').length,1);store.close();
});
test('latest successful bundle alone is an improve baseline across restart and app IDs', t => {
  const dir=setup(t);let store=new TaskStore(dir);
  const artifact=(appId,bundleName,versionCode)=>({appId,bundleName,versionCode,versionName:`1.0.${versionCode}`,
    certSha256:'b'.repeat(64),sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}]});
  const first=store.create({...input,appId:'old-app'}).task;
  store.transition(first.taskId,{state:'succeeded',stage:'succeeded',workspace:'first-workspace',artifact:artifact('old-app','com.example.app',1)});
  const queued=store.create({...input,appId:'old-app',requestId:'queued-improve',kind:'improve',baseTaskId:first.taskId}).task;
  const second=store.create({...input,appId:'new-app',requestId:'second'}).task;
  store.transition(second.taskId,{state:'succeeded',stage:'succeeded',workspace:'second-workspace',artifact:artifact('new-app','com.example.app',2)});
  assert.throws(()=>store.create({...input,appId:'old-app',requestId:'stale',kind:'improve',baseTaskId:first.taskId}),{code:'E_IMPROVE_BASE_STALE'});
  assert.throws(()=>store.assertRunnable(queued),{code:'E_IMPROVE_BASE_STALE'});
  assert.equal(store.canImprove(store.get(first.taskId,'owner','device')),false);
  assert.equal(store.canImprove(store.get(second.taskId,'owner','device')),true);
  const view=store.listForSync('owner','device');assert.equal(view.find(t=>t.taskId===first.taskId).canImprove,false);
  assert.equal(view.find(t=>t.taskId===second.taskId).canImprove,true);
  assert.equal(store.create({...input,appId:'new-app',requestId:'current',kind:'improve',baseTaskId:second.taskId}).created,true);
  const otherDevice=store.create({...input,deviceId:'other-device',requestId:'other'}).task;
  store.transition(otherDevice.taskId,{state:'succeeded',stage:'succeeded',workspace:'other-workspace',artifact:artifact('old-app','com.example.app',3)});
  assert.equal(store.canImprove(store.get(second.taskId,'owner','device')),true);
  const otherBundle=store.create({...input,requestId:'other-bundle'}).task;
  store.transition(otherBundle.taskId,{state:'succeeded',stage:'succeeded',workspace:'bundle-workspace',artifact:artifact('old-app','com.example.other',9)});
  assert.equal(store.canImprove(store.get(second.taskId,'owner','device')),true);
  store.close();store=new TaskStore(dir);
  assert.throws(()=>store.assertRunnable(queued),{code:'E_IMPROVE_BASE_STALE'});
  assert.equal(store.canImprove(store.get(second.taskId,'owner','device')),true);store.close();
});
test('older retained delivery checkpoint is superseded before or after resume queues', t => {
  const dir=setup(t);let store=new TaskStore(dir);
  const old=store.create(input).task;
  const artifact={checkpointVersion:1,path:'private-artifact',sha256:'a'.repeat(64),bytes:1,
    appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',
    certSha256:'b'.repeat(64),installationPossible:false};
  store.transition(old.taskId,{state:'failed',stage:'failed',workspace:'private-workspace',artifact});
  assert.equal(store.isResumable(store.get(old.taskId,'owner','device')),true);
  const queued=store.requestResume(old.taskId,'owner','device');
  const newer=store.create({...input,requestId:'newer'}).task;
  store.transition(newer.taskId,{state:'succeeded',stage:'succeeded',workspace:'new-workspace',artifact:{...artifact,appId:'different-id',versionCode:2,installationPossible:true}});
  assert.throws(()=>store.assertRunnable(queued),{code:'E_RESUME_SUPERSEDED'});
  store.transition(old.taskId,{state:'failed',stage:'failed'});
  assert.equal(store.isResumable(store.get(old.taskId,'owner','device')),false);
  assert.throws(()=>store.requestResume(old.taskId,'owner','device'),{code:'E_RESUME_SUPERSEDED'});
  store.close();store=new TaskStore(dir);
  assert.throws(()=>store.requestResume(old.taskId,'owner','device'),{code:'E_RESUME_SUPERSEDED'});
  assert.equal(store.listForSync('owner','device').find(t=>t.taskId===old.taskId).deliveryResumable,false);
  store.close();
});
test('legacy successful result identity supersedes older source and delivery for the same bundle', t => {
  const dir=setup(t),store=new TaskStore(dir);
  const base=store.create(input).task;
  const identity={appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0.1',certSha256:'b'.repeat(64)};
  store.transition(base.taskId,{state:'succeeded',stage:'succeeded',workspace:'base-workspace',artifact:{...identity,
    sourceFiles:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64)}]}});
  const failed=store.create({...input,requestId:'failed'}).task;
  store.transition(failed.taskId,{state:'failed',stage:'failed',workspace:'failed-workspace',artifact:{...identity,
    checkpointVersion:1,path:'private-hap',sha256:'a'.repeat(64),bytes:1,installationPossible:false}});
  const unrelated=store.create({...input,requestId:'unrelated'}).task;
  store.transition(unrelated.taskId,{state:'succeeded',stage:'succeeded',result:{bundleName:'com.example.other',versionCode:9,versionName:'1.0.9'}});
  assert.equal(store.canImprove(store.get(base.taskId,'owner','device')),true);
  assert.equal(store.isResumable(store.get(failed.taskId,'owner','device')),true);
  const legacy=store.create({...input,requestId:'legacy'}).task;
  store.transition(legacy.taskId,{state:'succeeded',stage:'succeeded',result:{bundleName:'com.example.app',versionCode:2,versionName:'1.0.2'}});
  assert.equal(store.canImprove(store.get(legacy.taskId,'owner','device')),false);
  assert.equal(store.canImprove(store.get(base.taskId,'owner','device')),false);
  assert.equal(store.isResumable(store.get(failed.taskId,'owner','device')),false);
  assert.throws(()=>store.create({...input,requestId:'stale-improve',kind:'improve',baseTaskId:base.taskId}),{code:'E_IMPROVE_BASE_STALE'});
  assert.throws(()=>store.requestResume(failed.taskId,'owner','device'),{code:'E_RESUME_SUPERSEDED'});
  const conflict=store.create({...input,requestId:'conflict'}).task;
  store.transition(conflict.taskId,{state:'succeeded',stage:'succeeded',artifact:{bundleName:'com.example.other',versionCode:10},
    result:{bundleName:'com.example.app',versionCode:3,versionName:'1.0.3'}});
  assert.equal(store.latestSucceededVersion(base,'com.example.app'),3);
  assert.equal(store.latestSucceededVersion(base,'com.example.other'),10);
  store.close();
});
test('sync view omits event history and private artifact while preserving eligibility', t=>{
  const dir=setup(t),store=new TaskStore(dir),task=store.create(input).task;
  const artifact={checkpointVersion:1,path:'private-artifact',sha256:'a'.repeat(64),bytes:1,appId:'approved',bundleName:'com.example.app',versionCode:1,versionName:'1.0',certSha256:'b'.repeat(64),installationPossible:false};
  store.transition(task.taskId,{state:'failed',stage:'failed',workspace:'private-workspace',artifact});
  const view=store.listForSync('owner','device');assert.equal(view.length,1);assert.equal(view[0].deliveryResumable,true);assert.equal(view[0].events,undefined);assert.equal(view[0].workspace,undefined);assert.equal(view[0].artifact,undefined);assert(!JSON.stringify(view).includes('private-'));store.close();
});

test('configuration wait survives restart and explicitly continues the same request', t => {
  const dir=setup(t); let store=new TaskStore(dir);
  const original=store.create(input).task;
  store.transition(original.taskId,{state:'waiting_configuration',stage:'waiting_configuration',error:{code:'E_APP_SIGNING_NOT_READY'}});
  store.close();store=new TaskStore(dir);
  const waiting=store.get(original.taskId,'owner','device');
  assert.equal(waiting.state,'waiting_configuration');assert.deepEqual(store.pending(),[]);
  assert.equal(store.create(input).task.taskId,original.taskId);
  const resumed=store.requestResume(original.taskId,'owner','device');
  assert.equal(resumed.state,'queued');assert.equal(resumed.stage,'queued');assert.equal(resumed.requestId,original.requestId);
  assert.equal(store.requestResume(original.taskId,'owner','device').seq,resumed.seq);
  store.transition(original.taskId,{state:'waiting_configuration',stage:'waiting_configuration',artifact:{installationPossible:true}});
  assert.throws(()=>store.requestResume(original.taskId,'owner','device'),{code:'E_TASK_NOT_RESUMABLE'});
  store.close();
});
test('diagnostics are bounded and redacted before task persistence',t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'task-diagnostic-')),store=new TaskStore(dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});const task=store.create({ownerId:'o',deviceId:'d',requestId:'r',kind:'chat',sessionId:'s',text:'build'}).task;store.transition(task.taskId,{state:'running',stage:'building'},{diagnostic:'compiler: token=secret-value\n-----BEGIN PRIVATE KEY-----\nprivate-value'});const event=store.get(task.taskId,'o','d').events.at(-1);assert.match(event.detail.diagnostic,/compiler/);assert.doesNotMatch(event.detail.diagnostic,/secret-value|private-value/);});


test('HTTPS pre-install device hash failure can resume only with a complete safe checkpoint',t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'task-hash-retry-')),store=new TaskStore(dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});const task=store.create({ownerId:'o',deviceId:'d',requestId:'hash-retry',kind:'workspace_install',appId:'app',text:'install'}).task;const artifact={checkpointVersion:1,path:'/signed/output-signed.hap',sha256:'a'.repeat(64),bytes:10,appId:'app',bundleName:'com.example.app',certSha256:'b'.repeat(64),versionCode:1,versionName:'1.0.0',deliveryMode:'https',installationPossible:false};store.transition(task.taskId,{state:'failed',stage:'failed',error:{code:'E_DEVICE_HASH'},artifact});assert.equal(store.isResumable(store.get(task.taskId,'o','d')),true);assert.equal(store.requestResume(task.taskId,'o','d').stage,'resume_queued');for(const patch of [{installationPossible:true},{deliveryMode:'hdc'}]){store.transition(task.taskId,{state:'failed',stage:'failed',artifact:{...artifact,...patch}});assert.equal(store.isResumable(store.get(task.taskId,'o','d')),false);}store.transition(task.taskId,{state:'failed',stage:'failed',artifact,error:{code:'E_SIGNING_VERIFY'}});assert.equal(store.isResumable(store.get(task.taskId,'o','d')),false);});
