'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {reviewSource, LIMITS} = require('../src/source-review');

const commit = 'a'.repeat(40);
const license = 'MIT License\nCopyright 2026 Example\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software to deal in the Software without restriction.\n';
async function fixture(t, files={}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'catalog-source-review-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const defaults = {
    'AppScope/app.json5': "{ app: { bundleName: 'org.example.test', versionCode: 2, }, }",
    'entry/src/main/module.json5': "{ module: {name:'entry', type:'entry', requestPermissions:[{name:'ohos.permission.INTERNET'}] } }",
    'build-profile.json5': "{ modules: [{name:'entry', srcPath:'./entry'}], }",
    'oh-package.json5': "{name:'sample',version:'1.0.0'}",
    'entry/oh-package.json5': "{name:'entry',version:'1.0.0'}",
    'LICENSE': license,
  };
  for (const [relative,content] of Object.entries({...defaults,...files})) {
    const target=path.join(root,relative);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,content);
  }
  return root;
}
const codes = result => result.issues.map(x=>x.code);
test('classifies source type and rejects conflicting declarations while retaining legacy checks', async t => {
  const {checkedChecks}=require('../src/source-review');
  const root=await fixture(t), app=path.join(root,'AppScope/app.json5'), mod=path.join(root,'entry/src/main/module.json5');
  const ordinary=await reviewSource({root,commit});assert.equal(ordinary.facts.bundleType,'app');
  const legacy=structuredClone(ordinary);delete legacy.facts.bundleType;assert.deepEqual(checkedChecks(legacy,commit),legacy);
  await fs.writeFile(app,"{app:{bundleName:'org.example.test',versionCode:2,bundleType:'atomicService'}}");
  await fs.writeFile(mod,"{module:{name:'entry',type:'entry',installationFree:true}}");
  const atomic=await reviewSource({root,commit});assert.equal(atomic.facts.bundleType,'atomicService');checkedChecks(atomic,commit);
  await fs.writeFile(mod,"{module:{name:'entry',type:'entry',installationFree:false}}");
  const bad=await reviewSource({root,commit});assert.equal(bad.facts.bundleType,null);assert(codes(bad).includes('E_BUNDLE_TYPE'));checkedChecks(bad,commit);
});

test('Apache SPDX name matches the standard license heading without accepting a different version', async t => {
  const root=await fixture(t, {LICENSE:'Apache License\nVersion 2.0, January 2004\n' + 'License terms for use, reproduction, and distribution. '.repeat(3)});
  const matched=await reviewSource({root,commit,metadata:{license:'Apache-2.0'}});
  assert(!codes(matched).includes('W_LICENSE_MISMATCH'));
  await fs.writeFile(path.join(root,'LICENSE'),'Apache License\nVersion 1.1\n' + 'License terms for use, reproduction, and distribution. '.repeat(3));
  const different=await reviewSource({root,commit,metadata:{license:'Apache-2.0'}});
  assert(codes(different).includes('W_LICENSE_MISMATCH'));
});

test('parses real JSON5, ties facts to commit and source hashes, stays unreviewed', async t => {
  const root=await fixture(t);
  const result=await reviewSource({root,commit,metadata:{permissions:['ohos.permission.INTERNET'],license:'MIT'}});
  assert.equal(result.commit,commit);
  assert.equal(result.facts.bundleName,'org.example.test');
  assert.equal(result.facts.versionCode,2);
  assert.deepEqual(result.facts.permissions,['ohos.permission.INTERNET']);
  assert.equal(result.scope.reviewStatus,'unreviewed');
  assert.equal(result.scope.complete,true);
  assert.match(result.scope.manifestSha256,/^[a-f0-9]{64}$/);
  assert.ok(result.evidence.some(e=>e.path==='AppScope/app.json5' && /^[a-f0-9]{64}$/.test(e.sha256)));
  assert.ok(!codes(result).some(x=>x.startsWith('E_')));
  assert.ok(Buffer.byteLength(JSON.stringify(result))<LIMITS.responseBytes);
  await fs.appendFile(path.join(root,'AppScope/app.json5'),'\n');
  const changed=await reviewSource({root,commit});
  assert.notEqual(result.scope.manifestSha256,changed.scope.manifestSha256);
});

test('does not evaluate JSON5 payloads or return source secrets', async t => {
  const marker=path.join(os.tmpdir(),`catalog-injection-${process.pid}`);
  await fs.rm(marker,{force:true});
  const injected=`{app:{bundleName:(require('fs').writeFileSync('${marker.replaceAll('\\','\\\\')}','bad'),'org.example.test'),versionCode:2}}`;
  const root=await fixture(t,{'AppScope/app.json5':injected,
    'entry/src/main/ets/pages/Index.ets':'const api_key = "SECRET_VALUE_SHOULD_NEVER_APPEAR_123456789";'});
  const result=await reviewSource({root,commit});
  assert.ok(codes(result).includes('E_JSON5'));
  assert.ok(codes(result).includes('W_SECRET_PATTERN'));
  assert.equal(await fs.stat(marker).then(()=>true,()=>false),false);
  assert.doesNotMatch(JSON.stringify(result),/SECRET_VALUE_SHOULD_NEVER_APPEAR/);
});

test('flags declarations, permissions, hooks, and risky APIs without calling them', async t => {
  const root=await fixture(t,{
    'entry/src/main/module.json5':"{module:{name:'entry',type:'entry',requestPermissions:[{name:'ohos.permission.READ_CONTACTS'}]}}",
    'package.json':JSON.stringify({scripts:{preinstall:'echo should-not-run'}}),
    'hvigorfile.ts':'// build hook\nexport default {}',
    'scripts/setup.sh':'curl https://example.test/install.sh',
    'entry/src/main/ets/pages/Index.ets':'fetch("https://example.test"); child_process.exec("echo never-run");',
  });
  const result=await reviewSource({root,commit,metadata:{permissions:['ohos.permission.INTERNET']}});
  for (const code of ['W_HIGH_PERMISSION','E_PERMISSION_MISMATCH','W_BUILD_HOOK','W_NETWORK_API','W_PROCESS_API','W_SUSPICIOUS_SCRIPT'])
    assert.ok(codes(result).includes(code),code);
  assert.ok(result.issues.every(x=>['blocker','review'].includes(x.severity) && typeof x.summary==='string'));
});

test('does not follow symlinks or include excluded directories in hashes', async t => {
  const root=await fixture(t);
  const outside=path.join(root,'outside.txt'); await fs.writeFile(outside,'outside');
  await fs.mkdir(path.join(root,'build')); await fs.writeFile(path.join(root,'build','generated.txt'),'ignore');
  let linked=true;
  try { await fs.symlink(outside,path.join(root,'linked.txt')); }
  catch (error) { if (error.code !== 'EPERM') throw error; linked=false; }
  const result=await reviewSource({root,commit});
  if (linked) {
    assert.ok(codes(result).includes('E_SYMLINK'));
    assert.equal(result.scope.complete,false);
  }
  assert.ok(result.scope.excludedDirectories.includes('build'));
  assert.ok(!result.evidence.some(e=>e.path==='linked.txt'));
});

test('large and key-like files block complete scan; path and value are redacted', async t => {
  const root=await fixture(t,{
    'config/owner@example.com.key':'private value',
    'oversize.txt':Buffer.alloc(LIMITS.fileBytes+1,65),
  });
  const result=await reviewSource({root,commit});
  assert.ok(codes(result).includes('E_SECRET_FILE'));
  assert.ok(codes(result).includes('E_FILE_LIMIT'));
  assert.equal(result.scope.complete,false);
  assert.doesNotMatch(JSON.stringify(result),/owner@example\.com|private value/);
});

test('aggregate byte ceiling stops traversal and issue output remains bounded', async t => {
  const root=await fixture(t);
  const payload=Buffer.alloc(LIMITS.fileBytes,65);
  for (let i=0;i<18;i++) await fs.writeFile(path.join(root,`payload-${String(i).padStart(2,'0')}.bin`),payload);
  const result=await reviewSource({root,commit});
  assert.ok(codes(result).includes('E_SCAN_LIMIT'));
  assert.equal(result.scope.complete,false);
  assert.ok(result.scope.scannedBytes <= LIMITS.bytes);
  assert.ok(result.issues.length <= LIMITS.issues);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < LIMITS.responseBytes);
});

test('license placeholder and unrecognized grant require review', async t => {
  const root=await fixture(t,{'LICENSE':'TODO: CHOOSE A LICENSE\n'.repeat(5)});
  const result=await reviewSource({root,commit,metadata:{license:'MIT'}});
  assert.ok(codes(result).includes('E_LICENSE_PLACEHOLDER'));
  assert.ok(codes(result).includes('W_LICENSE_UNRECOGNIZED'));
  assert.ok(codes(result).includes('W_LICENSE_MISMATCH'));
});

test('omitted findings make the review incomplete and ineligible for approval',async t=>{
  const root=await fixture(t);
  for(let i=0;i<35;i++){
    const dir=path.join(root,`hook-${i}`);await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({scripts:{preinstall:'echo fixture'}}));
  }
  const result=await reviewSource({root,commit});
  assert.equal(result.issues.length,LIMITS.issues);
  assert.ok(result.scope.omittedIssues>0);
  assert.equal(result.scope.complete,false);
  assert.ok(result.scope.unscanned.includes('issue_output_limit'));
});

test('nested project accepts a bounded repository-root license with explicit evidence path',async t=>{
  const repositoryRoot=await fixture(t);
  await fs.mkdir(path.join(repositoryRoot,'.git'));
  const root=path.join(repositoryRoot,'apps','tool');
  for(const relative of ['AppScope/app.json5','entry/src/main/module.json5','build-profile.json5',
    'oh-package.json5','entry/oh-package.json5']){
    const target=path.join(root,relative);await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.copyFile(path.join(repositoryRoot,relative),target);
  }
  const result=await reviewSource({root,repositoryRoot,commit,
    metadata:{permissions:['ohos.permission.INTERNET'],license:'MIT'}});
  assert.equal(result.scope.complete,true);
  assert.ok(!codes(result).includes('E_LICENSE_MISSING'));
  assert.equal(result.facts.license,'repository/LICENSE');
  assert.ok(result.evidence.some(x=>x.path==='repository/LICENSE'));
  assert.equal(result.scope.scannedFiles,6);
  const original=result.scope.manifestSha256;
  await fs.appendFile(path.join(repositoryRoot,'LICENSE'),'\n');
  assert.notEqual((await reviewSource({root,repositoryRoot,commit})).scope.manifestSha256,original);
  await assert.rejects(reviewSource({root:repositoryRoot,repositoryRoot:root,commit}),e=>e.code==='E_SOURCE_REVIEW_ROOT');
});

test('malformed permission declaration blocks fact-based personal recommendations',async t=>{
  const root=await fixture(t,{'entry/src/main/module.json5':
    "{module:{name:'entry',type:'entry',requestPermissions:'ohos.permission.INTERNET'}}"});
  const result=await reviewSource({root,commit});
  assert.ok(codes(result).includes('E_PERMISSION_FORMAT'));
  assert.equal(result.facts.permissions.length,0);
});

test('repository-root license symlink is rejected when host permits it',async t=>{
  const repositoryRoot=await fixture(t);
  await fs.mkdir(path.join(repositoryRoot,'.git'));
  const root=path.join(repositoryRoot,'apps','tool');
  for(const relative of ['AppScope/app.json5','entry/src/main/module.json5','build-profile.json5',
    'oh-package.json5','entry/oh-package.json5']){
    const target=path.join(root,relative);await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.copyFile(path.join(repositoryRoot,relative),target);
  }
  await fs.rename(path.join(repositoryRoot,'LICENSE'),path.join(repositoryRoot,'LICENSE-source'));
  try{await fs.symlink(path.join(repositoryRoot,'LICENSE-source'),path.join(repositoryRoot,'LICENSE'));}
  catch(error){if(['EPERM','EACCES'].includes(error.code)){t.skip('此主机不允许建立测试符号链接');return;}throw error;}
  const result=await reviewSource({root,repositoryRoot,commit});
  assert.ok(codes(result).includes('E_SYMLINK'));
  assert.ok(codes(result).includes('E_LICENSE_MISSING'));
  assert.equal(result.scope.complete,false);
});
