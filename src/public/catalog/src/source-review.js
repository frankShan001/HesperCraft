'use strict';

// Read-only, bounded triage of a checkout already pinned by the caller to commit.
// This module never runs project code or treats a pattern match as a security verdict.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const JSON5 = require('json5');

const LIMITS = Object.freeze({files:2000, bytes:16 * 1024 * 1024, fileBytes:1024 * 1024,
  issues:30, evidence:10, responseBytes:14 * 1024});
const EXCLUDED = new Set(['.git', 'build', 'oh_modules', 'node_modules', '.hvigor', '.idea', '.gradle', 'dist', 'coverage']);
const DECLARATIONS = ['AppScope/app.json5', 'entry/src/main/module.json5', 'build-profile.json5',
  'oh-package.json5', 'entry/oh-package.json5'];
const LICENSES = ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'COPYING', 'COPYING.txt'];
const HOOK_FILES = new Set(['hvigorfile.ts', 'hvigorfile.js', 'hvigorfile.mjs', 'package.json',
  '.npmrc', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']);
const SOURCE_EXT = /\.(?:ets|ts|js|mjs|cjs|json|json5|yaml|yml|sh|bat|cmd|ps1|py|gradle|xml|md|txt|properties|cfg|ini|toml|conf)$/i;
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\..*)?|id_(?:rsa|ed25519)|[^/]+\.(?:pem|key|p12|pfx|jks|keystore|hks))$/i;
const SECRET_TEXT = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[:=]\s*['"]?[^\s'"$]{8,}/i;
const NETWORK = /\b(?:fetch\s*\(|axios\.|http(?:s)?\.request\s*\(|WebSocket\s*\(|@kit\.NetworkKit|http\.createHttp\s*\()/;
const PROCESS = /\b(?:child_process|spawn\s*\(|exec(?:File)?\s*\(|Process\.runCmd|Runtime\.getRuntime|os\.system\s*\()/;
const SUSPICIOUS_SCRIPT = /\b(?:curl|wget|Invoke-WebRequest)\b|\b(?:bash|sh|powershell|pwsh)\s+(?:-c|-enc(?:odedCommand)?)\b/i;
const HIGH_PERMISSION = /(?:SYSTEM|MANAGE|READ_CONTACTS|WRITE_CONTACTS|LOCATION|CAMERA|MICROPHONE|RECORD_AUDIO|READ_MEDIA|WRITE_MEDIA|READ_SMS|SEND_SMS|DISTRIBUTED|BIOMETRIC|BACKGROUND|KEEP_BACKGROUND_RUNNING)/i;
const APP = 'AppScope/app.json5', MODULE = 'entry/src/main/module.json5';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;

function safePath(relative) {
  const normal = relative.replaceAll('\\', '/');
  if (normal.length > 160 || normal.split('/').some(part => !/^[A-Za-z0-9_.-]{1,60}$/.test(part) ||
      /(?:\d{9,}|[a-f0-9]{8}-[a-f0-9-]{20,}|@|token|secret|password|key=)/i.test(part))) return '[redacted]';
  return normal;
}
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function names(value) { return Array.isArray(value) ? value.filter(x => typeof x === 'string') : []; }
function validCommit(value) { return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value); }
function cleanIdentity(value) { return typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_.]{2,127}$/.test(value) ? value : undefined; }
function lineOf(text, match) { const i = text.search(match); return i < 0 ? undefined : text.slice(0, i).split('\n').length; }

async function reviewSource({root, repositoryRoot, commit, metadata={}}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !validCommit(commit))
    throw Object.assign(new Error('Invalid review input'), {code:'E_SOURCE_REVIEW_INPUT'});
  const report = {version:1, commit, issues:[], facts:{bundleName:null, versionCode:null, bundleType:null, permissions:[], license:null},
    evidence:[], scope:{complete:true, scannedFiles:0, scannedBytes:0, manifestSha256:null,
      excludedDirectories:[], unscanned:[], reviewStatus:'unreviewed'}};
  const records = new Map();
  let overflow = 0;
  let visited = 0, stopped = false;
  function issue(code, severity, ruleId, relative, summary, line) {
    if (report.issues.length >= LIMITS.files + 100) { overflow++; return; }
    report.issues.push({code, severity, ruleId, path:safePath(relative), ...(line ? {line} : {}), summary});
  }
  function unscanned(reason) {
    report.scope.complete = false;
    if (!report.scope.unscanned.includes(reason)) report.scope.unscanned.push(reason);
  }
  const rootStat = await fsp.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw Object.assign(new Error('Invalid review root'), {code:'E_SOURCE_REVIEW_ROOT'});
  let verifiedRepositoryRoot=null;
  if (repositoryRoot !== undefined) {
    if (typeof repositoryRoot !== 'string' || !path.isAbsolute(repositoryRoot))
      throw Object.assign(new Error('Invalid repository root'), {code:'E_SOURCE_REVIEW_ROOT'});
    const sourceRoot=path.resolve(root), repoRoot=path.resolve(repositoryRoot), relative=path.relative(repoRoot,sourceRoot);
    if (relative.startsWith('..'+path.sep) || relative === '..' || path.isAbsolute(relative))
      throw Object.assign(new Error('Project escapes repository root'), {code:'E_SOURCE_REVIEW_ROOT'});
    let cursor=repoRoot;
    try {
      const base=await fsp.lstat(repoRoot), git=await fsp.lstat(path.join(repoRoot,'.git'));
      if (!base.isDirectory() || base.isSymbolicLink() || !git.isDirectory() || git.isSymbolicLink()) throw Error();
      for (const segment of relative.split(path.sep).filter(Boolean)) {
        cursor=path.join(cursor,segment);const stat=await fsp.lstat(cursor);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error();
      }
    } catch { throw Object.assign(new Error('Unverified repository root'), {code:'E_SOURCE_REVIEW_ROOT'}); }
    verifiedRepositoryRoot=repoRoot;
  }

  async function walk(dir, prefix='') {
    if (stopped) return;
    let entries;
    try { entries = await fsp.readdir(dir, {withFileTypes:true}); }
    catch { issue('E_READ_DIR','blocker','filesystem.read',prefix || '.', '目录无法读取。'); unscanned('unreadable_directory'); return; }
    if (entries.length > LIMITS.files) {
      issue('E_SCAN_LIMIT','blocker','scope.limit',prefix || '.', '单个目录条目数量超过初检上限。');
      unscanned('scan_limit'); stopped=true; return;
    }
    entries.sort((a,b) => compare(a.name,b.name));
    for (const entry of entries) {
      if (stopped) return;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (++visited > LIMITS.files * 2) {
        issue('E_SCAN_LIMIT','blocker','scope.limit',relative,'目录与文件总数超过初检上限。');
        unscanned('scan_limit'); stopped=true; return;
      }
      if (entry.isDirectory() && EXCLUDED.has(entry.name)) {
        if (report.scope.excludedDirectories.length < 12) report.scope.excludedDirectories.push(safePath(relative));
        continue;
      }
      let st;
      try { st = await fsp.lstat(path.join(dir, entry.name)); }
      catch { issue('E_STAT','blocker','filesystem.stat',relative,'文件类型无法确认。'); unscanned('stat_failed'); continue; }
      if (st.isSymbolicLink()) { issue('E_SYMLINK','blocker','filesystem.symlink',relative,'源码包含符号链接，初检不会跟随。'); unscanned('symlink'); continue; }
      if (st.isDirectory()) { await walk(path.join(dir, entry.name),relative); continue; }
      if (!st.isFile() || st.nlink !== 1) {
        issue('E_SPECIAL_FILE','blocker','filesystem.special',relative,'源码包含特殊文件或硬链接。'); unscanned('special_file'); continue;
      }
      if (report.scope.scannedFiles >= LIMITS.files || report.scope.scannedBytes + st.size > LIMITS.bytes) {
        issue('E_SCAN_LIMIT','blocker','scope.limit',relative,'文件数量或总字节数超过初检上限。'); unscanned('scan_limit'); stopped=true; return;
      }
      if (st.size > LIMITS.fileBytes) {
        issue('E_FILE_LIMIT','blocker','scope.file_size',relative,'单文件超过初检上限。'); unscanned('large_file'); continue;
      }
      let data;
      try {
        const handle = await fsp.open(path.join(dir,entry.name), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        try {
          const current = await handle.stat();
          if (!current.isFile() || current.nlink !== 1 || current.dev !== st.dev || current.ino !== st.ino || current.size !== st.size) throw Error();
          data = await handle.readFile();
          if (data.length !== st.size) throw Error();
        } finally { await handle.close(); }
      } catch { issue('E_READ_FILE','blocker','filesystem.read',relative,'文件读取或身份核对失败。'); unscanned('read_failed'); continue; }
      report.scope.scannedFiles++;
      report.scope.scannedBytes += data.length;
      records.set(relative,{bytes:data.length, sha256:hash(data), data});
    }
  }
  await walk(root);
  let fallbackLicense=null;
  if (verifiedRepositoryRoot && verifiedRepositoryRoot !== path.resolve(root) &&
      !LICENSES.some(relative=>records.has(relative))) {
    for (const name of LICENSES) {
      const candidate=path.join(verifiedRepositoryRoot,name);
      let st;try{st=await fsp.lstat(candidate);}catch(error){if(error.code==='ENOENT')continue;
        issue('E_STAT','blocker','filesystem.stat',`repository/${name}`,'文件类型无法确认。');unscanned('stat_failed');continue;}
      if (st.isSymbolicLink()) {issue('E_SYMLINK','blocker','filesystem.symlink',`repository/${name}`,'源码包含符号链接，初检不会跟随。');unscanned('symlink');continue;}
      if (!st.isFile() || st.nlink !== 1) {issue('E_SPECIAL_FILE','blocker','filesystem.special',`repository/${name}`,'源码包含特殊文件或硬链接。');unscanned('special_file');continue;}
      if (st.size > LIMITS.fileBytes || report.scope.scannedBytes + st.size > LIMITS.bytes ||
          report.scope.scannedFiles >= LIMITS.files) {
        issue('E_FILE_LIMIT','blocker','scope.file_size',`repository/${name}`,'单文件超过初检上限。');unscanned('large_file');continue;
      }
      try {
        const handle=await fsp.open(candidate,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        let data;try{const current=await handle.stat();
          if (!current.isFile() || current.nlink !== 1 || current.dev !== st.dev || current.ino !== st.ino || current.size !== st.size) throw Error();
          data=await handle.readFile();if(data.length !== st.size) throw Error();
        }finally{await handle.close();}
        fallbackLicense={path:`repository/${name}`,bytes:data.length,sha256:hash(data),data};
        report.scope.scannedFiles++;report.scope.scannedBytes+=data.length;break;
      }catch{issue('E_READ_FILE','blocker','filesystem.read',`repository/${name}`,'文件读取或身份核对失败。');unscanned('read_failed');}
    }
  }
  const digest = crypto.createHash('sha256').update(commit+'\n');
  for (const [relative, record] of [...records].sort(([a],[b]) => compare(a,b))) {
    digest.update(JSON.stringify([relative,record.bytes,record.sha256])+'\n');
    if (report.evidence.length < LIMITS.evidence && (DECLARATIONS.includes(relative) || LICENSES.includes(relative) || relative === 'README.md'))
      report.evidence.push({path:safePath(relative), bytes:record.bytes, sha256:record.sha256});
  }
  if (fallbackLicense) {
    digest.update(JSON.stringify(['repository-root',fallbackLicense.path,fallbackLicense.bytes,fallbackLicense.sha256])+'\n');
    if (report.evidence.length < LIMITS.evidence) report.evidence.push({path:fallbackLicense.path,bytes:fallbackLicense.bytes,sha256:fallbackLicense.sha256});
  }
  report.scope.manifestSha256 = digest.digest('hex');

  const parsed = new Map();
  for (const relative of DECLARATIONS) {
    const record = records.get(relative);
    if (!record) {
      if (relative === APP || relative === MODULE || relative === 'build-profile.json5')
        issue('E_DECLARATION_MISSING','blocker','project.declaration',relative,'必要的 HarmonyOS 工程声明缺失。');
      else issue('W_DECLARATION_MISSING','review','project.declaration',relative,'工程依赖声明未找到，需人工确认工程结构。');
      continue;
    }
    try { const value = JSON5.parse(record.data.toString('utf8').replace(/^\uFEFF/,''));
      if (!object(value)) throw Error(); parsed.set(relative,value); }
    catch { issue('E_JSON5','blocker','project.json5',relative,'工程声明不是可解析的 JSON5 对象。'); }
  }
  const app = parsed.get(APP)?.app;
  if (app && object(app)) {
    report.facts.bundleName = cleanIdentity(app.bundleName) || null;
    report.facts.versionCode = Number.isSafeInteger(app.versionCode) && app.versionCode > 0 ? app.versionCode : null;
  }
  if (!report.facts.bundleName || !report.facts.versionCode)
    issue('E_APP_IDENTITY','blocker','project.identity',APP,'应用包名或版本码无效。');
  const module = parsed.get(MODULE)?.module;
  if (!object(module) || module.type !== 'entry' || typeof module.name !== 'string')
    issue('E_ENTRY_MODULE','blocker','project.module',MODULE,'入口模块声明无效。');
  const declaredType = app?.bundleType === undefined ? 'app' : app.bundleType;
  if (object(app) && object(module) && ['app','atomicService'].includes(declaredType) &&
      (module.installationFree === undefined || typeof module.installationFree === 'boolean') &&
      (declaredType === 'atomicService' ? module.installationFree === true : module.installationFree !== true))
    report.facts.bundleType = declaredType;
  else issue('E_BUNDLE_TYPE','blocker','project.bundle_type',APP,'应用类型与入口模块声明无效或不一致。');
  const rawPermissions = module?.requestPermissions;
  const permissions = Array.isArray(rawPermissions) ? rawPermissions : [];
  const declared = [...new Set(permissions.map(p => p?.name).filter(p => typeof p === 'string' && /^ohos\.permission\.[A-Z0-9_]{1,80}$/.test(p)))].sort();
  report.facts.permissions = declared.slice(0,50);
  if (rawPermissions !== undefined && !Array.isArray(rawPermissions) ||
      permissions.length > 50 || permissions.some(p=>!p || typeof p !== 'object' ||
        typeof p.name !== 'string' || !/^ohos\.permission\.[A-Z0-9_]{1,80}$/.test(p.name)))
    issue('E_PERMISSION_FORMAT','blocker','permission.declaration',MODULE,'权限声明格式无效或超过数量上限。');
  else if (declared.length !== permissions.length)
    issue('W_PERMISSION_FORMAT','review','permission.declaration',MODULE,'权限声明含重复或无效条目，需人工核对。');
  for (const permission of declared) {
    if (HIGH_PERMISSION.test(permission)) issue('W_HIGH_PERMISSION','review','permission.high',MODULE,'声明了需人工核对用途和授权级别的权限。');
  }
  if (Array.isArray(metadata.permissions)) {
    const listed = [...new Set(names(metadata.permissions))].sort();
    if (JSON.stringify(listed) !== JSON.stringify(declared))
      issue('E_PERMISSION_MISMATCH','blocker','permission.metadata',MODULE,'提交的权限清单与工程声明不一致。');
  }
  const profile = parsed.get('build-profile.json5');
  if (profile && (!Array.isArray(profile.modules) || !profile.modules.some(x => x?.name === module?.name)))
    issue('E_BUILD_PROFILE','blocker','project.build_profile','build-profile.json5','构建配置未引用入口模块。');
  for (const relative of ['oh-package.json5','entry/oh-package.json5']) {
    const pkg = parsed.get(relative);
    if (pkg && typeof pkg.name !== 'string') issue('W_PACKAGE','review','project.package',relative,'依赖声明缺少包名称。');
  }
  const licensePath = LICENSES.find(x => records.has(x)) || fallbackLicense?.path;
  const licenseRecord = fallbackLicense?.path === licensePath ? fallbackLicense : records.get(licensePath);
  if (!licensePath || licenseRecord.bytes < 80)
    issue('E_LICENSE_MISSING','blocker','license.file',licensePath || 'LICENSE','未找到可核对的许可证正文。');
  else {
    const licenseText = licenseRecord.data.toString('utf8');
    if (/TODO|PLACEHOLDER|CHOOSE A LICENSE/i.test(licenseText))
      issue('E_LICENSE_PLACEHOLDER','blocker','license.content',licensePath,'许可证正文仍含占位内容。');
    if (!/(?:MIT License|Apache License|GNU (?:GENERAL PUBLIC|LESSER GENERAL PUBLIC|AFFERO GENERAL PUBLIC) LICENSE|BSD (?:2-Clause|3-Clause|License)|Mozilla Public License|ISC License|Eclipse Public License|Creative Commons|permission is hereby granted|redistribution and use in source and binary forms)/i.test(licenseText))
      issue('W_LICENSE_UNRECOGNIZED','review','license.content',licensePath,'许可证正文未识别为常见开源许可，需人工确认授权条款。');
    report.facts.license = safePath(licensePath);
    const apache20 = /^Apache-2\.0$/i.test(metadata.license || '') &&
      /Apache\s+License[\s\S]{0,100}Version\s+2\.0\b/i.test(licenseText);
    if (metadata.license && typeof metadata.license === 'string' &&
        !apache20 && !licenseText.toLowerCase().includes(metadata.license.toLowerCase()))
      issue('W_LICENSE_MISMATCH','review','license.metadata',licensePath,'提交的许可证名称未在正文中直接匹配，需人工确认。');
  }

  let networkSeen = false, processSeen = false, secretSeen = false, scriptSeen = false;
  for (const [relative,record] of records) {
    const base = path.posix.basename(relative);
    if (SECRET_FILE.test(relative)) {
      issue('E_SECRET_FILE','blocker','secret.file',relative,'仓库包含疑似密钥或本地配置文件。');
      continue;
    }
    if (!SOURCE_EXT.test(relative)) continue;
    const content = record.data.toString('utf8');
    if (!secretSeen && SECRET_TEXT.test(content)) {
      issue('W_SECRET_PATTERN','review','secret.pattern',relative,'文件含疑似凭据文本模式，需人工核对；内容未记录。',lineOf(content,SECRET_TEXT)); secretSeen=true;
    }
    if (!networkSeen && NETWORK.test(content)) {
      issue('W_NETWORK_API','review','api.network',relative,'源码含网络 API 使用线索，需核对数据流向。',lineOf(content,NETWORK)); networkSeen=true;
    }
    if (!processSeen && PROCESS.test(content)) {
      issue('W_PROCESS_API','review','api.process',relative,'源码含进程或命令执行线索，需人工核对。',lineOf(content,PROCESS)); processSeen=true;
    }
    if (!scriptSeen && /\.(?:sh|bat|cmd|ps1)$/i.test(relative) && SUSPICIOUS_SCRIPT.test(content)) {
      issue('W_SUSPICIOUS_SCRIPT','review','hook.script',relative,'脚本含网络下载或命令执行线索，需人工核对。',lineOf(content,SUSPICIOUS_SCRIPT)); scriptSeen=true;
    }
    if (HOOK_FILES.has(base)) {
      if (base === 'package.json') {
        try { const pkg = JSON.parse(content); if (object(pkg.scripts) && Object.keys(pkg.scripts).length)
          issue('W_BUILD_HOOK','review','hook.package',relative,'包声明含脚本钩子，构建时可能执行代码。'); }
        catch { issue('W_PACKAGE_JSON','review','hook.package',relative,'包声明无法解析，需人工核对脚本钩子。'); }
      } else if (/hvigorfile|gradle/i.test(base) || /(?:^|\n)\s*(?:script-shell|ignore-scripts|preinstall|postinstall)\s*=/i.test(content))
        issue('W_BUILD_HOOK','review','hook.build',relative,'工程含构建钩子或脚本配置，需人工核对执行行为。');
    }
  }
  report.issues.sort((a,b) => Number(b.severity === 'blocker') - Number(a.severity === 'blocker') ||
    compare(a.code,b.code) || compare(a.path,b.path));
  if (report.issues.length > LIMITS.issues) {
    overflow += report.issues.length - LIMITS.issues;
    report.issues.length = LIMITS.issues;
  }
  if (overflow) { unscanned('issue_output_limit'); report.scope.omittedIssues = overflow; }
  // Keep the complete result within the admin response budget without leaking source text.
  while (Buffer.byteLength(JSON.stringify(report),'utf8') >= LIMITS.responseBytes && report.issues.length) {
    report.issues.pop(); unscanned('issue_output_limit'); report.scope.omittedIssues = (report.scope.omittedIssues || 0) + 1;
  }
  return report;
}

function checkedChecks(value, commit) {
  const keys = (v, allowed, required=allowed) => object(v) &&
    Object.keys(v).every(k => allowed.includes(k)) && required.every(k => Object.hasOwn(v,k));
  const hex = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const safe = (v,max) => typeof v === 'string' && v.length <= max &&
    !/[\u0000-\u001f\u007f]/.test(v) && !/\b(?:token|password|secret|api[_-]?key)\s*[:=]|-----BEGIN|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(v);
  const allowedCodes = new Set(['E_READ_DIR','E_STAT','E_SYMLINK','E_SPECIAL_FILE','E_SCAN_LIMIT','E_FILE_LIMIT',
    'E_READ_FILE','E_DECLARATION_MISSING','W_DECLARATION_MISSING','E_JSON5','E_APP_IDENTITY',
    'E_ENTRY_MODULE','E_BUNDLE_TYPE','E_PERMISSION_FORMAT','W_PERMISSION_FORMAT','W_HIGH_PERMISSION','E_PERMISSION_MISMATCH',
    'E_BUILD_PROFILE','W_PACKAGE','E_LICENSE_MISSING','E_LICENSE_PLACEHOLDER',
    'W_LICENSE_UNRECOGNIZED','W_LICENSE_MISMATCH','E_SECRET_FILE','W_SECRET_PATTERN',
    'W_NETWORK_API','W_PROCESS_API','W_SUSPICIOUS_SCRIPT','W_BUILD_HOOK','W_PACKAGE_JSON']);
  const summaries = new Set([
    '目录无法读取。','单个目录条目数量超过初检上限。','目录与文件总数超过初检上限。',
    '文件类型无法确认。','源码包含符号链接，初检不会跟随。','源码包含特殊文件或硬链接。',
    '文件数量或总字节数超过初检上限。','单文件超过初检上限。','文件读取或身份核对失败。',
    '必要的 HarmonyOS 工程声明缺失。','工程依赖声明未找到，需人工确认工程结构。',
    '工程声明不是可解析的 JSON5 对象。','应用包名或版本码无效。','入口模块声明无效。','应用类型与入口模块声明无效或不一致。',
    '权限声明格式无效或超过数量上限。','权限声明含重复或无效条目，需人工核对。','声明了需人工核对用途和授权级别的权限。',
    '提交的权限清单与工程声明不一致。','构建配置未引用入口模块。','依赖声明缺少包名称。',
    '未找到可核对的许可证正文。','许可证正文仍含占位内容。',
    '许可证正文未识别为常见开源许可，需人工确认授权条款。',
    '提交的许可证名称未在正文中直接匹配，需人工确认。','仓库包含疑似密钥或本地配置文件。',
    '文件含疑似凭据文本模式，需人工核对；内容未记录。','源码含网络 API 使用线索，需核对数据流向。',
    '源码含进程或命令执行线索，需人工核对。','脚本含网络下载或命令执行线索，需人工核对。',
    '包声明含脚本钩子，构建时可能执行代码。','包声明无法解析，需人工核对脚本钩子。',
    '工程含构建钩子或脚本配置，需人工核对执行行为。',
  ]);
  if (!keys(value,['version','commit','issues','facts','evidence','scope']) || value.version !== 1 ||
      value.commit !== commit || !validCommit(commit) || !Array.isArray(value.issues) ||
      value.issues.length > LIMITS.issues || !Array.isArray(value.evidence) || value.evidence.length > LIMITS.evidence ||
      Buffer.byteLength(JSON.stringify(value),'utf8') >= LIMITS.responseBytes) throw Error('Invalid checks');
  if (!keys(value.facts,['bundleName','versionCode','bundleType','permissions','license'],['bundleName','versionCode','permissions','license']) ||
      !(value.facts.bundleType === undefined || value.facts.bundleType === null || ['app','atomicService'].includes(value.facts.bundleType)) ||
      !(value.facts.bundleName === null || cleanIdentity(value.facts.bundleName) === value.facts.bundleName) ||
      !(value.facts.versionCode === null || Number.isSafeInteger(value.facts.versionCode) && value.facts.versionCode > 0) ||
      !Array.isArray(value.facts.permissions) || value.facts.permissions.length > 50 ||
      value.facts.permissions.some(p => typeof p !== 'string' || !/^ohos\.permission\.[A-Z0-9_]{1,80}$/.test(p)) ||
      !(value.facts.license === null || safe(value.facts.license,160) && safePath(value.facts.license) === value.facts.license)) throw Error('Invalid facts');
  if (value.issues.some(i => !keys(i,['code','severity','ruleId','path','line','summary'],
      ['code','severity','ruleId','path','summary']) || !allowedCodes.has(i.code) ||
      i.severity !== (i.code.startsWith('E_') ? 'blocker' : 'review') || !/^[a-z][a-z._]{1,50}$/.test(i.ruleId) ||
      !safe(i.path,160) || safePath(i.path) !== i.path || !safe(i.summary,120) || !summaries.has(i.summary) ||
      i.line !== undefined && (!Number.isSafeInteger(i.line) || i.line < 1 || i.line > 1000000)))
    throw Error('Invalid issues');
  if (value.evidence.some(e => !keys(e,['path','bytes','sha256']) || !safe(e.path,160) || safePath(e.path) !== e.path ||
      !Number.isSafeInteger(e.bytes) || e.bytes < 0 || e.bytes > LIMITS.fileBytes || !hex(e.sha256)))
    throw Error('Invalid evidence');
  const s=value.scope;
  if (!keys(s,['complete','scannedFiles','scannedBytes','manifestSha256','excludedDirectories','unscanned',
    'reviewStatus','omittedIssues'],['complete','scannedFiles','scannedBytes','manifestSha256',
      'excludedDirectories','unscanned','reviewStatus']) || typeof s.complete !== 'boolean' ||
      !Number.isSafeInteger(s.scannedFiles) || s.scannedFiles < 0 || s.scannedFiles > LIMITS.files ||
      !Number.isSafeInteger(s.scannedBytes) || s.scannedBytes < 0 || s.scannedBytes > LIMITS.bytes ||
      !hex(s.manifestSha256) || s.reviewStatus !== 'unreviewed' ||
      !Array.isArray(s.excludedDirectories) || s.excludedDirectories.length > 12 ||
      s.excludedDirectories.some(x=>!safe(x,160) || safePath(x) !== x) || !Array.isArray(s.unscanned) || s.unscanned.length > 8 ||
      s.unscanned.some(x=>!['unreadable_directory','stat_failed','symlink','special_file','scan_limit',
        'large_file','read_failed','issue_output_limit'].includes(x)) ||
      s.complete && s.unscanned.length > 0 ||
      s.omittedIssues !== undefined && (!Number.isSafeInteger(s.omittedIssues) || s.omittedIssues < 1 || s.omittedIssues > LIMITS.files*2+100))
    throw Error('Invalid scope');
  return structuredClone(value);
}

module.exports = {reviewSource, checkedChecks, LIMITS};
