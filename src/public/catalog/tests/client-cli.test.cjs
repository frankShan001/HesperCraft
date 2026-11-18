'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

test('standalone CLI persists personal projects across processes without a center service', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-client-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const config = path.join(root, 'config.json');
  const value = {directory: path.join(root, 'state'), ownerId: 'owner', deviceId: 'device'};
  fs.writeFileSync(config, JSON.stringify(value));
  const cli = path.resolve(__dirname, '../src/client-cli.js');
  function call(op, args) {
    const result = spawnSync(process.execPath, [cli, '--config', config, op,
      ...(args ? ['--args', JSON.stringify(args)] : [])], {encoding: 'utf8', windowsHide: true,
      env: {...process.env, NODE_PATH: ''}});
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).result;
  }
  assert.deepEqual(call('catalog.list').items, []);
  const project = call('projects.add', {name: '个人项目', repository: 'https://gitcode.com/example/app', commit: 'a'.repeat(40)});
  assert.equal(call('projects.list').items[0].id, project.id);
  fs.writeFileSync(config, JSON.stringify({...value, ownerId: 'another-owner'}));
  assert.deepEqual(call('projects.list').items, []);
  const rejected = spawnSync(process.execPath, [cli, '--config', config, 'projects.install'], {encoding: 'utf8', windowsHide: true});
  assert.equal(rejected.status, 1);
  assert.equal(JSON.parse(rejected.stderr).code, 'E_CATALOG_ARGUMENT');
});
