'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {EventEmitter} = require('node:events');
const {planInstall, installTool, probeTool} = require('../src/tools/index.cjs');

test('Linux root helper installs and probes through a real non-root UID', {
  skip: process.platform !== 'linux' || process.getuid?.() !== 0 ? 'Requires Linux root fixture' : undefined,
}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-fixture-'));
  try {
    await fs.chmod(root, 0o755);
    const trustedNodeBin = path.join(root, 'trusted-bin');
    await fs.mkdir(trustedNodeBin, {mode: 0o755});
    const uidLog = path.join(root, 'npm-uids.log');
    await fs.writeFile(uidLog, '');
    await fs.chmod(uidLog, 0o666);
    const npm = path.join(trustedNodeBin, 'npm');
    await fs.writeFile(npm, `#!/bin/sh
set -eu
id -u >> "${uidLog}"
if [ "$1" = view ]; then
  if [ "$3" = dist.integrity ]; then printf '"sha512-YWJj"\\n'; else printf '"1.2.3"\\n'; fi
  exit 0
fi
if [ "$1" = install ]; then
  shift
  prefix=
  while [ "$#" -gt 0 ]; do
    if [ "$1" = --prefix ]; then shift; prefix=$1; fi
    shift
  done
  mkdir -p "$prefix/bin" "$prefix/lib"
  printf '#!/bin/sh\\nprintf "1.2.3\\\\n"\\n' > "$prefix/lib/codex"
  chmod 755 "$prefix/lib/codex"
  ln -s ../lib/codex "$prefix/bin/codex"
  exit 0
fi
exit 2
`);
    await fs.chmod(npm, 0o755);
    const installRoot = path.join(root, 'tools');
    await fs.mkdir(installRoot, {mode: 0o755});
    const context = {platform: 'linux', arch: process.arch, nodeVersion: '24.0.0', trustedNodeBin,
      installerUid: 65534, installerGid: 65534, installRoot};
    const plan = await planInstall({toolId: 'codex', version: '1.2.3'}, context);
    assert.deepEqual((await fs.readFile(uidLog, 'utf8')).trim().split('\n'), ['65534', '65534']);
    const result = await installTool(plan, {...context, installRoot});
    assert.deepEqual(result, {toolId: 'codex', status: 'installed_not_authorized', version: '1.2.3'});
    assert.deepEqual(await probeTool({toolId: 'codex', installRoot}, context), result);
    const active = path.join(installRoot, 'codex', 'versions', '1.2.3');
    const directory = await fs.stat(active), binary = await fs.stat(path.join(active, 'bin/codex'));
    assert.equal(directory.uid, 0);
    assert.equal(directory.mode & 0o777, 0o755);
    assert.equal(binary.uid, 0);
    assert.equal(binary.mode & 0o222, 0);
    assert.equal(binary.mode & 0o111, 0o111);
    assert.equal(await fs.readlink(path.join(active, 'bin/codex')), '../lib/codex');
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test('a lingering installer-UID process blocks activation', {
  skip: process.platform !== 'linux' || process.getuid?.() !== 0 ? 'Requires Linux root fixture' : undefined,
}, async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cli-lingering-'));
  const linger=spawn('/bin/sleep',['30'],{uid:65534,gid:65534,stdio:'ignore'});
  try {
    const fake=(command,args)=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>{};
      process.nextTick(()=>{
        const output=command==='npm' && args[0]==='view'
          ? JSON.stringify(args.includes('dist.integrity')?'sha512-YWJj':'1.2.3'):'1.2.3';
        child.stdout.emit('data',output);child.emit('close',0);
      });
      return child;
    };
    const context={platform:'linux',arch:process.arch,nodeVersion:'24.0.0',trustedNodeBin:'/usr/bin',
      installerUid:65534,installerGid:65534,installRoot:root,spawn:fake};
    const plan=await planInstall({toolId:'codex',version:'1.2.3'},context);
    await assert.rejects(installTool(plan,context),{code:'INSTALLER_BUSY'});
    await assert.rejects(fs.lstat(path.join(root,'codex','current')),{code:'ENOENT'});
  } finally {
    linger.kill('SIGTERM');
    await new Promise(resolve=>linger.once('close',resolve));
    await fs.rm(root,{recursive:true,force:true});
  }
});
