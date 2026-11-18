'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const {designPath,mediaPaths,renderIcon}=require('./launcher-icon');
const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_FILE_BYTES = 64 * 1024;
const CHUNK_BYTES = 24 * 1024;
const GENERATED_PATH = /^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json|entry\/src\/main\/resources\/rawfile\/launcher_design\.json)$/;
const EXCLUDED_DIRS = new Set(['build', '.hvigor', 'oh_modules', '.git', '.idea', 'certs', 'material', 'local', '__pycache__']);
const EXCLUDED_FILES = new Set(['build-profile.json5', 'local.properties']);
const TOP_LEVEL = new Set(['AppScope', 'entry', 'hvigor', 'hvigorfile.ts', 'oh-package.json5', 'oh-package-lock.json5']);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function safeError(error, fallback) {
  return error && typeof error.code === 'string' && /^E_[A-Z0-9_]+$/.test(error.code)
    ? fail(error.code, fallback) : fail('E_PIPELINE', fallback);
}

function validTask(task) {
  return task && typeof task.taskId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(task.taskId) &&
    typeof task.text === 'string' && !!task.text.trim() && task.text.length <= 4000 &&
    (!task.kind || task.kind === 'create' || task.kind === 'improve');
}

function validateIdentity(identity) {
  if (!identity || typeof identity !== 'object' ||
      typeof identity.templateDir !== 'string' || !identity.templateDir ||
      typeof identity.buildProfilePath !== 'string' || !identity.buildProfilePath ||
      typeof identity.bundleName !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(identity.bundleName) ||
      !Number.isSafeInteger(identity.versionCode) || identity.versionCode < 1 ||
      typeof identity.versionName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(identity.versionName) ||
      (identity.displayName !== undefined && (typeof identity.displayName !== 'string' || !identity.displayName.trim() ||
        identity.displayName.length > 60 || /[\u0000-\u001f]/.test(identity.displayName))) ||
      (identity.certSha256 !== undefined && !/^[0-9a-f]{64}$/.test(identity.certSha256))) {
    throw fail('E_IDENTITY_UNAVAILABLE', '尚未绑定可用的应用和签名身份，请先配置已授权身份。');
  }
}

async function regularFile(filename, code) {
  let stat;
  try { stat = await fs.lstat(filename); }
  catch { throw fail(code, '所需工程输入缺失，请检查本机应用模板和签名配置。'); }
  if (!stat.isFile() || stat.isSymbolicLink()) throw fail(code, '工程输入不能是链接或特殊文件。');
  return stat;
}

async function trustedCopy(source, destination, relative = '') {
  const entries = await fs.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const rel = relative ? relative + '/' + entry.name : entry.name;
    if (!relative && !TOP_LEVEL.has(entry.name)) continue;
    if (EXCLUDED_DIRS.has(entry.name) || (!relative && EXCLUDED_FILES.has(entry.name)) ||
        /\.(?:hap|app|log|flow|p7b|p12|cer)$/i.test(entry.name)) continue;
    if (entry.isSymbolicLink()) throw fail('E_TEMPLATE_LINK', '应用模板包含链接，请移除后重试。');
    const target = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await fs.mkdir(target, { recursive: false, mode: 0o700 });
      await trustedCopy(path.join(source, entry.name), target, rel);
    } else if (entry.isFile()) {
      await fs.copyFile(path.join(source, entry.name), target);
    } else throw fail('E_TEMPLATE_FILE', '应用模板包含特殊文件，请检查后重试。');
  }
}

function validUserSummary(value) {
  return typeof value === 'string' && !!value.trim() && value.length <= 2000 &&
    Buffer.byteLength(value, 'utf8') <= 6000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
function parseGeneration(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_MANIFEST_BYTES) {
    throw fail('E_GENERATION_FORMAT', '生成结果不是受支持的文件清单，请缩小需求后重试。');
  }
  let manifest;
  try { manifest = JSON.parse(raw); }
  catch { throw fail('E_GENERATION_FORMAT', '模型需要返回严格 JSON 文件清单，请检查模型输出格式。'); }
  if (!manifest || Array.isArray(manifest) || !['files', 'files,userSummary'].includes(Object.keys(manifest).sort().join(',')) ||
      (manifest.userSummary !== undefined && !validUserSummary(manifest.userSummary)) ||
      !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 8) {
    throw fail('E_GENERATION_FORMAT', '生成结果缺少有效的文件清单。');
  }
  const seen = new Set();
  let hasEntry = false;
  for (const file of manifest.files) {
    if (!file || Array.isArray(file) || Object.keys(file).sort().join(',') !== 'content,path' ||
        typeof file.path !== 'string' || !GENERATED_PATH.test(file.path) ||
        typeof file.content !== 'string' || !file.content.trim() ||
        Buffer.byteLength(file.content, 'utf8') > MAX_FILE_BYTES || seen.has(file.path)) {
      throw fail('E_GENERATION_PATH', '生成文件路径或内容超出业务页面和资源的允许范围。');
    }
    if (file.path === designPath) renderIcon(file.content);
    if (file.path.endsWith('.json')) {
      try { JSON.parse(file.content); }
      catch { throw fail('E_GENERATION_FORMAT', '生成的资源文件不是有效 JSON。'); }
    }
    if (file.path === 'entry/src/main/ets/pages/Index.ets') hasEntry = true;
    seen.add(file.path);
  }
  if (!hasEntry) throw fail('E_GENERATION_FORMAT', '生成结果需要包含应用主页面 Index.ets。');
  return { files: manifest.files, userSummary: manifest.userSummary?.trim() };
}
function parseManifest(raw) { return parseGeneration(raw).files; }

function cancelled(signal) { if (signal?.aborted) throw fail('E_TASK_CANCELLED','任务已按请求停止。'); }
function providerCall(provider, prompt, signal) {
  cancelled(signal);
  if (!provider || typeof provider.call !== 'function') throw fail('E_AI_PROVIDER', '未配置可用的生成引擎。');
  if (process.platform === 'win32' && provider.name === 'cli' && provider.inputMode !== 'stdin' && prompt.length > 24000) {
    throw fail('E_AI_INPUT_LIMIT', '业务源码过长，超出本机命令行输入范围；请缩小应用或更换支持长输入的引擎。');
  }
  return new Promise((resolve, reject) => {
    try {
      provider.call(prompt, (error, value) => error
        ? reject(safeError(error, '生成引擎失败，请检查工厂端配置后重试。'))
        : signal?.aborted ? reject(fail('E_TASK_CANCELLED','任务已按请求停止。')) : resolve(value),{signal});
    } catch { reject(fail('E_AI_EXEC', '生成引擎失败，请检查工厂端配置后重试。')); }
  });
}

function generationPrompt(text, previousFiles = null) {
  const base = `你是受限 HarmonyOS ArkTS 页面生成器。只输出严格 JSON 对象，不要 Markdown 或命令。\n` +
    `格式：{"files":[{"path":"entry/src/main/ets/pages/Index.ets","content":"完整 ArkTS 源码"}],"userSummary":"面向用户的功能或修改说明"}。\n` +
    `userSummary 用简洁中文说明本次实际实现的功能或修改，最多 2000 字符；不要包含内部思考、原始日志或未经验证的构建和安装结论。\n` +
    `仅可写 entry/src/main/ets/pages/*.ets、entry/src/main/resources/base/element/string.json 、color.json，以及 entry/src/main/resources/rawfile/launcher_design.json。图标设计文件必须按应用核心功能创作，使用鸿蒙图标的单一清晰主体、足够对比和居中安全留白。其 content 为 JSON：background 是 #RRGGBB，shapes 是按绘制顺序排列的 1–24 个多边形，每项含 color 和 points（216×216 坐标系，3–96 个 [x,y] 点）。禁止默认图标或通用首字母。已有专属图标可保留。` +
    `必须包含 Index.ets，不可输出依赖、构建脚本、签名配置、应用包名配置、shell 命令或任何其他字段。` +
    `只实现有限的本地小工具，不请求新权限。\n用户需求：${text}`;
  return previousFiles ? base + '\n以下为先前成功版本的业务源码 JSON 数据，请基于它修改：\n' + JSON.stringify(previousFiles) : base;
}

async function applyGeneratedFiles(workspace, files) {
  for (const file of files) {
    const target = path.join(workspace, ...file.path.split('/'));
    await managedDirectory(workspace, file.path.split('/').slice(0,-1).join('/'), true);
    try { const st=await fs.lstat(target); if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) throw fail('E_GENERATION_PATH', '生成文件目标不能是链接。'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await fs.writeFile(target, file.content, { mode: 0o600 });
  }
}
async function applyLauncherIcon(workspace, required) {
  if (!required) return;
  let raw;
  try { raw=await fs.readFile(path.join(workspace,designPath),'utf8'); }
  catch (error) { if (error.code!=='ENOENT') throw error;
    throw fail('E_APP_ICON_DESIGN','请为此应用设计专属图标，默认图标不能用于交付。'); }
  const image=renderIcon(raw);
  for (const relative of mediaPaths) {
    await managedDirectory(workspace,path.dirname(relative).split(path.sep).join('/'),true);
    await fs.writeFile(path.join(workspace,relative),image);
  }
}
async function enforceDisplayName(workspace, identity) {
  if (!identity.displayName) return;
  const files=[
    ['AppScope/resources/base/element/string.json',{app_name:identity.displayName}],
    ['entry/src/main/resources/base/element/string.json',{
      module_desc:identity.displayName,EntryAbility_desc:identity.displayName+'应用',EntryAbility_label:identity.displayName,
      app_name:identity.displayName}],
  ];
  for(const [relative,values] of files) {
    const filename=path.join(workspace,...relative.split('/'));
    await managedDirectory(workspace,relative.split('/').slice(0,-1).join('/'));
    const stat=await regularFile(filename,'E_GENERATION_FORMAT');
    if(stat.nlink!==1||stat.size>MAX_FILE_BYTES) throw fail('E_GENERATION_FORMAT','应用名称资源无效。');
    let resource;
    try {resource=JSON.parse(await fs.readFile(filename,'utf8'));}
    catch {throw fail('E_GENERATION_FORMAT','应用名称资源不是有效 JSON。');}
    if(!resource||typeof resource!=='object'||Array.isArray(resource)||!Array.isArray(resource.string))
      throw fail('E_GENERATION_FORMAT','应用名称资源结构无效。');
    const protectedNames=new Set(Object.keys(values));
    const present=new Set(resource.string.filter(item=>item&&protectedNames.has(item.name)).map(item=>item.name));
    const keys=relative.startsWith('AppScope/')?['app_name']:
      ['module_desc','EntryAbility_desc','EntryAbility_label',...(present.has('app_name')?['app_name']:[])];
    resource.string=resource.string.filter(item=>!item||!protectedNames.has(item.name));
    for(const key of keys) resource.string.push({name:key,value:values[key]});
    const content=JSON.stringify(resource,null,2)+'\n';
    if(Buffer.byteLength(content,'utf8')>MAX_FILE_BYTES) throw fail('E_GENERATION_FORMAT','应用名称资源超出大小限制。');
    await fs.writeFile(filename,content,{mode:0o600});
  }
}
async function buildDiagnosticCodes(workspace) {
  try {
    await managedDirectory(workspace,'.tool-logs');
    const file=path.join(workspace,'.tool-logs','build.log');
    const stat=await regularFile(file,'E_BUILD_DIAGNOSTIC');
    if (stat.size > 256 * 1024) return [];
    const text=await fs.readFile(file,'utf8');
    const codes=[];
    const add = value => { if (!codes.includes(value) && codes.length < 12) codes.push(value); };
    const arktsFailure=/arkts compiler error/i.test(text);
    for (const line of text.split(/\r?\n/)) {
      if (!/error/i.test(line)) continue;
      for (const code of line.match(/\b(?:109[0-9]{5}|ArkTS[0-9]{4,8})\b/g) || []) add(code);
      if (arktsFailure && /cannot find name/i.test(line)) add('ARKTS_UNDEFINED_NAME');
      if (arktsFailure && /is not assignable to type/i.test(line)) add('ARKTS_TYPE_MISMATCH');
      if (arktsFailure && /property .* does not exist on type/i.test(line)) add('ARKTS_UNKNOWN_PROPERTY');
      if (arktsFailure && /(?:unexpected token|[;]\s*['"]?\s*expected)/i.test(line)) add('ARKTS_SYNTAX');
      if (codes.length >= 12) break;
    }
    return codes;
  } catch { return []; }
}
async function managedDirectory(workspace, relative, create = false) {
  let current=workspace;
  for (const part of relative.split('/')) {
    current=path.join(current,part);
    let st;
    try { st=await fs.lstat(current); }
    catch (error) {
      if (!create || error.code !== 'ENOENT') throw error;
      await fs.mkdir(current,{mode:0o700});
      st=await fs.lstat(current);
    }
    if (!st.isDirectory() || st.isSymbolicLink()) throw fail('E_IMPROVE_SOURCE', '业务源码目录无效。');
  }
}
async function managedSources(workspace) {
  const paths = [];
  const pages = path.join(workspace, 'entry/src/main/ets/pages');
  let entries;
  try { await managedDirectory(workspace, 'entry/src/main/ets/pages'); entries = await fs.readdir(pages, { withFileTypes:true }); }
  catch { throw fail('E_IMPROVE_SOURCE', '无法读取任务业务源码。'); }
  for (const item of entries) {
    if (item.name.endsWith('.ets')) {
      const rel = 'entry/src/main/ets/pages/' + item.name;
      if (!GENERATED_PATH.test(rel) || !item.isFile() || item.isSymbolicLink()) throw fail('E_IMPROVE_SOURCE', '业务源码包含不受支持的文件。');
      paths.push(rel);
    }
  }
  try { await fs.lstat(path.join(workspace,designPath)); paths.push(designPath); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  for (const name of ['string.json', 'color.json']) {
    const rel = 'entry/src/main/resources/base/element/' + name;
    try { await fs.lstat(path.join(workspace, ...rel.split('/'))); paths.push(rel); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  paths.sort();
  if (!paths.includes('entry/src/main/ets/pages/Index.ets') || paths.length > 32) throw fail('E_IMPROVE_SOURCE', '业务源码文件不完整或数量超限。');
  const result=[]; let total=0;
  for (const rel of paths) {
    const file=path.join(workspace,...rel.split('/'));
    await managedDirectory(workspace,rel.split('/').slice(0,-1).join('/'));
    const st=await regularFile(file,'E_IMPROVE_SOURCE');
    if (st.nlink !== 1) throw fail('E_IMPROVE_SOURCE', '业务源码不能是链接。');
    const real=await fs.realpath(file); const root=await fs.realpath(workspace);
    if (!real.startsWith(root + path.sep) || st.size > MAX_FILE_BYTES || (total += st.size) > MAX_MANIFEST_BYTES) throw fail('E_IMPROVE_SOURCE', '业务源码路径或大小无效。');
    const content=await fs.readFile(file,'utf8');
    result.push({path:rel,sha256:crypto.createHash('sha256').update(content,'utf8').digest('hex'),content});
  }
  return result;
}
function sourceManifest(files) { return files.map(({path,sha256}) => ({path,sha256})); }

async function sha256(filename) {
  const hash = crypto.createHash('sha256');
  const file = await fs.open(filename, 'r');
  try {
    for await (const chunk of file.createReadStream()) hash.update(chunk);
    return hash.digest('hex');
  } finally { await file.close(); }
}

class Pipeline {
  constructor({ workspaceRoot, identityResolver, defaultAppId, runner, device } = {}) {
    if (typeof workspaceRoot !== 'string' || !workspaceRoot) throw fail('E_PIPELINE_CONFIG', '缺少任务工作区目录。');
    if (typeof identityResolver !== 'function') throw fail('E_PIPELINE_CONFIG', '缺少已授权应用身份映射。');
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.identityResolver = identityResolver;
    this.defaultAppId = defaultAppId;
    this.runner = runner;
    this.device = device;
  }

  async resume(task, { emit, signal } = {}) {
    const a = task && task.artifact;
    if (!validTask(task) || task.stage !== 'resume_queued' || !a || a.checkpointVersion !== 1 ||
        a.installationPossible !== false || (a.blockedReason !== undefined && a.blockedReason !== null) || typeof emit !== 'function' || typeof task.workspace !== 'string' ||
        typeof a.path !== 'string' || !/^[a-f0-9]{64}$/.test(a.sha256 || '') ||
        !Number.isSafeInteger(a.bytes) || a.bytes < 1 ||
        typeof a.appId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(a.appId) ||
        (a.userSummary !== undefined && !validUserSummary(a.userSummary))) {
      throw fail('E_RESUME_UNCERTAIN', '恢复凭据不完整，请检查设备状态后重新发起。');
    }
    const report = async (stage, evidence) => {
      try { await emit({ stage, ...(evidence === undefined ? {} : { evidence }) }); }
      catch { throw fail('E_TASK_PERSIST', '无法保存恢复进度，请检查任务存储。'); }
    };
    let stage = 'checking';
    try {
      cancelled(signal);await report(stage);
      let identity;
      try { identity = await this.identityResolver(a.appId, { ...task, resume: true }); }
      catch { throw fail('E_IDENTITY_UNAVAILABLE', '无法读取既有任务的应用身份。'); }
      cancelled(signal);validateIdentity(identity);
      if (!/^[a-f0-9]{64}$/.test(identity.certSha256 || '') || identity.certSha256 !== a.certSha256 || identity.bundleName !== a.bundleName ||
          identity.versionCode !== a.versionCode || identity.versionName !== a.versionName) {
        throw fail('E_RESUME_IDENTITY', '既有应用身份或版本不一致，恢复已停止。');
      }
      if (!this.runner || typeof this.runner.verifySignedHap !== 'function' ||
          !this.device || typeof this.device.install !== 'function') throw fail('E_PIPELINE_CONFIG', '恢复适配器未配置。');
      const workspace = path.resolve(task.workspace), hapPath = path.resolve(a.path);
      if (path.dirname(workspace) !== this.workspaceRoot || !path.basename(workspace).startsWith(task.taskId + '-') ||
          !hapPath.startsWith(path.join(workspace, 'entry', 'build') + path.sep) || !hapPath.endsWith('-signed.hap')) {
        throw fail('E_RESUME_ARTIFACT', '任务工作区或产物路径无效。');
      }
      const rootStat = await fs.lstat(this.workspaceRoot), workspaceStat = await fs.lstat(workspace);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !workspaceStat.isDirectory() || workspaceStat.isSymbolicLink()) {
        throw fail('E_RESUME_ARTIFACT', '任务工作区不可用。');
      }
      const realRoot = await fs.realpath(this.workspaceRoot), realWorkspace = await fs.realpath(workspace);
      const stat = await regularFile(hapPath, 'E_RESUME_ARTIFACT');
      const realHap = await fs.realpath(hapPath);
      if (path.dirname(realWorkspace) !== realRoot || !realHap.startsWith(path.join(realWorkspace, 'entry', 'build') + path.sep) ||
          stat.size !== a.bytes || await sha256(hapPath) !== a.sha256) {
        throw fail('E_RESUME_ARTIFACT', '签名产物已变更，恢复已停止。');
      }
      cancelled(signal);stage = 'signing'; await report(stage);
      let signed;
      try { signed = await this.runner.verifySignedHap({ hapPath, identity, workspace, signal }); }
      catch (error) { if(error.code==='E_TASK_CANCELLED') throw error;
        throw fail('E_SIGNING_VERIFY', '恢复前签名核验失败。'); }
      cancelled(signal);
      if (!signed || signed.verified !== true || signed.bundleName !== identity.bundleName ||
          signed.versionCode !== identity.versionCode || signed.versionName !== identity.versionName ||
          await sha256(hapPath) !== a.sha256) throw fail('E_RESUME_ARTIFACT', '恢复前身份或产物核验失败。');
      cancelled(signal);stage = 'transferring'; await report(stage);
      let delivery;
      try {
        delivery = await this.device.install({ hapPath, sha256: a.sha256, chunkBytes: CHUNK_BYTES,
          bundleName: identity.bundleName, versionCode: identity.versionCode, versionName: identity.versionName,
          emit: async value => {
            if (!value || !['installing', 'verifying'].includes(value.stage)) throw fail('E_DEVICE_STAGE', '设备交付阶段无效。');
            stage = value.stage; await report(stage, value.evidence);
          } });
      } catch (error) { throw safeError(error, '设备交付失败，请检查连接和设备状态后重试。'); }
      if (!delivery || delivery.receivedSha256 !== a.sha256 || delivery.installedBundleName !== identity.bundleName ||
          delivery.installedVersionCode !== identity.versionCode || delivery.installedVersionName !== identity.versionName) {
        throw fail('E_INSTALL_VERIFY', '设备安装结果或版本不匹配。');
      }
      stage = 'succeeded';
      const result = { appId: a.appId, bundleName: identity.bundleName, versionCode: identity.versionCode,
        versionName: identity.versionName, sha256: a.sha256, artifactBytes: stat.size, ...(a.userSummary ? { userSummary: a.userSummary } : {}) };
      await report(stage, result); return result;
    } catch (error) {
      if (error.code !== 'E_TASK_PERSIST' && error.code !== 'E_TASK_CANCELLED' && !['E_PACKAGE_DOWNLOAD_PENDING','E_PACKAGE_DEVICE_OFFLINE'].includes(error.code)) {
        try { await report('failed', { atStage: stage, errorCode: error.code || 'E_PIPELINE' }); } catch {}
      }
      if (error.code && /^E_[A-Z0-9_]+$/.test(error.code)) throw error;
      throw fail('E_RESUME_ARTIFACT', '恢复前核验失败，请检查任务状态。');
    }
  }

  async run(task, { emit, provider, baseTask = null, signal } = {}) {
    if (!validTask(task)) throw fail('E_TASK_INPUT', '任务标识或需求无效。');
    if (typeof emit !== 'function') throw fail('E_TASK_PERSIST', '缺少可持久化的进度回调。');
    const report = async (stage, evidence) => {
      try { await emit({ stage, ...(evidence === undefined ? {} : { evidence }) }); }
      catch { throw fail('E_TASK_PERSIST', '无法保存任务进度，请检查任务存储。'); }
    };
    let stage = 'preparing';
    try {
      cancelled(signal);await report(stage);
      const appId = task.appId;
      if (typeof appId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(appId)) {
        throw fail('E_IDENTITY_UNAVAILABLE', '尚未绑定可用的应用和签名身份，请先配置已授权身份。');
      }
      let identity;
      try { identity = await this.identityResolver(appId, task, async identityStage => {
        if (['signing_identity','building_identity','verifying_identity'].includes(identityStage))
          await report(identityStage);
      }); }
      catch (error) {
        if (error?.configurationWait===true && ['E_APP_SIGNING_NOT_READY','E_DEVICE_OFFLINE','E_DEVICE_IDENTITY','E_SIGNING_MATERIAL'].includes(error.code))
          throw Object.assign(fail(error.code, '应用配置尚未就绪；应用草稿已保留。'),{configurationWait:true});
        if (error?.code==='E_APP_SIGNING_NOT_READY')
          throw fail('E_APP_SIGNING_NOT_READY', '新应用独立签名尚未就绪；应用草稿已保留。');
        if (/^E_AGC_[A-Z_]{1,50}$/.test(error?.code||'') ||
            ['E_SIGNING_MATERIAL','E_DEVICE_OFFLINE','E_DEVICE_IDENTITY','E_APP_SIGNING_UNCERTAIN'].includes(error?.code))
          throw fail(error.code, '独立签名准备未完成，请在工作室管理台检查配置和设备状态。');
        throw fail('E_IDENTITY_UNAVAILABLE', '无法读取已授权应用身份，请检查本机映射。');
      }
      cancelled(signal);validateIdentity(identity);
      await regularFile(identity.buildProfilePath, 'E_SIGNING_CONFIG');
      let templateStat;
      try { templateStat = await fs.lstat(identity.templateDir); }
      catch { throw fail('E_TEMPLATE_FILE', '应用模板不存在。'); }
      if (!templateStat.isDirectory() || templateStat.isSymbolicLink()) {
        throw fail('E_TEMPLATE_LINK', '应用模板目录不能是链接。');
      }
      const sourceApp = path.join(identity.templateDir, 'AppScope/app.json5');
      await regularFile(sourceApp, 'E_TEMPLATE_FILE');
      let app;
      try { app = JSON.parse(await fs.readFile(sourceApp, 'utf8')); }
      catch { throw fail('E_TEMPLATE_FILE', '应用模板元数据无效。'); }
      if (!app.app || app.app.bundleName !== identity.bundleName) {
        throw fail('E_IDENTITY_MISMATCH', '应用模板包名与已授权身份不一致。');
      }
      if (!this.runner || typeof this.runner.build !== 'function' || typeof this.runner.verifySignedHap !== 'function' ||
          !this.device || typeof this.device.install !== 'function') {
        throw fail('E_PIPELINE_CONFIG', '构建、验签或设备交付适配器尚未配置。');
      }
      await fs.mkdir(this.workspaceRoot, { recursive: true, mode: 0o700 });
      if (!(await fs.lstat(this.workspaceRoot)).isDirectory()) throw fail('E_WORKSPACE', '任务工作区不可用。');
      const workspace = await fs.mkdtemp(path.join(this.workspaceRoot, task.taskId + '-'));
      await trustedCopy(path.resolve(identity.templateDir), workspace);
      app.app.versionCode = identity.versionCode;
      app.app.versionName = identity.versionName;
      await fs.writeFile(path.join(workspace, 'AppScope/app.json5'), JSON.stringify(app, null, 2) + '\n', { mode: 0o600 });
      await fs.copyFile(identity.buildProfilePath, path.join(workspace, 'build-profile.json5'));
      await applyLauncherIcon(workspace,!!app.app.icon);
      await enforceDisplayName(workspace,identity);
      await report('preparing', { workspace });
      let previousFiles = null;
      if (task.kind === 'improve') {
        const old = baseTask && baseTask.artifact;
        if (!baseTask || baseTask.taskId !== task.baseTaskId || baseTask.ownerId !== task.ownerId ||
            baseTask.deviceId !== task.deviceId || baseTask.state !== 'succeeded' ||
            !['create','improve'].includes(baseTask.kind) || !old || !Array.isArray(old.sourceFiles) ||
            !/^[a-f0-9]{64}$/.test(identity.certSha256 || '') || old.certSha256 !== identity.certSha256 ||
            old.appId !== appId || old.bundleName !== identity.bundleName || old.versionCode >= identity.versionCode ||
            typeof baseTask.workspace !== 'string') throw fail('E_IMPROVE_BASE', '缺少可核验的同设备成功版本，无法修改。');
        const source = path.resolve(baseTask.workspace);
        if (path.dirname(source) !== this.workspaceRoot || !path.basename(source).startsWith(baseTask.taskId + '-')) {
          throw fail('E_IMPROVE_BASE', '已有工作区路径无效。');
        }
        const baseStat = await fs.lstat(source); const rootStat = await fs.lstat(this.workspaceRoot);
        if (!baseStat.isDirectory() || baseStat.isSymbolicLink() || !rootStat.isDirectory() || rootStat.isSymbolicLink() ||
            path.dirname(await fs.realpath(source)) !== await fs.realpath(this.workspaceRoot)) throw fail('E_IMPROVE_BASE', '已有工作区不可用。');
        previousFiles = await managedSources(source);
        if (JSON.stringify(sourceManifest(previousFiles)) !== JSON.stringify(old.sourceFiles)) {
          throw fail('E_IMPROVE_BASE_CHANGED', '已有业务源码已变化，请核实后重新创建。');
        }
        for (const file of previousFiles) {
          const target=path.join(workspace,...file.path.split('/'));
          await managedDirectory(workspace,file.path.split('/').slice(0,-1).join('/'),true);
          try { const st=await fs.lstat(target); if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) throw fail('E_IMPROVE_SOURCE','业务源码目标无效。'); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          await fs.writeFile(target,file.content,{mode:0o600});
        }
      }
      cancelled(signal);stage = 'generating';
      await report(stage, { appId, bundleName: identity.bundleName, versionCode: identity.versionCode });
      let generated = parseGeneration(await providerCall(provider, generationPrompt(task.text, previousFiles),signal));
      const files = generated.files;
      stage = 'checking';
      await report(stage, { fileCount: files.length });
      cancelled(signal);await applyGeneratedFiles(workspace, files);
      await applyLauncherIcon(workspace,!!app.app.icon);
      await enforceDisplayName(workspace,identity);
      let sourceFiles = sourceManifest(await managedSources(workspace));
      stage = 'building';
      await report(stage, { fileCount: files.length, attempt:1 });
      let built;
      try { built = await this.runner.build({ workspace, identity, taskId: task.taskId, signal }); }
      catch (error) {
        if(error.code==='E_TASK_CANCELLED') throw error;
        if(signal?.aborted) throw fail('E_BUILD_FAILED','构建未确认停止，请检查本机工具状态。');
        // Only a completed build process failure is eligible; startup, timeout,
        // persistence, and device failures are never replayed automatically.
        if (error.code !== 'E_COMMAND_FAILED') throw fail('E_BUILD_FAILED', '应用构建失败，请检查工厂端构建诊断后重试。');
        const codes = await buildDiagnosticCodes(workspace);
        if (!codes.length) throw fail('E_BUILD_FAILED', '未发现可安全用于回修的编译错误，请检查工厂端诊断。');
        stage = 'repairing'; await report(stage, { attempt:1 });
        const current = await managedSources(workspace);
        if (JSON.stringify(sourceManifest(current)) !== JSON.stringify(sourceFiles)) {
          throw fail('E_BUILD_SOURCE_CHANGED', '构建期间业务源码发生变化，任务已停止。');
        }
        const repairPrompt = generationPrompt(task.text, current) +
          '\n上次构建失败。请检查 ArkTS 语法和类型并修复，仍严格遵守相同文件白名单。可用的编译错误代码：' +
          (codes.length ? codes.join(', ') : '未提供');
        generated = parseGeneration(await providerCall(provider, repairPrompt,signal));
        const repaired = generated.files;
        await applyGeneratedFiles(workspace, repaired);
        await applyLauncherIcon(workspace,!!app.app.icon);
      await enforceDisplayName(workspace,identity);
        sourceFiles = sourceManifest(await managedSources(workspace));
        stage = 'building'; await report(stage, { fileCount: repaired.length, attempt:2 });
        try { built = await this.runner.build({ workspace, identity, taskId: task.taskId, signal }); }
        catch (error) {if(error.code==='E_TASK_CANCELLED') throw error;
          throw fail('E_BUILD_FAILED', '回修后构建仍失败，请检查工厂端构建诊断后重试。'); }
      }
      cancelled(signal);
      if (!built || typeof built.hapPath !== 'string') throw fail('E_BUILD_ARTIFACT', '构建未返回 HAP 产物。');
      const hapPath = path.resolve(built.hapPath);
      const artifactRoot = path.join(workspace, 'entry', 'build');
      if (!hapPath.startsWith(artifactRoot + path.sep) || !hapPath.endsWith('-signed.hap')) {
        throw fail('E_BUILD_ARTIFACT', '构建产物不在当前任务的签名 HAP 目录。');
      }
      const hapStat = await regularFile(hapPath, 'E_BUILD_ARTIFACT');
      const realWorkspace = await fs.realpath(workspace);
      const realArtifactRoot = await fs.realpath(artifactRoot);
      const realHap = await fs.realpath(hapPath);
      if (!realArtifactRoot.startsWith(realWorkspace + path.sep) ||
          !realHap.startsWith(realArtifactRoot + path.sep)) {
        throw fail('E_BUILD_ARTIFACT', '签名 HAP 不在当前任务工作区。');
      }
      if (!Number.isSafeInteger(hapStat.size) || hapStat.size < 1) throw fail('E_BUILD_ARTIFACT', '签名 HAP 大小无效。');
      stage = 'signing';
      await report(stage, { artifactBytes: hapStat.size });
      let signed;
      try { signed = await this.runner.verifySignedHap({ hapPath, identity, workspace, signal }); }
      catch (error) {if(error.code==='E_TASK_CANCELLED') throw error;
        throw fail('E_SIGNING_VERIFY', 'HAP 签名核验失败，请检查签名身份和构建配置。'); }
      cancelled(signal);
      if (!signed || signed.verified !== true || signed.bundleName !== identity.bundleName ||
          signed.versionCode !== identity.versionCode || signed.versionName !== identity.versionName) {
        throw fail('E_SIGNING_VERIFY', '签名 HAP 的身份或版本与任务不一致。');
      }
      if (JSON.stringify(sourceManifest(await managedSources(workspace))) !== JSON.stringify(sourceFiles)) {
        throw fail('E_BUILD_SOURCE_CHANGED', '构建期间业务源码发生变化，任务已停止。');
      }
      const digest = await sha256(hapPath);
      cancelled(signal);stage = 'transferring';
      await report(stage, { sha256: digest, artifactBytes: hapStat.size, artifactPath: hapPath,
        checkpointVersion: 1, appId, bundleName: identity.bundleName,
        versionCode: identity.versionCode, versionName: identity.versionName,
        certSha256: identity.certSha256 || null, sourceFiles, installationPossible: false,deviceUdidHashes:signed.deviceUdidHashes,profileSha256:signed.profileSha256,
        ...(generated.userSummary ? { userSummary: generated.userSummary } : {}) });
      let delivery;
      try {
        delivery = await this.device.install({ hapPath, sha256: digest, chunkBytes: CHUNK_BYTES,
          bundleName: identity.bundleName, versionCode: identity.versionCode, versionName: identity.versionName,
          emit: async value => {
            if (!value || !['installing', 'verifying'].includes(value.stage)) throw fail('E_DEVICE_STAGE', '设备交付阶段无效。');
            stage = value.stage;
            await report(stage, value.evidence);
          } });
      } catch (error) { throw safeError(error, '设备交付失败，请检查连接和设备状态后重试。'); }
      if (!delivery || delivery.receivedSha256 !== digest || delivery.installedBundleName !== identity.bundleName ||
          delivery.installedVersionCode !== identity.versionCode || delivery.installedVersionName !== identity.versionName) {
        throw fail('E_INSTALL_VERIFY', '设备安装结果、散列或版本不匹配，请检查设备状态。');
      }
      stage = 'succeeded';
      const result = { appId, bundleName: identity.bundleName, versionCode: identity.versionCode,
        versionName: identity.versionName, sha256: digest, artifactBytes: hapStat.size,
        ...(generated.userSummary ? { userSummary: generated.userSummary } : {}) };
      await report(stage, result);
      return result;
    } catch (error) {
      if (error.code !== 'E_TASK_PERSIST' && error.code !== 'E_TASK_CANCELLED' && !['E_PACKAGE_DOWNLOAD_PENDING','E_PACKAGE_DEVICE_OFFLINE'].includes(error.code)) {
        try { await report('failed', { atStage: stage, errorCode: error.code || 'E_PIPELINE' }); } catch {}
      }
      if (error.code && /^E_[A-Z0-9_]+$/.test(error.code)) throw error;
      throw fail('E_PIPELINE', '任务未完成，请查看工厂端诊断后重试。');
    }
  }
}

module.exports = { Pipeline, CHUNK_BYTES, parseManifest };
