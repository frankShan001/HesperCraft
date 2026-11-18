'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { LocalBuildRunner, PythonHdcDevice, VersionAllocator, execute,
  loadPipelineConfig, createPipeline } = require('../src/pipeline-adapters');

const IDENTITY = { bundleName: 'com.example.approved', versionCode: 2, versionName: '2.0.0' };

async function scratch(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'harmony-adapters-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test('version allocation persists, increments, and reuses one task allocation', async t => {
  const directory = await scratch(t);
  const file = path.join(directory, 'versions.json');
  const definition = { versionCode: 1000001, versionName: '1.0.1' };
  const first = await new VersionAllocator(file).allocate('tool', 'task-a', definition);
  assert.equal(first.versionCode, 1000001);
  const next = new VersionAllocator(file);
  assert.deepEqual(await next.allocate('tool', 'task-a', definition), first);
  const second = await next.allocate('tool', 'task-b', definition);
  assert.equal(second.versionCode, 1000002);
  assert.equal(second.versionName, '1.0.2');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).tasks['task-b'].versionCode, 1000002);
});

test('local build and verification use fixed argv and inspect actual packaged metadata', async t => {
  const directory = await scratch(t);
  const workspace = path.join(directory, 'task');
  await fs.mkdir(workspace);
  const commands = [];
  const command = async (executable, args, options) => {
    commands.push({ executable, args, options });
    if (args.includes('verify-app')) {
      await fs.writeFile(args[args.indexOf('-outCertChain') + 1], 'certificate fixture');
      await fs.writeFile(args[args.indexOf('-outProfile') + 1], 'profile fixture');
    }
    if (args.includes('verify-profile')) {
      await fs.writeFile(args[args.indexOf('-outFile') + 1], JSON.stringify({
        profile: { 'bundle-info': { 'bundle-name': IDENTITY.bundleName } },
      }));
    }
    if (args.includes('--mode') && args.includes('hap')) {
      const unpacked = args[args.indexOf('--out-path') + 1];
      await fs.mkdir(unpacked);
      await fs.writeFile(path.join(unpacked, 'pack.info'), JSON.stringify({
        summary: { app: { bundleName: IDENTITY.bundleName,
          version: { code: IDENTITY.versionCode, name: IDENTITY.versionName } } },
      }));
    }
    return { stdout: 'success' };
  };
  const runner = new LocalBuildRunner({ devEcoHome: path.join(directory,'DevEco'), nodeExecutable: path.join(directory,'node'),
    javaExecutable: path.join(directory,'java') }, command);
  const built = await runner.build({ workspace });
  assert(built.hapPath.endsWith('entry-default-signed.hap'));
  assert.deepEqual(commands[0].args.slice(1), [
    'assembleHap', '--mode', 'module', '-p', 'product=default', '--no-daemon',
  ]);
  assert.equal(commands[0].options.cwd, workspace);
  assert.equal(commands[0].options.env.PATH.split(path.delimiter)[0], path.dirname(runner.java));
  assert.equal(commands[0].options.logPath, path.join(workspace, '.tool-logs/build.log'));
  assert(commands[0].args.every(value => !value.includes('cmd.exe') && !value.endsWith('.bat')));
  const signed = await runner.verifySignedHap({ hapPath: built.hapPath, workspace, identity: IDENTITY });
  assert.equal(signed.verified, true);
  assert.equal(signed.certSha256,require('node:crypto').createHash('sha256').update('certificate fixture').digest('hex'));
  assert(commands[1].args.includes('verify-app'));
  assert(commands[2].args.includes('verify-profile'));
  assert(commands[3].args.some(value => value.endsWith('app_unpacking_tool.jar')));
});

test('tool failure retains private stderr in workspace without exposing it in the error', async t => {
  const workspace = await scratch(t);
  const logPath = path.join(workspace, '.tool-logs/build.log');
  await assert.rejects(execute(process.execPath,
    ['-e', 'process.stderr.write("PRIVATE_FIXTURE_MARKER"); process.exit(7)'],
    { cwd: workspace, logPath }), error => {
    assert.equal(error.code, 'E_COMMAND_FAILED');
    assert(!error.message.includes('PRIVATE_FIXTURE_MARKER'));
    return true;
  });
  assert.match(await fs.readFile(logPath, 'utf8'), /PRIVATE_FIXTURE_MARKER/);
  await assert.rejects(execute(process.execPath, ['-e', ''],
    { cwd: workspace, logPath: path.join(workspace, '..', 'outside.log') }),
  error => error.code === 'E_COMMAND_CONFIG');
});
test('local build command cancellation kills only its child and returns after exit',async t=>{
  const workspace=await scratch(t),controller=new AbortController();
  const pending=execute(process.execPath,['-e','setInterval(()=>{},1000)'],{cwd:workspace,signal:controller.signal,timeout:3000});
  setTimeout(()=>controller.abort(),30);
  await assert.rejects(pending,{code:'E_TASK_CANCELLED'});
});

test('verification rejects missing sign tool outputs and wrong package identity', async t => {
  const directory = await scratch(t);
  const workspace = path.join(directory, 'task'); await fs.mkdir(workspace);
  const empty = new LocalBuildRunner({ devEcoHome: 'C:/DevEco' }, async () => ({ stdout: '' }));
  await assert.rejects(empty.verifySignedHap({ hapPath: 'fake.hap', workspace, identity: IDENTITY }));
  const other = path.join(directory, 'other'); await fs.mkdir(other);
  const bad = new LocalBuildRunner({ devEcoHome: 'C:/DevEco' }, async (_exe, args) => {
    if (args.includes('verify-app')) {
      await fs.writeFile(args[args.indexOf('-outCertChain') + 1], 'cert');
      await fs.writeFile(args[args.indexOf('-outProfile') + 1], 'profile');
    } else if (args.includes('verify-profile')) {
      await fs.writeFile(args[args.indexOf('-outFile') + 1], JSON.stringify({
        'bundle-info': { 'bundle-name': IDENTITY.bundleName },
      }));
    } else {
      const unpacked = args[args.indexOf('--out-path') + 1]; await fs.mkdir(unpacked);
      await fs.writeFile(path.join(unpacked, 'pack.info'), JSON.stringify({ summary: { app: {
        bundleName: 'com.example.other', version: { code: 2, name: '2.0.0' },
      } } }));
    }
    return { stdout: '' };
  });
  assert.equal((await bad.verifySignedHap({ hapPath: 'fake.hap', workspace: other,
    identity: IDENTITY })).verified, false);
  const wrongProfileWorkspace = path.join(directory, 'wrong-profile');
  await fs.mkdir(wrongProfileWorkspace);
  const wrongProfile = new LocalBuildRunner({ devEcoHome: 'C:/DevEco' }, async (_exe, args) => {
    if (args.includes('verify-app')) {
      await fs.writeFile(args[args.indexOf('-outCertChain') + 1], 'cert');
      await fs.writeFile(args[args.indexOf('-outProfile') + 1], 'profile');
    } else if (args.includes('verify-profile')) {
      await fs.writeFile(args[args.indexOf('-outFile') + 1], JSON.stringify({
        'bundle-info': { 'bundle-name': 'com.example.other' },
      }));
    }
    return { stdout: '' };
  });
  await assert.rejects(wrongProfile.verifySignedHap({ hapPath: 'fake.hap',
    workspace: wrongProfileWorkspace, identity: IDENTITY }),
  error => error.code === 'E_SIGNING_VERIFY');
  const wrongCertWorkspace = path.join(directory, 'wrong-cert');
  await fs.mkdir(wrongCertWorkspace);
  const wrongCert = new LocalBuildRunner({ devEcoHome: 'C:/DevEco' }, async (_exe, args) => {
    if (args.includes('verify-app')) {
      await fs.writeFile(args[args.indexOf('-outCertChain') + 1], 'unexpected certificate');
      await fs.writeFile(args[args.indexOf('-outProfile') + 1], 'profile');
    }
    return { stdout: '' };
  });
  await assert.rejects(wrongCert.verifySignedHap({ hapPath: 'fake.hap',
    workspace: wrongCertWorkspace, identity: { ...IDENTITY, certSha256: '0'.repeat(64) } }),
  error => error.code === 'E_SIGNING_VERIFY');
});

test('Python device bridge passes explicit HDC target and awaits progress', async () => {
  const calls = [];
  const spawnProcess = (exe, args, options) => {
    calls.push({ exe, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.write(JSON.stringify({ stage: 'installing' }) + '\n');
      child.stdout.write(JSON.stringify({ stage: 'verifying' }) + '\n');
      child.stdout.end(JSON.stringify({ result: { receivedSha256: 'a'.repeat(64),
        installedBundleName: IDENTITY.bundleName, installedVersionCode: 2,
        installedVersionName: '2.0.0' } }) + '\n');
      child.emit('close', 0);
    });
    return child;
  };
  const device = new PythonHdcDevice({ devEcoHome: 'C:/DevEco', pythonExecutable: 'py',
    hdcExecutable: 'C:/hdc.exe', hdcTarget: '127.0.0.1:7101' }, spawnProcess);
  const stages = [];
  const result = await device.install({ hapPath: 'signed.hap', sha256: 'a'.repeat(64),
    bundleName: IDENTITY.bundleName, versionCode: 2, versionName: '2.0.0',
    emit: async event => { stages.push(event.stage); } });
  assert.deepEqual(stages, ['installing', 'verifying']);
  assert.equal(result.installedVersionCode, 2);
  assert.deepEqual(calls[0].args.slice(calls[0].args.indexOf('--target'),
    calls[0].args.indexOf('--bundle')), ['--target', '127.0.0.1:7101']);
  assert.equal(calls[0].options.shell, false);
  assert(calls[0].args.includes('--require-ack'));
  assert.deepEqual(calls[0].args.slice(-2), ['--connect-target', '127.0.0.1:7101']);
});

test('Linux command line layout uses its own Hvigor and explicit Java home', async t => {
  const directory = await scratch(t);
  const cli = path.join(directory, 'command-line-tools');
  const hvigor = path.join(cli, 'hvigor/bin/hvigorw.js');
  await fs.mkdir(path.dirname(hvigor), {recursive:true});
  await fs.writeFile(hvigor, 'fixture');
  const previous = process.env.JAVA_HOME;
  const jdk = path.join(directory, 'jdk');
  process.env.JAVA_HOME = jdk;
  try {
    const runner = new LocalBuildRunner({devEcoHome:cli});
    assert.equal(runner.hvigor, hvigor);
    assert.equal(runner.java, path.join(jdk, 'bin/java'));
    delete process.env.JAVA_HOME;
    assert.throws(() => new LocalBuildRunner({devEcoHome:cli}), error => error.code === 'E_CONFIG_PIPELINE');
  } finally {
    if (previous === undefined) delete process.env.JAVA_HOME;
    else process.env.JAVA_HOME = previous;
  }
});

test('configuration defaults fail closed and factory keeps injectable adapters', async t => {
  const directory = await scratch(t);
  assert.throws(() => loadPipelineConfig(path.join(directory, 'missing.json')),
    error => error.code === 'E_CONFIG_PIPELINE');
  const config = { version: 1, workspaceRoot: directory, defaultAppId: 'tool',
    identities: { tool: { templateDir: directory, buildProfilePath: path.join(directory, 'profile'),
      bundleName: IDENTITY.bundleName, versionCode: 2, versionName: '2.0.0' } },
    devEcoHome: 'C:/DevEco', hdcTarget: '127.0.0.1:7101' };
  const pipeline = createPipeline(config, { runner: {}, device: {},
    allocator: { allocate: async () => ({ versionCode: 2, versionName: '2.0.0' }) } });
  assert.equal(pipeline.defaultAppId, 'tool');
  assert.equal((await pipeline.identityResolver('tool', { taskId: 'task' })).bundleName,
    IDENTITY.bundleName);
  await assert.rejects(pipeline.identityResolver('unknown', { taskId: 'task' }),
    error => error.code === 'E_IDENTITY_UNAVAILABLE');
});
test('one bundle accepts only one app identity mapping before allocation or pipeline setup', async t => {
  const directory=await scratch(t);
  const definition={templateDir:directory,buildProfilePath:path.join(directory,'profile'),
    bundleName:'com.example.shared',versionCode:1,versionName:'1.0.0'};
  const config={version:1,workspaceRoot:path.join(directory,'workspaces'),defaultAppId:'first',
    identities:{first:definition,second:{...definition}},devEcoHome:'C:/DevEco',hdcTarget:'127.0.0.1:7101'};
  const configPath=path.join(directory,'pipeline.json');await fs.writeFile(configPath,JSON.stringify(config));
  assert.throws(()=>loadPipelineConfig(configPath),error=>error.code==='E_CONFIG_PIPELINE' && /同一包名/.test(error.message));
  let allocations=0;
  assert.throws(()=>createPipeline(config,{runner:{},device:{},allocator:{allocate:async()=>{allocations++;}}}),
    error=>error.code==='E_CONFIG_PIPELINE' && /同一包名/.test(error.message));
  assert.equal(allocations,0);
  await assert.rejects(fs.stat(config.workspaceRoot),{code:'ENOENT'});
  config.identities.second.bundleName='com.example.second';
  await fs.writeFile(configPath,JSON.stringify(config));
  assert.equal(loadPipelineConfig(configPath).identities.second.bundleName,'com.example.second');
  const pipeline=createPipeline(config,{runner:{},device:{},allocator:{allocate:async(_appId,_taskId,identity)=>{
    allocations++;return {versionCode:identity.versionCode,versionName:identity.versionName};}}});
  assert.equal((await pipeline.identityResolver('first',{taskId:'first-task'})).bundleName,'com.example.shared');
  assert.equal((await pipeline.identityResolver('second',{taskId:'second-task'})).bundleName,'com.example.second');
  assert.equal(allocations,2);
});
test('SSH device transport uses fixed remote bridge and stage ACKs', async () => {
  const calls=[]; const writes=[];
  const spawnProcess=(exe,args,options)=>{
    calls.push({exe,args,options});const child=new EventEmitter();
    child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};
    child.stdin.on('data',value=>writes.push(value.toString()));
    setImmediate(()=>{child.stdout.write(JSON.stringify({stage:'installing'})+'\n'); child.stdout.write(JSON.stringify({stage:'verifying'})+'\n'); child.stdout.end(JSON.stringify({result:{receivedSha256:'a'.repeat(64), installedBundleName:IDENTITY.bundleName,installedVersionCode:2,installedVersionName:'2.0.0'}})+'\n'); child.emit('close',0);});return child;
  };
  const device=new PythonHdcDevice({devEcoHome:'C:/DevEco',pythonExecutable:'py',hdcTarget:'127.0.0.1:27101',deviceTransport:'ssh'},spawnProcess);
  const stages=[];await device.install({hapPath:'signed.hap',sha256:'a'.repeat(64),bundleName:IDENTITY.bundleName,versionCode:2,versionName:'2.0.0',emit:async event=>{stages.push(event.stage)}});
  assert.deepEqual(stages,['installing','verifying']);assert.deepEqual(writes,['OK\n','OK\n']);
  assert(calls[0].args.includes('harmony_delivery.ssh_install'));assert(!calls[0].args.includes('--hdc'));assert(!calls[0].args.includes('--target'));
  assert.throws(()=>new PythonHdcDevice({devEcoHome:'C:/DevEco',hdcTarget:'127.0.0.1:27101',deviceTransport:'invalid'}),error=>error.code==='E_CONFIG_PIPELINE');
});
test('version lookup never allocates missing entries during resume', async t => {
  const directory=await scratch(t);const ledger=path.join(directory,'versions.json');
  const allocator=new VersionAllocator(ledger);
  await assert.rejects(allocator.lookup('tool','missing'), error=>error.code==='E_VERSION_LEDGER');
  await assert.rejects(fs.stat(ledger), error=>error.code==='ENOENT');
  const definition={versionCode:1,versionName:'1.0.1'};
  const first=await allocator.allocate('tool','task-1',definition);
  assert.deepEqual(await allocator.lookup('tool','task-1'),first);
  await assert.rejects(allocator.lookup('other','task-1'),error=>error.code==='E_VERSION_LEDGER');
  assert.deepEqual(await allocator.lookup('tool','task-1'),first);
});
test('version ledger lock prevents concurrent process allocation without removing another lock', async t => {
  const directory=await scratch(t);const file=path.join(directory,'versions.json');const def={versionCode:1,versionName:'1.0.1'};
  await fs.writeFile(file+'.lock','owned');const allocator=new VersionAllocator(file);
  await assert.rejects(allocator.allocate('tool','a',def),error=>error.code==='E_VERSION_LOCKED');
  assert.equal(await fs.readFile(file+'.lock','utf8'),'owned');await fs.unlink(file+'.lock');
  const [first,second]=await Promise.allSettled([new VersionAllocator(file).allocate('tool','a',def),new VersionAllocator(file).allocate('tool','b',def)]);
  assert([first,second].some(item=>item.status==='fulfilled'));assert([first,second].every(item=>item.status==='fulfilled'||item.reason.code==='E_VERSION_LOCKED'));
  const doc=JSON.parse(await fs.readFile(file,'utf8'));const values=Object.values(doc.tasks);assert.equal(new Set(values.map(x=>x.versionCode)).size,values.length);
});
test('a live version lock is rejected without opening a recovery gate',async t=>{
  const fsSync=require('node:fs');const directory=await scratch(t),file=path.join(directory,'versions.json');
  const lock=file+'.lock',gate=lock+'.recovery';
  await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:'a'.repeat(48)}));
  const original=fsSync.openSync;let recoveryOpens=0;
  try {
    fsSync.openSync=function(target,...args){if(target===gate)recoveryOpens++;return original.call(this,target,...args);};
    await assert.rejects(new VersionAllocator(file).allocate('tool','task',{versionCode:1,versionName:'1.0.1'}),
      {code:'E_VERSION_LOCKED'});
  } finally {fsSync.openSync=original;}
  assert.equal(recoveryOpens,0);assert.equal(fsSync.existsSync(gate),false);
  assert.equal(JSON.parse(await fs.readFile(lock,'utf8')).pid,process.pid);
});
test('version lock recovers only a confirmed dead process and preserves allocated versions', async t => {
  const {spawnSync}=require('node:child_process');const directory=await scratch(t);const file=path.join(directory,'versions.json');
  const allocator=new VersionAllocator(file),def={versionCode:1,versionName:'1.0.1'};
  const first=await allocator.allocate('tool','first',def);
  const child=spawnSync(process.execPath,['-e',"require('fs').writeFileSync(process.argv[1],JSON.stringify({pid:process.pid,token:'a'.repeat(48)}));",file+'.lock'],{stdio:'ignore'});
  assert.equal(child.status,0);
  const second=await allocator.allocate('tool','second',def);assert.equal(second.versionCode,first.versionCode+1);
  assert.deepEqual(await allocator.lookup('tool','first'),first);
});
test('unknown, corrupt and inaccessible lock owners are never reclaimed', async t => {
  const directory=await scratch(t);const file=path.join(directory,'versions.json');const allocator=new VersionAllocator(file),def={versionCode:1,versionName:'1.0.1'};
  await fs.writeFile(file+'.lock','broken');await assert.rejects(allocator.allocate('tool','one',def),{code:'E_VERSION_LOCKED'});assert.equal(await fs.readFile(file+'.lock','utf8'),'broken');
  await fs.writeFile(file+'.lock',JSON.stringify({pid:123,token:'a'.repeat(48)}));const kill=process.kill;
  try { process.kill=()=>{const e=new Error('denied');e.code='EPERM';throw e;};await assert.rejects(allocator.allocate('tool','two',def),{code:'E_VERSION_LOCKED'}); }
  finally {process.kill=kill;}
  assert.equal(JSON.parse(await fs.readFile(file+'.lock','utf8')).pid,123);
  await fs.unlink(file+'.lock');await fs.writeFile(file+'.lock.recovery','occupied');
  await assert.rejects(allocator.allocate('tool','three',def),{code:'E_VERSION_LOCKED'});assert.equal(await fs.readFile(file+'.lock.recovery','utf8'),'occupied');
});
test('separate allocating processes cannot issue duplicate versions', async t => {
  const {spawn}=require('node:child_process');const directory=await scratch(t);const file=path.join(directory,'versions.json');const entry=path.resolve(__dirname,'../src/pipeline-adapters.js');
  const code="const {VersionAllocator}=require(process.argv[1]);new VersionAllocator(process.argv[2]).allocate('tool',process.argv[3],{versionCode:1,versionName:'1.0.1'}).then(()=>process.exit(0),e=>process.exit(e.code==='E_VERSION_LOCKED'?2:3));";
  const run=id=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,['-e',code,entry,file,id],{stdio:'ignore'});p.on('error',reject);p.on('exit',resolve);});
  const status=await Promise.all([run('one'),run('two')]);assert(status.every(x=>x===0||x===2));assert(status.includes(0));
  const allocator=new VersionAllocator(file);for(const id of ['one','two'])await allocator.allocate('tool',id,{versionCode:1,versionName:'1.0.1'});
  const a=await allocator.lookup('tool','one'),b=await allocator.lookup('tool','two');assert.notEqual(a.versionCode,b.versionCode);
});
test('a process killed while holding a version lock can be recovered safely', async t => {
  const {spawn}=require('node:child_process');const directory=await scratch(t);const file=path.join(directory,'versions.json');
  const code="require('fs').writeFileSync(process.argv[1],JSON.stringify({pid:process.pid,token:'c'.repeat(48)}));process.stdout.write('ready\\n');setInterval(()=>{},1000);";
  const child=spawn(process.execPath,['-e',code,file+'.lock'],{stdio:['ignore','pipe','ignore']});
  await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('error',reject);child.once('exit',code=>reject(new Error('child exited early '+code)));});
  const exit=new Promise(resolve=>child.once('exit',resolve));child.kill();await exit;
  const allocation=await new VersionAllocator(file).allocate('tool','after-crash',{versionCode:3,versionName:'1.0.3'});
  assert.equal(allocation.versionCode,3);await assert.rejects(fs.stat(file+'.lock'),e=>e.code==='ENOENT');
});
test('phone-local delivery passes mutually exclusive source for local transport and preserves cloud baseline for ssh',async()=>{for(const transport of ['local','ssh']){let captured;const spawnProcess=(_exe,args)=>{captured=args;const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};setImmediate(()=>{child.stdout.end(JSON.stringify({result:{receivedSha256:'a'.repeat(64),installedBundleName:IDENTITY.bundleName,installedVersionCode:2,installedVersionName:'2.0.0'}})+'\n');child.emit('close',0);});return child;};const d=new PythonHdcDevice({devEcoHome:'C:/DevEco',hdcTarget:'127.0.0.1:7101',deviceTransport:transport},spawnProcess);await d.install({hapPath:'signed.hap',sha256:'a'.repeat(64),bundleName:IDENTITY.bundleName,versionCode:2,versionName:'2.0.0',phoneHapPath:'./data/storage/el2/base/haps/entry/files/install-packages/'+'b'.repeat(64)+'.hap',phoneSizeBytes:123,emit:async()=>{}});assert.equal(captured.includes('--hap'),transport==='ssh');assert(captured.includes('--phone-hap'));assert.equal(captured[captured.indexOf('--phone-bytes')+1],'123');}});
