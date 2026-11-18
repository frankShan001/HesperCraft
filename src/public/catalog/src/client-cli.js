#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { CatalogService, SandboxRunner } = require('./index');

const operations = new Set(['catalog.list', 'catalog.get', 'catalog.content', 'catalog.select', 'catalog.recommend',
  'projects.add', 'projects.list', 'projects.get', 'projects.remove', 'projects.status',
  'projects.inspect', 'projects.build']);
const fail = (code, message) => Object.assign(new Error(message), {code});
function absolute(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw fail('E_CATALOG_CONFIG', `${label} 必须是绝对路径。`);
  return value;
}
async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log('Usage: node src/client-cli.js --config ABS OP [--args JSON]\n' +
      'OP: ' + [...operations].join(', ') + '\n' +
      '个人目录 CLI；inspect 需要 Git，build 还需要容器引擎与固定镜像。不提供签名和装机。');
    return;
  }
  if (![3, 5].includes(args.length) || args[0] !== '--config' ||
      !operations.has(args[2]) || (args.length === 5 && args[3] !== '--args')) {
    throw fail('E_CATALOG_ARGUMENT', '请使用 --config ABS OP [--args JSON]；可用 --help 查看操作。');
  }
  const configPath = absolute(args[1], '配置文件');
  const stat = await fs.stat(configPath);
  if (!stat.isFile() || stat.size > 64 * 1024) throw fail('E_CATALOG_CONFIG', '配置文件无效或过大。');
  let config, input;
  try { config = JSON.parse(await fs.readFile(configPath, 'utf8')); input = JSON.parse(args[4] || '{}'); }
  catch { throw fail('E_CATALOG_CONFIG', '配置或参数必须是有效 JSON。'); }
  const keys = ['directory', 'centerFile', 'centerUrl', 'ownerId', 'deviceId', 'sandbox'];
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(key => !keys.includes(key)) ||
      !['ownerId', 'deviceId'].every(key => typeof config[key] === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(config[key]))) {
    throw fail('E_CATALOG_CONFIG', '配置需提供有效的 ownerId、deviceId 和个人存储目录。');
  }
  absolute(config.directory, 'directory');
  if (config.centerFile !== undefined) absolute(config.centerFile, 'centerFile');
  const sandbox = config.sandbox || {};
  if (typeof sandbox !== 'object' || Array.isArray(sandbox) ||
      Object.keys(sandbox).some(key => !['docker', 'git', 'image', 'workspaceRoot'].includes(key))) {
    throw fail('E_CATALOG_CONFIG', 'sandbox 仅接受容器引擎、Git、固定镜像及工作目录。');
  }
  for (const key of ['docker', 'git', 'workspaceRoot']) if (sandbox[key] !== undefined) absolute(sandbox[key], key);
  if (sandbox.image !== undefined && (typeof sandbox.image !== 'string' || sandbox.image.length > 512 ||
      !/^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9./:_-]+@sha256:[a-f0-9]{64})$/.test(sandbox.image))) {
    throw fail('E_CATALOG_CONFIG', 'image 必须使用固定的 sha256 镜像摘要。');
  }
  const service = new CatalogService({directory: config.directory, centerFile: config.centerFile,
    centerUrl: config.centerUrl, sandbox: new SandboxRunner(sandbox)});
  const result = await service.handle({ownerId: config.ownerId, deviceId: config.deviceId,
    requestId: crypto.randomUUID(), op: args[2], args: input});
  console.log(JSON.stringify({ok: true, result}, null, 2));
}
if (require.main === module) main().catch(error => {
  // Do not echo input, private paths, subprocess output or configuration values.
  const known = /^E_[A-Z_]+$/.test(error.code || '');
  console.error(JSON.stringify({ok: false, code: known ? error.code : 'E_CATALOG_IO',
    message: known ? error.message : '无法读取个人目录配置或数据，请检查路径和访问权限。',
    next: '核对配置与所需工具后重试；使用 --help 查看可用操作。'}));
  process.exitCode = 1;
});
module.exports = {main};
