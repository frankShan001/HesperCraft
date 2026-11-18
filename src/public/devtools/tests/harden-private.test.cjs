'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.resolve(__dirname, '../scripts/onboarding/harden-private.ps1');
const powershell = process.platform === 'win32' ? 'pwsh.exe' : null;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-harden-'));
  fs.mkdirSync(path.join(root, 'local', 'config'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(root, extra = [], env = {}) {
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', SCRIPT, '-Root', root, ...extra], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `PowerShell host failed (${result.status}); stderr bytes=${Buffer.byteLength(result.stderr || '')}`);
  const lines = (result.stdout || '').trim().split(/\r?\n/);
  return JSON.parse(lines.at(-1));
}

function enabled(t) {
  if (!powershell) { t.skip('Windows ACL tests run on Windows'); return false; }
  return true;
}

test('preview is JSON-only, stays in the workspace allowlist, and reports protected DACL state', t => {
  if (!enabled(t)) return;
  const root = fixture(t);
  const target = path.join(root, 'local', 'config', 'sample.env');
  fs.writeFileSync(target, 'DO_NOT_READ_OR_EMIT');
  const result = run(root, ['-Paths', 'local/config']);
  assert.equal(result.mode, 'preview');
  assert.equal(result.code, 'I_HARDEN_PREVIEW');
  assert.ok(result.items.some(item => item.path === 'local/config/sample.env'));
  assert.ok(result.items.every(item => typeof item.code === 'string'));
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_READ_OR_EMIT|S-1-|Sddl|username/i);
  const outside = run(root, ['-Paths', 'src/public/courier/.ohos/config.json']);
  assert.equal(outside.code, 'E_HARDEN_SCOPE');
  assert.equal(outside.counts.targets, 0);
  const properties = path.join(root, 'src', 'public', 'courier', 'local.properties');
  fs.mkdirSync(path.dirname(properties), { recursive: true });
  fs.writeFileSync(properties, 'DO_NOT_READ_OR_EMIT');
  assert.equal(run(root, ['-Paths', 'src/public/courier/local.properties']).counts.targets, 1);
  const publicEntry = path.join(root, 'src', 'public', 'courier', 'entry', 'build-profile.json5');
  fs.mkdirSync(path.dirname(publicEntry), { recursive: true });
  fs.writeFileSync(publicEntry, '{}');
  assert.equal(run(root, ['-Paths', 'src/public/courier/entry/build-profile.json5']).code, 'E_HARDEN_SCOPE');
  const privateExample = path.join(root, 'src', 'public', 'examples', 'dice', 'build-profile.json5');
  fs.mkdirSync(path.dirname(privateExample), { recursive: true });
  fs.writeFileSync(privateExample, 'DO_NOT_READ_OR_EMIT');
  assert.equal(run(root, ['-Paths', 'src/public/examples/dice/build-profile.json5']).counts.targets, 1);
  const publicExampleEntry = path.join(root, 'src', 'public', 'examples', 'dice', 'entry', 'build-profile.json5');
  fs.mkdirSync(path.dirname(publicExampleEntry), { recursive: true });
  fs.writeFileSync(publicExampleEntry, '{}');
  assert.equal(run(root, ['-Paths', 'src/public/examples/dice/entry/build-profile.json5']).code, 'E_HARDEN_SCOPE');
});

test('reparse paths and hard-linked files are skipped without touching targets', t => {
  if (!enabled(t)) return;
  const root = fixture(t);
  const target = path.join(root, 'local', 'config', 'shared.bin');
  const alias = path.join(root, 'local', 'config', 'shared-alias.bin');
  fs.writeFileSync(target, 'metadata only');
  fs.linkSync(target, alias);
  const linked = run(root, ['-Paths', 'local/config/shared-alias.bin']);
  assert.equal(linked.items[0].code, 'W_HARDLINK_SKIP');
  assert.equal(linked.items[0].hardlinkCount, 2);

  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  const link = path.join(root, 'local', 'config', 'junction');
  const create = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    'New-Item -ItemType Junction -Path $env:LINK_PATH -Target $env:TARGET_PATH | Out-Null'], {
    encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { ...process.env, LINK_PATH: link, TARGET_PATH: outside },
  });
  if (create.status !== 0) { t.skip('Junction creation is unavailable in this test environment'); return; }
  const reparse = run(root, ['-Paths', 'local/config/junction']);
  assert.equal(reparse.items[0].code, 'W_REPARSE_SKIP');
  const shallowReparse = run(root, ['-NoRecurse', '-Paths', 'local/config/junction']);
  assert.equal(shallowReparse.items[0].code, 'W_REPARSE_SKIP');
});

test('NoRecurse requires an explicit path and reports only the selected directory', t => {
  if (!enabled(t)) return;
  const root = fixture(t);
  const selected = path.join(root, 'local', 'workspaces');
  const nested = path.join(selected, 'app', 'private.env');
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  fs.writeFileSync(nested, 'DO_NOT_READ_OR_EMIT');
  const missingScope = run(root, ['-NoRecurse']);
  assert.equal(missingScope.code, 'E_HARDEN_SCOPE');
  const preview = run(root, ['-NoRecurse', '-Paths', 'local/workspaces']);
  assert.equal(preview.scope, 'target-only');
  assert.deepEqual(preview.items.map(item => item.path), ['local/workspaces']);
  const applied = run(root, ['-Apply', '-NoRecurse', '-Paths', 'local/workspaces']);
  assert.equal(applied.scope, 'target-only');
  assert.equal(applied.counts.targets, 1);
  assert.deepEqual(applied.items.map(item => item.path), ['local/workspaces']);
  assert.doesNotMatch(JSON.stringify(applied), /DO_NOT_READ_OR_EMIT/);
});

test('generic read and execute InheritOnly grant is removed before new children inherit it', t => {
  if (!enabled(t)) return;
  const root = fixture(t);
  const parent = path.join(root, 'local', 'config');
  const setup = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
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
  const preview = run(root, ['-NoRecurse', '-Paths', 'local/config']);
  assert.equal(preview.items[0].broadRead, true);
  const applied = run(root, ['-Apply', '-NoRecurse', '-Paths', 'local/config']);
  assert.equal(applied.code, 'I_HARDEN_APPLIED');
  const child = path.join(parent, 'new-child.env');
  fs.writeFileSync(child, 'DO_NOT_READ_OR_EMIT');
  const inherited = run(root, ['-Paths', 'local/config/new-child.env']);
  assert.equal(inherited.items[0].broadRead, false);
  assert.equal(inherited.items[0].broadWrite, false);
});

test('Apply hardens a temporary fixture once and a second Apply is ACL-idempotent', t => {
  if (!enabled(t)) return;
  const root = fixture(t);
  const target = path.join(root, 'local', 'config', 'private.env');
  fs.writeFileSync(target, 'DO_NOT_READ_OR_EMIT');
  const first = run(root, ['-Apply', '-Paths', 'local/config/private.env']);
  assert.equal(first.code, 'I_HARDEN_APPLIED');
  assert.equal(first.counts.changed, 1);
  assert.equal(first.counts.backupCreated, true);
  assert.doesNotMatch(JSON.stringify(first), /DO_NOT_READ_OR_EMIT|S-1-|Sddl|username/i);
  const backups = fs.readdirSync(path.join(root, 'local', 'state', 'security'));
  assert.equal(backups.length, 1);
  const second = run(root, ['-Apply', '-Paths', 'local/config/private.env']);
  assert.equal(second.code, 'I_HARDEN_ALREADY_PRIVATE');
  assert.equal(second.counts.changed, 0);
  assert.equal(second.counts.backupCreated, false);
  assert.equal(fs.readdirSync(path.join(root, 'local', 'state', 'security')).length, 1);
});

test('failed second ACL write restores the first changed DACL from private backup', t => {
  if (!enabled(t)) return;
  const root = fixture(t);
  const firstPath = path.join(root, 'local', 'config', 'a.env');
  const secondPath = path.join(root, 'local', 'config', 'b.env');
  fs.writeFileSync(firstPath, 'A');
  fs.writeFileSync(secondPath, 'B');
  const harness = path.join(root, 'rollback-harness.ps1');
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(source.includes('WriteDacl $plan.Path $plan.Acl'));
  fs.writeFileSync(harness, source.replace('WriteDacl $plan.Path $plan.Acl',
    "if ([IO.Path]::GetFullPath($plan.Path) -eq [IO.Path]::GetFullPath($env:FAIL_ACL_PATH)) { throw 'simulated_acl_failure' }; WriteDacl $plan.Path $plan.Acl"));
  const before = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '$a=Get-Acl -LiteralPath $env:FIRST_PATH; $a.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)'], {
    encoding: 'utf8', windowsHide: true, timeout: 10000, env: { ...process.env, FIRST_PATH: firstPath },
  });
  assert.equal(before.status, 0);
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "& $env:HARDEN_SCRIPT -Apply -Root $env:HARDEN_ROOT -Paths @('local/config/a.env','local/config/b.env')"], {
    encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...process.env, HARDEN_SCRIPT: harness, HARDEN_ROOT: root, FAIL_ACL_PATH: secondPath },
  });
  assert.equal(result.status, 0);
  const payload = JSON.parse((result.stdout || '').trim().split(/\r?\n/).at(-1));
  assert.equal(payload.code, 'E_HARDEN_APPLY_ROLLED_BACK', `${result.stdout}\n${result.stderr}`);
  assert.equal(payload.counts.rolledBack, true);
  const after = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '$a=Get-Acl -LiteralPath $env:FIRST_PATH; $a.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)'], {
    encoding: 'utf8', windowsHide: true, timeout: 10000, env: { ...process.env, FIRST_PATH: firstPath },
  });
  assert.equal(after.status, 0);
  assert.equal(after.stdout.trim(), before.stdout.trim());
});
