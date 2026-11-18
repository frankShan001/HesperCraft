'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const test = require('node:test');

const exporter = path.resolve(__dirname, '../scripts/export-public.cjs');
test('explicit manifests cannot publish internal documents or retired node migrations', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-export-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const script = 'src/public/devtools/scripts/export-public.cjs';
  const manifest = 'src/public/devtools/release/public-files.json';
  fs.mkdirSync(path.dirname(path.join(root, script)), {recursive: true});
  fs.mkdirSync(path.dirname(path.join(root, manifest)), {recursive: true});
  fs.copyFileSync(exporter, path.join(root, script));
  const write = name => {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    fs.writeFileSync(path.join(root, name), 'public guide fixture\n');
    fs.writeFileSync(path.join(root, manifest), JSON.stringify({version: 1, files: [manifest, name]}));
  };
  for (const name of ['docs/deployment-20261118.md', 'docs/HANDOFF.md', 'docs/courier-mascot.md',
    'docs/service-acceptance.md', 'src/public/delivery/harmony_delivery/cloud_migration.py']) {
    write(name);
    const output = path.join(root, 'should-not-exist');
    const result = spawnSync(process.execPath, [path.join(root, script), '--output', output], {encoding: 'utf8'});
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, /E_PUBLIC_EXPORT/);
    assert.equal(fs.existsSync(output), false);
  }
  write('AGENTS.md');
  fs.writeFileSync(path.join(root,'AGENTS.md'),'private maintainer content');
  const guide='src/public/devtools/release/developer-instructions.md';
  fs.mkdirSync(path.dirname(path.join(root,guide)),{recursive:true});
  fs.writeFileSync(path.join(root,guide),'Public AI instructions');
  const dest=path.join(root,'public');
  assert.equal(spawnSync(process.execPath,[path.join(root,script),'--output',dest]).status,0);
  assert.equal(fs.readFileSync(path.join(dest,'AGENTS.md'),'utf8'),'Public AI instructions');
  write('docs/user-guide.md');
  const result = spawnSync(process.execPath, [path.join(root, script), '--check'], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).files, 2);
});
