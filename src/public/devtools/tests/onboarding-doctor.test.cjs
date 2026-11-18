'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inspectPosix, parseWindowsAcl } = require('../scripts/onboarding/security.cjs');
const { auditPrivatePath, collectSigningMetadataPaths, createExample, doctor, main, ownNodePathCheck, profileFiles, windowsAclMany } = require('../scripts/onboarding/doctor.cjs');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-onboarding-'));
  fs.mkdirSync(path.join(root, 'local', 'config'), { recursive: true, mode: 0o700 });
  return root;
}

test('POSIX metadata check reports owner, broad access and hard links without file content', () => {
  const stat = { mode: 0o100600, uid: 77, nlink: 1 };
  assert.deepEqual(inspectPosix(stat, 77, 'file'), {
    status: 'checked', owned: true, broadRead: false, broadWrite: false, hardLinked: false,
  });
  assert.equal(inspectPosix({ ...stat, mode: 0o100644 }, 77, 'file').broadRead, true);
  assert.equal(inspectPosix({ ...stat, mode: 0o100660 }, 77, 'file').broadWrite, true);
  assert.equal(inspectPosix({ ...stat, nlink: 2 }, 77, 'file').hardLinked, true);
  assert.equal(inspectPosix(stat, 12, 'file').owned, false);
});

test('Windows ACL parser accepts only aggregate booleans and emits no principals', () => {
  const result = parseWindowsAcl('{"available":true,"broadRead":true,"broadWrite":false,"reparse":false}');
  assert.deepEqual(result, { status: 'checked', broadRead: true, broadWrite: false, reparse: false });
  assert.deepEqual(parseWindowsAcl('{"available":false,"broadRead":false,"broadWrite":false,"reparse":false}'), { status: 'unknown', reason: 'unavailable' });
  assert.deepEqual(parseWindowsAcl('{"available":true,"broadRead":false,"broadWrite":false,"reparse":false,"user":"private-name"}'), {
    status: 'checked', broadRead: false, broadWrite: false, reparse: false,
  });
  assert.deepEqual(parseWindowsAcl('not-json'), { status: 'unknown' });
});

test('private-path audit catches POSIX permissions, hard links and reparse ancestors using metadata only', t => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'local', 'config', 'secret.env');
  fs.writeFileSync(file, 'CANARY_NEVER_READ_BY_TEST');
  fs.chmodSync(path.dirname(file), 0o700);
  fs.chmodSync(file, 0o600);
  const fakeAcl = () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false });
  const statFn = target => {
    const actual = fs.lstatSync(target);
    if (!target.startsWith(path.join(root, 'local'))) return actual;
    const mode = actual.isFile() ? (target === file ? 0o100600 : 0o100600) : actual.isDirectory() ? 0o40700 : actual.mode;
    return Object.assign(Object.create(Object.getPrototypeOf(actual)), actual, { mode });
  };
  assert.equal(auditPrivatePath(file, { root, platform: 'linux', uid: fs.statSync(file).uid, lstat: statFn }), 'private');
  const broadStat = target => {
    const actual = statFn(target);
    return target === file ? Object.assign(Object.create(Object.getPrototypeOf(actual)), actual, { mode: 0o100644 }) : actual;
  };
  assert.equal(auditPrivatePath(file, { root, platform: 'linux', uid: fs.statSync(file).uid, lstat: broadStat }), 'broad');
  const hard = path.join(root, 'local', 'config', 'linked.env');
  fs.linkSync(file, hard);
  assert.equal(auditPrivatePath(hard, { root, platform: 'linux', uid: fs.statSync(hard).uid }), 'hardlink');
  const linked = path.join(root, 'local', 'redirect');
  try { fs.symlinkSync(path.join(root, 'local', 'config'), linked, 'junction'); }
  catch { t.skip('symlink creation is not permitted on this host'); return; }
  assert.equal(auditPrivatePath(path.join(linked, 'secret.env'), { root, platform: 'linux', uid: fs.statSync(file).uid }), 'reparse');
});

test('Windows ACL audit uses aggregate results and treats unavailable API as unknown', t => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'local', 'config', 'private.env');
  fs.writeFileSync(file, 'CANARY_NEVER_READ_BY_TEST');
  const safe = () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false });
  const broad = () => ({ status: 'checked', broadRead: true, broadWrite: false, reparse: false });
  const unavailable = () => ({ status: 'unknown' });
  assert.equal(auditPrivatePath(file, { root, platform: 'win32', windowsAclCheck: safe }), 'private');
  assert.equal(auditPrivatePath(file, { root, platform: 'win32', windowsAclCheck: broad }), 'broad');
  assert.equal(auditPrivatePath(file, { root, platform: 'win32', windowsAclCheck: unavailable }), 'unknown');
});

test('Windows PowerShell ACL batch returns only aggregate booleans', t => {
  if (process.platform !== 'win32') { t.skip('Windows ACL API test runs on Windows'); return; }
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'local', 'config', 'private.env');
  fs.writeFileSync(file, 'CANARY_NEVER_READ_BY_TEST');
  const rows = windowsAclMany([file]);
  assert.equal(rows.length, 1);
  assert.ok(['checked', 'unknown'].includes(rows[0].status));
  assert.deepEqual(Object.keys(rows[0]).sort(), rows[0].status === 'checked' ? ['broadRead', 'broadWrite', 'reparse', 'status'] : ['reason', 'status']);
});

test('Windows ACL batch detects a generic InheritOnly broad grant on a directory', t => {
  if (process.platform !== 'win32') { t.skip('Windows ACL API test runs on Windows'); return; }
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parent = path.join(root, 'local', 'config');
  const setup = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference='Stop'",
    '$acl=Get-Acl -LiteralPath $env:GENERIC_PARENT',
    "$sid=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')",
    '$raw=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access))',
    '$flags=[Security.AccessControl.AceFlags]::ContainerInherit -bor [Security.AccessControl.AceFlags]::ObjectInherit -bor [Security.AccessControl.AceFlags]::InheritOnly',
    '$rule=[Security.AccessControl.CommonAce]::new($flags,[Security.AccessControl.AceQualifier]::AccessAllowed,[int]0xA0000000,$sid,$false,$null)',
    '$raw.DiscretionaryAcl.InsertAce($raw.DiscretionaryAcl.Count,$rule)',
    '$acl.SetSecurityDescriptorSddlForm($raw.GetSddlForm([Security.AccessControl.AccessControlSections]::Access),[Security.AccessControl.AccessControlSections]::Access)',
    'Set-Acl -LiteralPath $env:GENERIC_PARENT -AclObject $acl',
  ].join(';')], { encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { ...process.env, GENERIC_PARENT: parent } });
  assert.equal(setup.status, 0, `generic ACE fixture setup failed; stderr bytes=${Buffer.byteLength(setup.stderr || '')}`);
  const result = windowsAclMany([parent])[0];
  assert.equal(result.status, 'checked');
  assert.equal(result.broadRead, true);
});

test('Windows ACL batch distinguishes broad read and execute from full control', t => {
  if (process.platform !== 'win32') { t.skip('Windows ACL API test runs on Windows'); return; }
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const readOnly = path.join(root, 'local', 'config', 'read-only');
  const full = path.join(root, 'local', 'config', 'full');
  fs.mkdirSync(readOnly); fs.mkdirSync(full);
  const setup = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference='Stop'",
    "$sid=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')",
    'foreach($entry in @(@($env:READ_ONLY_PATH,[Security.AccessControl.FileSystemRights]::ReadAndExecute),@($env:FULL_PATH,[Security.AccessControl.FileSystemRights]::FullControl))){',
    ' $acl=Get-Acl -LiteralPath $entry[0]',
    ' $acl.SetAccessRuleProtection($true,$false)',
    ' $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,$entry[1],[Security.AccessControl.AccessControlType]::Allow)',
    ' $acl.AddAccessRule($rule)',
    ' Set-Acl -LiteralPath $entry[0] -AclObject $acl',
    '}',
  ].join(';')], { encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { ...process.env, READ_ONLY_PATH: readOnly, FULL_PATH: full } });
  assert.equal(setup.status, 0, `ACL fixture setup failed; stderr bytes=${Buffer.byteLength(setup.stderr || '')}`);
  const [readStatus, fullStatus] = windowsAclMany([readOnly, full]);
  assert.equal(readStatus.status, 'checked');
  assert.equal(readStatus.broadRead, true);
  assert.equal(readStatus.broadWrite, false);
  assert.equal(fullStatus.status, 'checked');
  assert.equal(fullStatus.broadRead, true);
  assert.equal(fullStatus.broadWrite, true);
});

test('local and own-node bundles create complete no-credential files and refuse overwrite', t => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const local = createExample('local', 'local/onboarding/local', root);
  assert.equal(local.files.length, Object.keys(profileFiles('local').files).length);
  const localRuntime = fs.readFileSync(path.join(root, 'local/onboarding/local/foreman-runtime.env'), 'utf8');
  assert.match(localRuntime, /HARMONY_SANDBOX_TRANSPORT=local/);
  assert.match(localRuntime, /HARMONY_EXTERNAL_INSTALL_ENABLED=0/);
  assert.doesNotMatch(localRuntime, /FACTORY_CATALOG_URL=/);
  assert.match(fs.readFileSync(path.join(root, 'local/onboarding/local/foreman-ai.env'), 'utf8'), /AI_PROVIDER=echo/);
  assert.throws(() => createExample('local', 'local/onboarding/local', root), error => error.message === 'E_ONBOARDING_EXISTS');

  const own = createExample('own-node', 'local/onboarding/own-node', root);
  assert.equal(own.files.length, Object.keys(profileFiles('own-node').files).length);
  assert.ok(own.files.includes('relay.env.example'));
  assert.match(fs.readFileSync(path.join(root, 'local/onboarding/own-node/foreman-runtime.env'), 'utf8'), /HARMONY_SANDBOX_TRANSPORT=ssh/);
  assert.match(fs.readFileSync(path.join(root, 'local/onboarding/own-node/foreman-runtime.env'), 'utf8'), /FACTORY_CATALOG_URL=https:\/\/api\.gitcode\.com\/api\/v5\/repos\/shansjl\/HesperCraft\/raw\/apps\/catalog\.json/);
  assert.match(fs.readFileSync(path.join(root, 'local/onboarding/own-node/foreman-runtime.env'), 'utf8'), /HARMONY_EXTERNAL_INSTALL_ENABLED=0/);
  for (const profile of ['local', 'own-node']) {
    for (const name of Object.keys(profileFiles(profile).files)) {
      const content = fs.readFileSync(path.join(root, 'local/onboarding', profile, name), 'utf8');
      assert.doesNotMatch(content, /(?:CLIENT_SECRET|SERVER_PW|AI_API_KEY|FOREMAN_TOKEN)=\S+/);
    }
  }
});

test('CLI profile writer accepts the documented argument order and withholds the target path', t => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let output = '';
  const originalWrite = process.stdout.write;
  process.stdout.write = chunk => { output += String(chunk); return true; };
  try { main(['--profile', 'own-node', '--write-example', 'local/onboarding/own-node'], root); }
  finally { process.stdout.write = originalWrite; }
  const result = JSON.parse(output);
  assert.equal(result.status, 'created');
  assert.equal(result.profile, 'own-node');
  assert.equal(result.credentialsIncluded, false);
  assert.ok(result.files.includes('relay.env.example'));
  assert.equal(Object.hasOwn(result, 'path'), false);
});

test('CLI help exits cleanly and private-config guidance stays scoped', () => {
  let output = '';
  const originalWrite = process.stdout.write;
  process.stdout.write = chunk => { output += String(chunk); return true; };
  try { main(['--help']); }
  finally { process.stdout.write = originalWrite; }
  assert.match(output, /Usage: node .*doctor\.cjs/);
  assert.match(output, /Read-only/);
  const item = doctor('local').checks.find(check => check.code === 'E_ONBOARDING_PRIVATE_CONFIG');
  assert.ok(item);
  assert.doesNotMatch(item.next, /icacls\s+"local"|chmod\s+-R/);
  if (/\d+ local\)/.test(item.message) && !/0 local\)/.test(item.message)) assert.match(item.next, /harden-private\.ps1 -Paths <exact-local-path>/);
  if (item.message.includes('Reparse ancestors')) assert.match(item.next, /Inspect reparse/);
});

test('profile generator rejects invalid profile and paths outside local', t => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(() => createExample('production', 'local/onboarding/x', root), error => error.message === 'E_ONBOARDING_PROFILE');
  assert.throws(() => createExample('local', 'planning/outside', root), error => error.message === 'E_ONBOARDING_TARGET');
});

test('own-node profile checks only required private paths and reports missing or unsafe metadata', t => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = ['pairing/foreman.json', 'pipeline.json', 'foreman-ai.env', 'factory.env'];
  for (const relative of files) {
    const target = path.join(root, 'local', 'config', relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'NO_CONTENT_READ');
  }
  for (const relative of ['jobs', 'runtime/foreman']) fs.mkdirSync(path.join(root, 'local', relative), { recursive: true });
  const values = new Map([
    ['FACTORY_PAIRING_FILE', 'local/config/pairing/foreman.json'], ['FACTORY_TASK_DIR', 'local/jobs'],
    ['PIPELINE_CONFIG_FILE', 'local/config/pipeline.json'], ['FACTORY_RUNTIME_DIR', 'local/runtime/foreman'],
    ['FACTORY_ENV_FILE', 'local/config/foreman-ai.env'], ['FACTORY_DELIVERY_ENV_FILE', 'local/config/factory.env'],
    ['HARMONY_SANDBOX_TRANSPORT', 'ssh'],
  ]);
  assert.deepEqual(ownNodePathCheck(values, { root, audit: () => 'private' }), { status: 'ready', missing: 0, unsafe: 0, invalid: 0 });
  assert.equal(ownNodePathCheck(new Map(), { root, audit: () => 'private' }).status, 'missing');
  assert.equal(ownNodePathCheck(values, { root, audit: () => 'broad' }).status, 'review');
  values.set('HARMONY_EXTERNAL_INSTALL_ENABLED', '1');
  assert.equal(ownNodePathCheck(values, { root, audit: () => 'private' }).status, 'ready');
  values.set('HARMONY_EXTERNAL_INSTALL_ENABLED', 'true');
  assert.equal(ownNodePathCheck(values, { root, audit: () => 'private' }).status, 'invalid');
  values.delete('HARMONY_EXTERNAL_INSTALL_ENABLED');
  values.set('HARMONY_SANDBOX_TRANSPORT', 'local');
  assert.equal(ownNodePathCheck(values, { root, audit: () => 'private' }).status, 'invalid');
});

test('signing-material scan uses names and stat metadata only', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-signing-metadata-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'src', 'courier');
  fs.mkdirSync(path.join(source, 'material'), { recursive: true });
  fs.writeFileSync(path.join(source, 'build-profile.json5'), 'SIGNING_CONTENT_CANARY');
  fs.writeFileSync(path.join(source, 'material', 'upload.p12'), 'PRIVATE_KEY_CANARY');
  fs.mkdirSync(path.join(source, 'node_modules', 'fake'), { recursive: true });
  fs.writeFileSync(path.join(source, 'node_modules', 'fake', 'test.p12'), 'IGNORED_GENERATED_TREE');
  const result = collectSigningMetadataPaths(path.join(root, 'src'));
  assert.equal(result.truncated, false);
  assert.equal(result.paths.length, 3);
  assert.ok(result.paths.some(item => item.endsWith('build-profile.json5')));
  assert.ok(result.paths.some(item => item.endsWith('upload.p12')));
  assert.ok(!result.paths.some(item => item.includes('node_modules')));
});

test('source scan excludes signing implementation and known public profiles but keeps real material', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-source-signing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'src');
  const write = (relative, content = 'DO_NOT_READ_OR_EMIT') => {
    const target = path.join(source, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  };
  write('delivery/harmony_delivery/signing/adapter.py');
  write('delivery/signing/cli.cjs');
  write('foreman/templates/personal-tool/build-profile.json5');
  write('foreman/templates/personal-tool/entry/build-profile.json5');
  write('courier/tests/fixtures/background_lab/entry/build-profile.json5');
  write('courier/entry/build-profile.json5');
  write('examples/dice/entry/build-profile.json5');
  write('examples/signing-demo/entry/build-profile.json5');
  const privateProfile = write('courier/build-profile.json5');
  const privateExampleProfile = write('examples/signing-demo/build-profile.json5');
  const realKey = write('examples/signing-demo/certs/upload.p12');
  const materialFile = write('examples/signing-demo/certs/material/secret.bin');
  const found = collectSigningMetadataPaths(source);
  assert.equal(found.truncated, false);
  assert.deepEqual(found.paths.filter(file => file.endsWith('adapter.py') || file.endsWith('cli.cjs')), []);
  assert.equal(found.paths.some(file => file.includes('templates/personal-tool')), false);
  assert.equal(found.paths.some(file => file.includes('background_lab')), false);
  assert.equal(found.paths.some(file => file.replaceAll('\\', '/').endsWith('courier/entry/build-profile.json5')), false);
  assert.equal(found.paths.some(file => file.replaceAll('\\', '/').endsWith('examples/dice/entry/build-profile.json5')), false);
  assert.equal(found.paths.some(file => file.replaceAll('\\', '/').endsWith('examples/signing-demo/entry/build-profile.json5')), false);
  assert.ok(found.paths.includes(privateProfile));
  assert.ok(found.paths.includes(privateExampleProfile));
  assert.ok(found.paths.includes(realKey));
  assert.ok(found.paths.includes(materialFile));
  assert.equal(auditPrivatePath(privateProfile, { root, platform: 'win32', sourceMetadata: true,
    windowsAclCheck: () => ({ status: 'checked', broadRead: true, broadWrite: false, reparse: false }) }), 'broad');
  const fakeUid = fs.lstatSync(privateProfile).uid;
  const broadMode = target => {
    const stat = fs.lstatSync(target);
    if (target !== privateProfile) return stat;
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { mode: 0o100644 });
  };
  assert.equal(auditPrivatePath(privateProfile, { root, platform: 'linux', sourceMetadata: true,
    uid: fakeUid, lstat: broadMode }), 'broad');
  assert.equal(auditPrivatePath(realKey, { root, platform: 'win32', sourceMetadata: true,
    windowsAclCheck: () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false }) }), 'private');
  assert.equal(auditPrivatePath(privateProfile, { root, platform: 'win32',
    windowsAclCheck: () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false }) }), 'unknown');
  assert.equal(auditPrivatePath(path.join(source, 'delivery/signing/cli.cjs'), { root, platform: 'win32', sourceMetadata: true,
    windowsAclCheck: () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false }) }), 'unknown');
  const linkedKey = path.join(source, 'examples/signing-demo/certs/upload-alias.p12');
  fs.linkSync(realKey, linkedKey);
  assert.equal(auditPrivatePath(linkedKey, { root, platform: 'win32', sourceMetadata: true,
    windowsAclCheck: () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false }) }), 'hardlink');
  const link = path.join(source, 'examples/signing-demo/material');
  try {
    fs.symlinkSync(path.join(source, 'examples/signing-demo/certs/material'), link, 'junction');
    assert.equal(auditPrivatePath(path.join(link, 'secret.bin'), { root, platform: 'win32', sourceMetadata: true,
      windowsAclCheck: () => ({ status: 'checked', broadRead: false, broadWrite: false, reparse: false }) }), 'reparse');
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
  }
});
