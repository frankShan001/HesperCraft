#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../../../..');
const manifestFile = 'src/public/devtools/release/public-files.json';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fail(message) { throw new Error(message); }
function checkPublicationBoundary(name) {
  // Explicit inclusion must not bypass the private-document boundary.
  const internalDoc = /^docs\/(?:[^/]*20\d{6}[^/]*\.md|HANDOFF\.md|courier-(?:mascot|immersive-design|1170-guide)\.md|(?:workspace-overview-internal|project-architecture|application-description|git-registry-workflow|git-registry-sync|public-center-self-host|public-center-acceptance|operations|verification|open-source-readiness|user-guide-evidence|publication-scope|background-debugging)\.md|[^/]*-acceptance\.md|assets\/user-guide\/captures\.json)$/i;
  const retiredMigration = /^src\/public\/delivery\/(?:harmony_delivery\/cloud_(?:migration|identity_rebind|legacy_profile_rebind)|tests\/test_cloud_migration)\.py$/;
  if (internalDoc.test(name) || retiredMigration.test(name)) fail(`内部资料不能加入公开清单：${name}`);
}
function readFiles() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, manifestFile), 'utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || !manifest.files.includes(manifestFile)) fail('公开文件清单无效。');
  const names = [...new Set(manifest.files)].sort();
  if (names.length !== manifest.files.length) fail('公开清单有重复项。');
  const forbidden = /^(?:local\/|promotion\/|planning\/|reports\/|src\/(?!public\/))|(?:^|\/)(?:node_modules|build|\.git|\.hvigor|material)\/|\.(?:hap|p7b|p12|pem|key|cer|log)$/i;
  return names.map(name => {
    if (typeof name !== 'string' || !/^[\x20-\x7e]+$/.test(name) || name.includes('\\') ||
        name.includes(':') || name.split('/').some(part => !part || part === '.' || part === '..') || forbidden.test(name)) fail('公开清单包含不允许的位置。');
    checkPublicationBoundary(name);
    // AGENTS.md at the development root contains private maintainer material.
    const source = name === 'AGENTS.md' ? 'src/public/devtools/release/developer-instructions.md' : name;
    let cursor = root;
    for (const part of source.split('/')) {
      cursor = path.join(cursor, part);
      if (fs.lstatSync(cursor).isSymbolicLink()) fail('公开清单不能经过符号链接。');
    }
    const stat = fs.lstatSync(cursor);
    if (!stat.isFile() || stat.nlink !== 1) fail(`公开文件不是独立普通文件：${name}`);
    let bytes = fs.readFileSync(cursor);
    if (name === '.gitignore') bytes = Buffer.from(bytes.toString('utf8').replace(/^\/AGENTS\.md\r?\n/gm, ''));
    return {path: name, bytes, sha256: digest(bytes)};
  });

}
function checkLinks(files) {
  const names = new Set(files.map(file => file.path));
  for (const file of files.filter(file => file.path.endsWith('.md'))) {
    const content = file.bytes.toString('utf8').replace(/^\s*```[^\n]*\n[\s\S]*?^\s*```\s*$/gm, '');
    for (const match of content.matchAll(/!?\[[^\]\n]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+[^)]*)?\)/g)) {
      const href = match[1].replace(/^<|>$/g, '');
      if (/^[a-z][a-z0-9+.-]*:|^#/i.test(href)) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), decodeURIComponent(href.split('#')[0].split('?')[0])));
      if (!names.has(target)) fail(`公开文档引用未公开文件：${file.path} -> ${href}`);
    }
  }
}
function checkCatalogDependencies(files) {
  const names = new Set(files.map(file => file.path));
  for (const file of files.filter(file => file.path.startsWith('src/public/catalog/src/') && file.path.endsWith('.js'))) {
    for (const match of file.bytes.toString('utf8').matchAll(/require\(['"](\.[^'"]*)['"]\)/g)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), match[1]));
      if (![base, base + '.js', base + '.json', base + '/index.js'].some(name => names.has(name))) {
        fail(`Catalog 依赖未公开文件：${file.path} -> ${match[1]}`);
      }
    }
  }
}
function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node src/public/devtools/scripts/export-public.cjs --check | --output ABS\n仅按明确清单检查或导出；不提交、不推送、不联网。');
    return;
  }
  if (!(args.length === 1 && args[0] === '--check') &&
      !(args.length === 2 && args[0] === '--output' && path.isAbsolute(args[1]))) fail('请指定 --check 或 --output ABS。');
  const files = readFiles();
  checkLinks(files);
  checkCatalogDependencies(files);
  const records = files.map(({path, bytes, sha256}) => ({path, bytes: bytes.length, sha256}));
  const result = {version: 1, files: records.length,
    sourceSHA: digest(Buffer.from(JSON.stringify(records))), bytes: records.reduce((n, file) => n + file.bytes, 0)};
  if (args[0] === '--output') {
    const destination = path.resolve(args[1]);
    if (fs.existsSync(destination)) fail('导出目标已存在，请指定全新目录。');
    // This is a release staging directory, not an in-place workspace mutation.
    const parent = path.dirname(destination);
    if (!fs.statSync(parent).isDirectory() || fs.realpathSync(parent) !== parent) fail('导出父目录必须存在且不经过链接。');
    fs.mkdirSync(destination);
    for (const file of files) {
      const target = path.join(destination, ...file.path.split('/'));
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, file.bytes, {flag: 'wx'});
    }
    fs.writeFileSync(path.join(destination, 'PUBLIC-MANIFEST.json'), JSON.stringify({...result, entries: records}, null, 2) + '\n', {flag: 'wx'});
  }
  console.log(JSON.stringify({ok: true, ...result}));
}
if (require.main === module) {
  try { main(); } catch (error) { console.error('E_PUBLIC_EXPORT: ' + error.message); process.exitCode = 1; }
}
module.exports = {readFiles, checkLinks, checkCatalogDependencies, checkPublicationBoundary, main};
