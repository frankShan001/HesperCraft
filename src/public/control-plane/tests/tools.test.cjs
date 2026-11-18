'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {listTools, planInstall, installTool, probeTool} = require('../src/tools/index.cjs');

function mockSpawn(calls, version = '1.2.3') {
  return (command, args, options) => {
    calls.push({command, args, options});
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      const response = command === 'npm' && args[0] === 'view'
        ? JSON.stringify(args.includes('dist.integrity') ? 'sha512-YWJj' : version)
        : version;
      child.stdout.emit('data', response);
      child.emit('close', 0);
    });
    return child;
  };
}

const linux = {platform: 'linux', arch: 'x64', nodeVersion: '24.1.0', installerUid: 65534, installerGid: 65534};
const isolated = {...linux, installerUid: 1001, installerGid: 1001, chown: async () => {}};

test('catalog has verified stable ids, tiers, and official source dates', () => {
  const tools = listTools();
  assert.deepEqual(tools.slice(0, 5).map(item => item.id), ['codex', 'claude', 'gemini', 'opencode', 'qwen']);
  assert.equal(tools.length, 21);
  assert.ok(tools.every(item => item.verifiedAt === (item.id === 'codearts' ? '2026-11-05' : '2026-11-04') && item.sources.every(source => source.startsWith('https://'))));
  assert.equal(tools.find(item => item.id === 'kimi').supportTier, 'manual_guided');
  assert.equal(tools.find(item => item.id === 'openhands').supportTier, 'not_compatible');
  assert.equal(tools.find(item => item.id === 'crush').classification, 'source_available');
  assert.deepEqual(tools.find(item => item.id === 'codebuddy').authMethods,
    ['official_account', 'provider_configuration']);
  assert.deepEqual(tools.find(item => item.id === 'qwen').authMethods,
    ['provider_configuration']);
  const codearts=tools.find(item=>item.id==='codearts');
  assert.equal(codearts.supportTier,'installed_recipe');
  assert.equal(codearts.installMethod,'offline_native');
  assert.deepEqual(codearts.authMethods,['provider_configuration']);
  assert.deepEqual(codearts.authSchema.required.map(field=>field.name),['CODEARTS_CLI_AK','CODEARTS_CLI_SK']);
  assert.ok(tools.every(item => item.mobileSetup === false));
  const harness = tools.find(item => item.id === 'deepseek_harness');
  assert.equal(harness.supportTier, 'installed_recipe');
  assert.deepEqual(harness.authMethods,['provider_configuration']);
  assert.deepEqual(harness.authSchema.required.map(x=>x.name),['model','baseUrl','apiKey']);
  assert.match(harness.auth, /no account login/);
  assert.equal(listTools({memoryBytes: 2 * 1024 ** 3}).find(item => item.id === 'iflow').supportTier, 'not_compatible');
});

test('plan resolves a strict version but performs no installation', async () => {
  const calls = [];
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-plan-'));
  const plan = await planInstall({toolId: 'codex'}, {...linux, installRoot: root, spawn: mockSpawn(calls)});
  assert.equal(plan.version, '1.2.3');
  assert.equal(plan.integrity, 'sha512-YWJj');
  assert.equal(plan.packageName, '@openai/codex');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, 'npm');
  assert.equal(calls[0].args[0], 'view');
  assert.equal(calls[0].options.shell, false);
  assert.ok(calls[0].args.includes('--registry=https://registry.npmjs.org/'));
  await fs.rm(root, {recursive: true, force: true});
});

test('unlisted tools, version ranges, and inadequate Node fail before spawn', async () => {
  const calls = [];
  const spawn = mockSpawn(calls);
  await assert.rejects(planInstall({toolId: 'other'}, {...linux, spawn}), {code: 'UNKNOWN_TOOL'});
  await assert.rejects(planInstall({toolId: 'qwen', version: 'latest'}, {...linux, spawn}), {code: 'INVALID_VERSION'});
  await assert.rejects(planInstall({toolId: 'claude'}, {...linux, nodeVersion: '20.0.0', spawn}), {code: 'NODE_VERSION'});
  await assert.rejects(planInstall({toolId: 'codex'}, {...linux, platform: 'win32', spawn}), {code: 'UNSUPPORTED_PLATFORM'});
  assert.equal(calls.length, 0);
});

test('manual guides and low-memory tools never invoke npm', async () => {
  const calls = [];
  const spawn = mockSpawn(calls);
  await assert.rejects(planInstall({toolId: 'kimi'}, {...linux, spawn}), {code: 'E_MANUAL_INSTALL_REQUIRED'});
  await assert.rejects(planInstall({toolId: 'qoder'}, {...linux, spawn}), {code: 'E_MANUAL_INSTALL_REQUIRED'});
  await assert.rejects(planInstall({toolId: 'codearts'}, {...linux, spawn}), {code: 'E_OFFLINE_UNAVAILABLE'});
  await assert.rejects(planInstall({toolId: 'deepseek_harness'}, {...linux, spawn}), {code: 'NODE_VERSION'});
  await assert.rejects(planInstall({toolId: 'iflow'}, {...linux, memoryBytes: 2 * 1024 ** 3, spawn}), {code: 'E_RESOURCE_INSUFFICIENT'});
  await assert.rejects(planInstall({toolId: 'codebuddy'}, {...linux, nodeVersion: '18.19.9', spawn}), {code: 'NODE_VERSION'});
  assert.equal(calls.length, 0);
});

test('CodeArts probe requires a native sandbox callback and never runs host binary', {skip: process.platform === 'win32' && 'POSIX symlink semantics required'}, async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'codearts-probe-'));
  const target=path.join(root,'codearts','versions','26.10.16');
  await fs.mkdir(path.join(target,'bin'),{recursive:true});
  await fs.writeFile(path.join(target,'bin','codearts'),'not a trusted ELF');
  await fs.symlink('versions/26.10.16',path.join(root,'codearts','current'),'dir');
  try{
    const calls=[];const spawn=mockSpawn(calls);
    const missing=await probeTool({toolId:'codearts',installRoot:root},{...isolated,spawn});
    assert.deepEqual(missing,{toolId:'codearts',status:'check_failed',code:'E_LOCAL_VALIDATION_REQUIRED'});
    const verified=await probeTool({toolId:'codearts',installRoot:root},{...isolated,spawn,
      verifyNativeProbe:async(id,version)=>{assert.equal(id,'codearts');assert.equal(version,'26.10.16');}});
    assert.deepEqual(verified,{toolId:'codearts',status:'installed_not_authorized',version:'26.10.16'});
    assert.equal(calls.length,0);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('Claude npm 12 is rejected before package installation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-tools-'));
  try {
    const calls = [];
    const plan = await planInstall({toolId: 'claude', version: '1.2.3'}, {...linux, installRoot: root, spawn: mockSpawn(calls)});
    await assert.rejects(installTool(plan, {...isolated, installRoot: root, spawn: mockSpawn(calls, '12.0.0')}), {code: 'NPM_VERSION'});
    assert.equal(calls.filter(call => call.command === 'npm' && call.args[0] === 'install').length, 0);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test('only the original opaque plan can activate a staged matching version', {skip: process.platform !== 'linux' && 'Linux symlink activation'}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-tools-'));
  try {
    const calls = [];
    const spawn = mockSpawn(calls);
    const plan = await planInstall({toolId: 'gemini', version: '1.2.3'}, {...linux, installRoot: root, spawn});
    await assert.rejects(installTool({...plan}, {...isolated, installRoot: root, spawn}), {code: 'INVALID_PLAN'});
    const result = await installTool(plan, {...isolated, installRoot: root, spawn});
    assert.deepEqual(result, {toolId: 'gemini', status: 'installed_not_authorized', version: '1.2.3'});
    assert.equal(calls.filter(call => call.command === 'npm' && call.args[0] === 'install').length, 1);
    const install = calls.find(call => call.command === 'npm' && call.args[0] === 'install');
    assert.equal(install.options.shell, false);
    assert.ok(install.args.includes('@google/gemini-cli@1.2.3'));
    assert.ok(install.args.includes('--include=optional'));
    assert.equal((await probeTool({toolId: 'gemini', installRoot: root}, {...isolated, spawn})).status, 'installed_not_authorized');
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test('version mismatch leaves staging unavailable and never activates it', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-tools-'));
  try {
    const calls = [];
    const plan = await planInstall({toolId: 'qwen', version: '1.2.3'}, {...linux, installRoot: root, spawn: mockSpawn(calls)});
    await assert.rejects(installTool(plan, {...isolated, installRoot: root, spawn: mockSpawn(calls, '9.9.9')}), {code: 'VERSION_MISMATCH'});
    const install = calls.find(call => call.command === 'npm' && call.args[0] === 'install');
    assert.equal(install.options.shell, false);
    assert.equal(install.options.uid, 1001);
    assert.equal(install.options.gid, 1001);
    assert.equal(Object.hasOwn(install.options.env, 'OPENAI_API_KEY'), false);
    assert.equal(install.options.env.npm_config_userconfig, '/dev/null');
    assert.notEqual(install.options.env.npm_config_globalconfig, install.options.env.npm_config_userconfig);
    assert.equal((await probeTool({toolId: 'qwen', installRoot: root}, {...linux, spawn: mockSpawn(calls)})).status, 'absent');
    assert.ok((await fs.readdir(path.join(root, 'qwen'))).some(name => name.startsWith('.staging-')));
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test('out-of-tree npm symlink cannot enter an activated version', {skip: process.platform !== 'linux' && 'Linux symlink semantics'}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-tools-'));
  try {
    const calls = [];
    const base = mockSpawn(calls);
    const spawn = (command, args, options) => {
      if (command === 'npm' && args[0] === 'install') {
        const stage = args[args.indexOf('--prefix') + 1];
        fsSync.symlinkSync('/etc/passwd', path.join(stage, 'escape'));
      }
      return base(command, args, options);
    };
    const plan = await planInstall({toolId: 'codex', version: '1.2.3'}, {...linux, installRoot: root, spawn});
    await assert.rejects(installTool(plan, {...isolated, installRoot: root, spawn}), {code: 'UNSAFE_PATH'});
    assert.equal((await probeTool({toolId: 'codex', installRoot: root}, {...isolated, spawn})).status, 'absent');
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});
test('manual tool probes managed directory without executing unverified binaries',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-probe-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 assert.equal((await probeTool({toolId:'kimi',installRoot:root})).status,'absent');
 const dir=path.join(root,'kimi'),bin=path.join(dir,'versions','1.2.3','bin');await fs.mkdir(bin,{recursive:true});await fs.writeFile(path.join(bin,'kimi'),'not executed',{mode:0o755});
 try{await fs.symlink('versions/1.2.3',path.join(dir,'current'),'dir');}catch(e){if(process.platform==='win32'&&['EPERM','EACCES'].includes(e.code))return t.skip('directory symlink unavailable');throw e;}
 let calls=0;const result=await probeTool({toolId:'kimi',installRoot:root},{spawn:()=>{calls++;throw Error();}});assert.equal(result.status,'installed_unverified');assert.equal(result.version,'1.2.3');assert.equal(calls,0);
 await fs.unlink(path.join(bin,'kimi'));const broken=await probeTool({toolId:'kimi',installRoot:root});assert.equal(broken.status,'check_failed');assert.ok(broken.code);
});
