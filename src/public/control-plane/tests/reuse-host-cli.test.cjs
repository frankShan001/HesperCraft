'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {Readable} = require('node:stream');
const {selected,importCli,reuseSystemTool} = require('../scripts/reuse-host-cli.cjs');
const {locked} = require('../scripts/node-helper.cjs');
const {probeTool} = require('../src/tools/index.cjs');

test('local account attachment accepts explicit input, keeps an existing login and isolates tools', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workshop-login-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const c={aiHome:path.join(dir,'ai'),stateDir:path.join(dir,'control'),controlUid:65534,aiUid:65534,aiGid:65534};
  for(const home of [c.aiHome,c.stateDir]){
    fs.mkdirSync(home,{mode:0o700});fs.chownSync(home,c.aiUid,c.aiGid);
  }
  const args=[...(path.basename(process.execPath).includes('ld-linux')?[process.argv0]:[]),'-e',
    "require(process.argv[1]).attachLogin(JSON.parse(process.argv[2]),process.argv[3],process.argv[4]).catch(()=>process.exitCode=1)",
    require.resolve('../scripts/reuse-host-cli.cjs'),JSON.stringify(c)];
  function attach(tool,fmt,input,env={}) {
    return spawnSync(process.execPath,[...args,tool,fmt],{input,encoding:'utf8',env:{...process.env,...env}});
  }
  const first='{"fixture":"first"}';
  assert.equal(attach('gemini','oauth','invalid').status,1);
  assert.equal(attach('gemini','oauth',first).status,0);
  const file=path.join(dir,'ai-tool-homes/gemini/.gemini/oauth_creds.json');
  assert.equal(attach('gemini','oauth','{"fixture":"second"}').status,0);
  assert.equal(fs.readFileSync(file,'utf8'),first);
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.equal(fs.statSync(file).uid,c.aiUid);
  assert.equal(fs.existsSync(path.join(c.aiHome,'.gemini')),false);
  const env={CODEARTS_CLI_AK:'fixture-ak',CODEARTS_CLI_SK:'fixture-sk'};
  const result=attach('codearts','env','',env);
  assert.equal(result.status,0);
  assert.doesNotMatch(result.stdout+result.stderr,/fixture-(ak|sk)/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(c.stateDir,'secrets/provider-codearts'))).sk,env.CODEARTS_CLI_SK);
});

test('imports an existing npm program offline, rolls back failed checks, and preserves the current tool', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'reuse-cli-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const root = path.join(dir,'tools'), pkg = path.join(dir,'codebuddy-code');
  fs.mkdirSync(root); fs.mkdirSync(pkg);
  const tool = selected('codebuddy'), version = '1.2.3';
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:tool.packageName,version,bin:{codebuddy:'cli.js'}}));
  fs.writeFileSync(path.join(pkg,'cli.js'),'console.log("1.2.3")');
  const archive = spawnSync('/usr/bin/tar',['-cf','-','-C',dir,'codebuddy-code']);
  assert.equal(archive.status,0);
  const c = {installRoot:root}, current = path.join(root,tool.id,'current');
  const runtime = {locked,verifyToolSandbox() { throw Error('sandbox failure'); },async enableInstalledTool() {}};
  const submit = () => importCli(c,tool,Readable.from([archive.stdout]),runtime);
  await assert.rejects(submit(),/sandbox failure/);
  assert.deepEqual(fs.readdirSync(path.join(root,tool.id,'versions')),[]);
  assert.equal(fs.existsSync(current),false);
  runtime.verifyToolSandbox = () => {};
  runtime.enableInstalledTool = async () => { throw Error('activation failure'); };
  await assert.rejects(submit(),/activation failure/);
  assert.equal(fs.existsSync(current),false);
  runtime.enableInstalledTool = async () => {};
  assert.equal((await submit()).version,version);
  assert.equal(fs.readFileSync(path.join(current,'bin/codebuddy'),'utf8'),'console.log("1.2.3")');
  const input = {toolId:tool.id,installRoot:root};
  assert.equal((await probeTool(input)).status,'check_failed');
  assert.equal((await probeTool(input,{verifyNativeProbe:async(id,v) => {assert.equal(id,tool.id);assert.equal(v,version);}})).status,'installed_not_authorized');
  await assert.rejects(submit(),/已有工作室安装/);
  assert.equal(fs.readlinkSync(current),'versions/1.2.3');
});


test('wizard finds system commands, verifies imports and preserves an installed version', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, async t => {
  const dir=fs.mkdtempSync('/var/lib/hespercraft-test-');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.chmodSync(dir,0o755);
  const bin=path.join(dir,'bin'),installRoot=path.join(dir,'managed');
  fs.mkdirSync(bin);fs.mkdirSync(installRoot);
  const c={installRoot,aiUid:65534,aiGid:65534};
  const options={dirs:[bin],runtime:{locked,verifyToolSandbox(){},async enableInstalledTool(){}}};
  await assert.rejects(reuseSystemTool(c,'codearts',options),{code:'E_HOST_TOOL_MISSING'});
  fs.writeFileSync(path.join(bin,'codearts'),'invalid executable');
  await assert.rejects(reuseSystemTool(c,'codearts',options),{code:'E_OFFLINE_ARCHIVE'});
  assert(!fs.existsSync(path.join(installRoot,'codearts/current')));
  const tool=selected('qwen'),pkg=path.join(dir,'node_modules',tool.packageName);
  fs.mkdirSync(pkg,{recursive:true});
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:tool.packageName,version:'1.2.3',bin:'cli.js'}));
  fs.writeFileSync(path.join(pkg,'cli.js'),'// fixture');
  fs.symlinkSync(path.join(pkg,'cli.js'),path.join(bin,tool.executable));
  const result=await reuseSystemTool(c,tool.id,options);
  assert.equal(result.version,'1.2.3');
  await assert.rejects(reuseSystemTool(c,tool.id,options));
  assert.equal(fs.readlinkSync(path.join(installRoot,tool.id,'current')),'versions/1.2.3');
});
