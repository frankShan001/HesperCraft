'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const devices=require('./device-context');

// Windows can temporarily deny replacement while another process holds the file.
// Keep the old snapshot intact and bound the synchronous delay to 150 ms.
function replaceSnapshot(temp, target) {
  const delays = [10, 20, 40, 80];
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(temp, target); return; }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= delays.length) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]);
    }
  }
}

function fail(code, message) { const e = new Error(message); e.code = code; return e; }
function copy(value) { return structuredClone(value); }
function validId(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value); }
function validSourceRef(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !['commit,id,repository,subPath','access,commit,id,repository,subPath'].includes(Object.keys(v).sort().join(',')) || !validId(v.id) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v.commit || '') || typeof v.repository !== 'string' || v.repository.length > 2048 || typeof v.subPath !== 'string' || v.subPath.length > 500 || (v.subPath && v.subPath.split('/').some(p => !p || p === '.' || p === '..' || !/^[A-Za-z0-9._-]+$/.test(p)))) return false;
  if(v.access!==undefined&&(!v.access||typeof v.access!=='object'||Array.isArray(v.access)||Object.keys(v.access).sort().join(',')!=='accountId,mode,platform,repositoryId'||!['first','bound'].includes(v.access.mode)||!['github','gitcode','gitee'].includes(v.access.platform)||!validId(v.access.accountId)||!validId(v.access.repositoryId)))return false;
  try { const u = new URL(v.repository); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && (!u.port || u.port === '443') && !!u.hostname && u.pathname !== '/' && (!v.access || u.hostname===({github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'})[v.access.platform]); } catch { return false; }
}
function validState(value) { return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value); }
const terminal = new Set(['completed', 'succeeded', 'failed', 'cancelled', 'canceled', 'interrupted']);
const fields = new Set(['state', 'stage', 'result', 'error', 'workspace', 'artifact']);
function isResumable(task) {
  const a = task && task.artifact;
  return !!(task && (['failed','interrupted','waiting_download'].includes(task.state)&&['create','improve'].includes(task.kind)||(task.state==='waiting_download'||task.state==='failed'&&task.error?.code==='E_DEVICE_HASH'&&a?.deliveryMode==='https')&&['external_install','workspace_install'].includes(task.kind)) &&
    !['E_RESUME_ARTIFACT','E_RESUME_IDENTITY','E_SIGNING_VERIFY'].includes(task.error?.code) && a &&
    a.installationPossible === false && (a.blockedReason === undefined || a.blockedReason === null) && a.checkpointVersion === 1 && typeof a.path === 'string' && a.path.length > 0 &&
    /^[a-f0-9]{64}$/.test(a.sha256 || '') && Number.isSafeInteger(a.bytes) && a.bytes > 0 &&
    validId(a.appId) && typeof a.bundleName === 'string' && /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(a.bundleName) && /^[a-f0-9]{64}$/.test(a.certSha256 || '') && Number.isSafeInteger(a.versionCode) && a.versionCode > 0 &&
    typeof a.versionName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(a.versionName) && (['external_install','workspace_install'].includes(task.kind)||typeof task.workspace === 'string' && task.workspace.length > 0));
}

function canImprove(task) {
  const a=task && task.artifact, files=a && a.sourceFiles;
  if (!task || task.state !== 'succeeded' || !['create','improve'].includes(task.kind) ||
      typeof task.workspace !== 'string' || !task.workspace || !a || !validId(a.appId) ||
      typeof a.bundleName !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(a.bundleName) ||
      !Number.isSafeInteger(a.versionCode) || a.versionCode < 1 || typeof a.versionName !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(a.versionName) || !/^[a-f0-9]{64}$/.test(a.certSha256 || '') ||
      !Array.isArray(files) || files.length < 1 || files.length > 32) return false;
  const paths=new Set();
  for (const item of files) {
    if (!item || typeof item.path !== 'string' ||
        !/^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json|entry\/src\/main\/resources\/rawfile\/launcher_design\.json)$/.test(item.path) ||
        !/^[a-f0-9]{64}$/.test(item.sha256 || '') || paths.has(item.path)) return false;
    paths.add(item.path);
  }
  return paths.has('entry/src/main/ets/pages/Index.ets');
}

function projectedAppId(task) {
  if (validId(task?.appId)) return task.appId;
  if (task?.appId !== undefined || !canImprove(task)) return undefined;
  const artifact=task.artifact, result=task.result;
  if (!result || result.bundleName!==artifact.bundleName || result.versionCode!==artifact.versionCode ||
      result.versionName!==artifact.versionName ||
      (result.appId!==undefined && result.appId!==artifact.appId)) return undefined;
  return artifact.appId;
}

class TaskStore {
  constructor(directory) {
    if (typeof directory !== 'string' || !directory.trim()) throw fail('E_TASK_DIRECTORY', '任务目录无效');
    this.directory = path.resolve(directory);
    this.lockPath = path.join(this.directory, '.task-store.lock');
    this.filePath = path.join(this.directory, 'tasks.json');
    this.closed = false;
    try {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(this.directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('E_TASK_DIRECTORY', '任务目录无效');
      this.acquire();
      this.data = this.load();
      let changed = false;
      for (const task of this.data.tasks) {
        if (!['queued','waiting_configuration','waiting_download'].includes(task.state) && !terminal.has(task.state)) {
          const downloadSafe=task.state==='running'&&task.artifact?.deliveryMode==='https'&&isResumable({...task,state:'waiting_download'});
          task.state = downloadSafe?'waiting_download':'interrupted';
          task.stage = downloadSafe?'waiting_download':'interrupted';
          task.error = downloadSafe?{code:'E_PACKAGE_DOWNLOAD_PENDING',message:'请在手机完成下载校验后继续安装。'}:{ code: 'E_TASK_INTERRUPTED', message: '任务因服务中断停止，请检查已有产物和设备状态后重新发起。' };
          this.event(task);
          changed = true;
        }
      }
      if (changed) this.save(this.data);
    } catch (e) {
      if (this.lockToken) this.release();
      if (e.code && e.code.startsWith('E_TASK_')) throw e;
      throw fail('E_TASK_DIRECTORY', '无法打开任务目录，请检查目录权限和完整性');
    }
  }

  acquire() {
    const gate = this.lockPath + '.recovery';
    const locked = () => fail('E_TASK_LOCKED', '任务目录正被其他进程使用或锁状态不明确');
    for (let attempt = 0; attempt < 2; attempt++) {
      if (fs.existsSync(gate)) throw locked();
      const token = crypto.randomBytes(24).toString('hex');
      try {
        const fd = fs.openSync(this.lockPath, 'wx', 0o600);
        try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        this.lockToken = token;
        // A contender may briefly inspect this live lock under the recovery gate.
        // Wait for that inspection, then ensure the lock is still ours.
        for (let wait = 0; fs.existsSync(gate) && wait < 20; wait++)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        if (fs.existsSync(gate)) throw locked();
        let owned = false;
        try { owned = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')).token === token; } catch {}
        if (!owned) throw locked();
        return;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        // A live owner is not recoverable. Opening the gate here would make the
        // owner and contender reject each other during simultaneous startup.
        let observed;
        try { observed = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')); }
        catch (err) { if (err.code === 'ENOENT') continue; throw locked(); }
        if (!Number.isInteger(observed.pid) || observed.pid <= 0 || !/^[a-f0-9]{48}$/.test(observed.token || '')) throw locked();
        try { process.kill(observed.pid, 0); throw locked(); }
        catch (err) { if (err.code !== 'ESRCH') throw locked(); }
        let recoveryFd;
        try { recoveryFd = fs.openSync(gate, 'wx', 0o600); }
        catch { throw locked(); }
        try {
          let lock;
          try { lock = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')); }
          catch (err) { if (err.code === 'ENOENT') continue; throw locked(); }
          if (!Number.isInteger(lock.pid) || lock.pid <= 0 || !/^[a-f0-9]{48}$/.test(lock.token || '')) throw locked();
          try { process.kill(lock.pid, 0); throw locked(); }
          catch (err) { if (err.code !== 'ESRCH') throw locked(); }
          fs.unlinkSync(this.lockPath);
        } finally { fs.closeSync(recoveryFd); try { fs.unlinkSync(gate); } catch {} }
      }
    }
    throw locked();
  }
  load() {
    if (!fs.existsSync(this.filePath)) return { version: 1, seq: 0, tasks: [] };
    try {
      if (!fs.lstatSync(this.filePath).isFile()) throw new Error();
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!data || ![1,2].includes(data.version) || !Number.isSafeInteger(data.seq) || data.seq < 0 || !Array.isArray(data.tasks)) throw new Error();
      const ids = new Set(), requests = new Set(), seqs = new Set();
      for (const t of data.tasks) {
        if (!t || !validId(t.taskId) || !validId(t.ownerId) || !validId(t.deviceId) || !validId(t.requestId) || typeof t.text !== 'string' || !validState(t.kind) || !validState(t.state) || !validState(t.stage) || (t.appId !== undefined && !validId(t.appId)) || (t.sessionId !== undefined && !validId(t.sessionId)) || typeof t.createdAt !== 'string' || typeof t.updatedAt !== 'string' || !Number.isSafeInteger(t.seq) || t.seq < 1 || t.seq > data.seq || !Array.isArray(t.events) || !t.events.length) throw new Error();
        if ((t.kind === 'external_install' && (!validSourceRef(t.sourceRef) || !validId(t.appId))) || (t.sourceRef !== undefined && (!['external_install','workspace_install'].includes(t.kind)||!validSourceRef(t.sourceRef)))) throw new Error();
        if(t.originDeviceId!==undefined&&(!validId(t.originDeviceId)||!validId(t.clientRequestId)))throw new Error();
        const key = JSON.stringify([t.ownerId, t.deviceId, t.requestId]);
        if (ids.has(t.taskId) || requests.has(key)) throw new Error();
        ids.add(t.taskId); requests.add(key);
        let prior = 0;
        for (const event of t.events) {
          if (!event || !Number.isSafeInteger(event.seq) || event.seq <= prior || event.seq > data.seq || seqs.has(event.seq) || !validState(event.state) || !validState(event.stage) || typeof event.at !== 'string') throw new Error();
          prior = event.seq; seqs.add(event.seq);
        }
        const last = t.events[t.events.length - 1];
        if (last.seq !== t.seq || last.state !== t.state || last.stage !== t.stage) throw new Error();
      }
      if (seqs.size !== data.seq) throw new Error();
      return data;
    } catch { throw fail('E_TASK_CORRUPT', '任务数据损坏，请恢复备份后重试'); }
  }

  save(data) {
    const temp = path.join(this.directory, '.tasks-' + crypto.randomBytes(12).toString('hex') + '.tmp');
    try {
      const fd = fs.openSync(temp, 'wx', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      replaceSnapshot(temp, this.filePath);
      try { const dir = fs.openSync(this.directory, 'r'); try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); } } catch { /* Some platforms do not support directory fsync. */ }
    } catch { try { fs.unlinkSync(temp); } catch {} throw fail('E_TASK_WRITE', '无法保存任务，请检查目录权限和磁盘空间'); }
  }

  check() { if (this.closed) throw fail('E_TASK_CLOSED', '任务存储已关闭'); }
  event(task, data = this.data, evidence) {
    const at = new Date().toISOString();
    task.seq = ++data.seq; task.updatedAt = at;
    const detail = {};
    if (evidence && typeof evidence === 'object') {
      if(typeof evidence.diagnostic==='string'&&evidence.diagnostic.length<=4000) detail.diagnostic=evidence.diagnostic
        .replace(/-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]* )?PRIVATE KEY-----|$)/gi,'[已隐藏]')
        .replace(/(--(?:[A-Za-z0-9_-]*?(?:password|pwd|token|secret|api[_-]?key))\s+)(?:"[^"]*"|'[^']*'|[^\s]+)/gi,'$1[已隐藏]').replace(/\bBearer\s+[^\s"']+/gi,'[已隐藏]')
        .replace(/(["'](?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|secret|store[_-]?(?:password|pwd)|key[_-]?(?:password|pwd)|password)["']\s*:\s*)(["'])(?:\\.|(?!\2)[\s\S])*?\2/gi,'$1$2[已隐藏]$2')
        .replace(/\b((?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|secret|store[_-]?(?:password|pwd)|key[_-]?(?:password|pwd)|password)\s*[:=]\s*)[^\s&;,"'<>]+/gi,'$1[已隐藏]')
        .replace(/https?:\/\/[^\s"']+/gi,'[URL]').replace(/\/(?:home|root|tmp|opt|var)\/[^\s"']+/g,'[路径]').slice(-1000);
      if(typeof evidence.diagnostic==='string'&&(evidence.diagnostic.length>1000||evidence.diagnostic.startsWith('[前文已截断]')))detail.diagnosticTruncated=true;
      if (Number.isSafeInteger(evidence.fileCount) && evidence.fileCount >= 0 && evidence.fileCount <= 1000) detail.fileCount = evidence.fileCount;
      if (Number.isSafeInteger(evidence.attempt) && evidence.attempt >= 1 && evidence.attempt <= 10) detail.attempt = evidence.attempt;
      if (Number.isSafeInteger(evidence.artifactBytes) && evidence.artifactBytes >= 0) detail.artifactBytes = evidence.artifactBytes;
      if (typeof evidence.errorCode === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(evidence.errorCode)) detail.errorCode = evidence.errorCode;
      if (Array.isArray(evidence.sourceFiles)) detail.files = evidence.sourceFiles.filter(item =>
        item && typeof item.path === 'string' && /^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json|entry\/src\/main\/resources\/rawfile\/launcher_design\.json)$/.test(item.path)).slice(0,32).map(item => item.path);
      if (evidence.fileChanges && typeof evidence.fileChanges === 'object') {
        const changes={};
        for (const kind of ['added','modified','removed']) if (Array.isArray(evidence.fileChanges[kind]))
          changes[kind]=evidence.fileChanges[kind].filter(value=>typeof value==='string' &&
            /^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json|entry\/src\/main\/resources\/rawfile\/launcher_design\.json)$/.test(value)).slice(0,32);
        if (Object.keys(changes).length) detail.changes=changes;
      }
    }
    task.events.push({ seq: task.seq, state: task.state, stage: task.stage, at, ...(Object.keys(detail).length ? { detail } : {}) });
  }
  latestSucceededVersion(task, bundleName) {
    return this.data.tasks.reduce((highest, other) => {
      if (other.ownerId !== task.ownerId || other.deviceId !== task.deviceId || other.state !== 'succeeded') return highest;
      for (const identity of [other.artifact, other.result]) {
        if (identity?.bundleName === bundleName && Number.isSafeInteger(identity.versionCode) &&
            identity.versionCode > highest) highest = identity.versionCode;
      }
      return highest;
    }, 0);
  }
  superseded(task) {
    const a = task?.artifact;
    return !!(a && typeof a.bundleName === 'string' && Number.isSafeInteger(a.versionCode) &&
      this.latestSucceededVersion(task, a.bundleName) > a.versionCode);
  }
  canImprove(task) { return canImprove(task) && !this.superseded(task); }
  isResumable(task) { return isResumable(task) && !this.superseded(task); }
  assertExternalAdmission({ownerId,deviceId,appId}, excludeTaskId) {
    this.check();
    const physical=devices.current()||deviceId;
    const related=this.data.tasks.filter(t=>['external_install','workspace_install'].includes(t.kind) && t.ownerId===ownerId && t.deviceId===deviceId && (t.originDeviceId||t.deviceId)===physical && t.appId===appId && t.taskId!==excludeTaskId);
    if (related.some(t=>['running','failed','interrupted'].includes(t.state) && t.artifact?.installationPossible===true))
      throw fail('E_EXTERNAL_INSTALL_UNCERTAIN','该应用的上次安装状态未确认，请先核查设备。');
    if (related.some(t=>['queued','running','waiting_download'].includes(t.state)))
      throw fail('E_EXTERNAL_INSTALL_BUSY','该应用已有进行中的安装任务，请查看任务状态。');
  }
  assertRunnable(task) {
    this.check();
    if (['external_install','workspace_install'].includes(task.kind)) {
      const uncertain=this.data.tasks.some(t=>t.taskId!==task.taskId && ['external_install','workspace_install'].includes(t.kind) && t.ownerId===task.ownerId && t.deviceId===task.deviceId && (t.originDeviceId||t.deviceId)===(task.originDeviceId||task.deviceId) && t.appId===task.appId && ['running','failed','interrupted'].includes(t.state) && t.artifact?.installationPossible===true);
      if (uncertain) throw fail('E_EXTERNAL_INSTALL_UNCERTAIN','该应用的上次安装状态未确认，请先核查设备。');
    }
    if (task.kind === 'improve' && task.stage !== 'resume_queued') {
      const base = this.get(task.baseTaskId, task.ownerId, task.deviceId);
      if (!canImprove(base)) throw fail('E_IMPROVE_BASE', '成功版本的可信源码基线不可用。');
      if (this.superseded(base)) throw fail('E_IMPROVE_BASE_STALE', '该应用已有更新的成功版本，请从最新版本继续修改。');
    }
    if (task.stage === 'resume_queued') {
      if (this.superseded(task)) throw fail('E_RESUME_SUPERSEDED', '该应用已有更新的成功版本，旧交付已停止。');
    }
  }
  create({ ownerId, deviceId, requestId, text, kind = 'create', baseTaskId, appId, sessionId, sourceRef, selection, attachments } = {}, receiptFor) {
    const originDeviceId=devices.current(),clientRequestId=requestId;if(originDeviceId&&originDeviceId!==deviceId)requestId=devices.requestId(requestId);
    this.check();
    if (!validId(ownerId) || !validId(deviceId) || !validId(requestId)) throw fail('E_TASK_ID', '任务身份或请求标识无效');
    if (typeof text !== 'string' || !text.trim() || !validState(kind) || (appId !== undefined && !validId(appId)) || (sessionId !== undefined && !validId(sessionId))) throw fail('E_TASK_INPUT', '任务内容或类型无效');
    if (['create','improve','external_install','workspace_install'].includes(kind) && (!validId(appId) || sessionId !== undefined)) throw fail('E_TASK_INPUT', '应用任务必须明确应用身份且不能关联会话。');
    if (kind === 'chat' && !validId(sessionId)) throw fail('E_TASK_INPUT', '聊天任务必须指定会话。');
    if ((kind === 'external_install' && (!validSourceRef(sourceRef) || !validId(appId))) || (sourceRef !== undefined && (kind!=='external_install'&&!(kind==='workspace_install'&&baseTaskId)||!validSourceRef(sourceRef)))) throw fail('E_TASK_INPUT', '固定源码引用无效。');
    if (attachments !== undefined && (kind !== 'chat' || !Array.isArray(attachments) || attachments.length > 3 || attachments.some(a=>!a || !/^[a-f0-9]{32}$/.test(a.id||'') || !['image/png','image/jpeg','image/webp'].includes(a.mimeType) || !Number.isSafeInteger(a.bytes) || a.bytes<1 || a.bytes>2097152 || !/^[a-f0-9]{64}$/.test(a.sha256||'')))) throw fail('E_TASK_INPUT','附件无效。');
    const previous = this.data.tasks.find(t => t.ownerId === ownerId && t.deviceId === deviceId && t.requestId === requestId);
    if (previous) {
      if (previous.kind !== kind || previous.appId !== appId || previous.sessionId !== sessionId || previous.text !== text || previous.baseTaskId !== baseTaskId || JSON.stringify(previous.sourceRef) !== JSON.stringify(sourceRef) || JSON.stringify(previous.attachments || []) !== JSON.stringify(attachments || [])) throw fail('E_TASK_REQUEST_CONFLICT', '请求标识已用于其他任务。');
      return { task: copy(previous), created: false };
    }
    if (kind === 'improve') {
      if (!validId(baseTaskId)) throw fail('E_IMPROVE_BASE', '请先选择可核验的成功版本。');
      const base = this.data.tasks.find(t => t.taskId === baseTaskId && t.ownerId === ownerId && t.deviceId === deviceId);
      if (!canImprove(base)) {
        throw fail('E_IMPROVE_BASE', '未找到可核验的成功版本，请先创建应用。');
      }
      if (this.superseded(base)) throw fail('E_IMPROVE_BASE_STALE', '该应用已有更新的成功版本，请从最新版本继续修改。');
      if (appId !== undefined && appId !== base.artifact.appId) throw fail('E_IMPROVE_BASE', '修改请求的应用身份与成功版本不一致。');
      if (appId === undefined) appId = base.artifact.appId;
    } else if (baseTaskId !== undefined && kind!=='workspace_install') throw fail('E_TASK_INPUT', '任务参数无效。');
    if(kind==='workspace_install'&&baseTaskId!==undefined){const base=this.get(baseTaskId,ownerId,deviceId);if(base.appId!==appId||!base.artifact||JSON.stringify(base.sourceRef)!==JSON.stringify(sourceRef))throw fail('E_PACKAGE_TASK','安装基线无效。');}
    const next = copy(this.data), at = new Date().toISOString();
    if(originDeviceId&&originDeviceId!==deviceId)next.version=2;
    const task = { taskId: crypto.randomUUID(), ownerId, deviceId, requestId, text, kind, state: 'queued', stage: 'queued', createdAt: at, updatedAt: at, seq: 0, events: [] };
    if(originDeviceId){task.originDeviceId=originDeviceId;task.clientRequestId=clientRequestId;}
    if (attachments?.length) task.attachments=copy(attachments);
    if (kind === 'improve'||kind==='workspace_install'&&baseTaskId!==undefined) task.baseTaskId = baseTaskId;
    if (sourceRef) task.sourceRef = copy(sourceRef);
    if (appId !== undefined) task.appId = appId;
    if (sessionId !== undefined) task.sessionId = sessionId;
    if (selection !== undefined) {
      if (kind!=='chat' || !selection || !/^[A-Za-z0-9_-]{1,48}$/.test(selection.profileId||'') || !/^[A-Za-z0-9_-]{1,48}$/.test(selection.toolId||'') || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(selection.model||'') || !/^[a-f0-9]{64}$/.test(selection.snapshotSha256||'')) throw fail('E_TASK_INPUT','执行配置无效。');
      task.selection=copy(selection);
    }
    this.event(task, next); next.tasks.push(task);
    if (receiptFor !== undefined) {
      const parent=next.tasks.find(t=>t.taskId===receiptFor && t.ownerId===ownerId && t.deviceId===deviceId);
      if (!parent || parent.kind!=='chat' || parent.state!=='running' || !['create','improve'].includes(kind) ||
          parent.result?.operations?.length) throw fail('E_TASK_REQUEST_CONFLICT','聊天操作状态无效。');
      parent.result={...(parent.result||{}),operations:[{taskId:task.taskId,appId,kind}]};
      this.event(parent,next);
    }
    this.save(next); this.data = next;
    return { task: copy(task), created: true };
  }
  transition(taskId, patch, evidence) {
    this.check();
    const next = copy(this.data), task = next.tasks.find(t => t.taskId === taskId);
    if (!task) throw fail('E_TASK_NOT_FOUND', '任务不存在或无权访问');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length || Object.keys(patch).some(k => !fields.has(k) || patch[k] === undefined) || (patch.state !== undefined && !validState(patch.state)) || (patch.stage !== undefined && !validState(patch.stage))) throw fail('E_TASK_INPUT', '任务状态更新无效');
    try { Object.assign(task, copy(patch)); JSON.stringify(task); } catch { throw fail('E_TASK_INPUT', '任务状态更新无效'); }
    this.event(task, next, evidence); this.save(next); this.data = next;
    return copy(task);
  }
  cancelQueued(taskId, ownerId, deviceId) {
    this.check();
    const task=this.get(taskId,ownerId,deviceId);
    if (task.state === 'cancelled') return task;
    if (task.state === 'running') throw fail('E_CANCEL_RUNNING', '任务已开始执行，无法安全取消。');
    if (!['queued','waiting_configuration'].includes(task.state)) throw fail('E_CANCEL_STATE', '任务当前不能取消。');
    return this.transition(taskId,{ state:'cancelled', stage:'cancelled' });
  }
  requestResume(taskId, ownerId, deviceId) {
    this.check();
    const current = this.get(taskId, ownerId, deviceId);
    if((current.originDeviceId||current.deviceId)!==(devices.current()||deviceId))throw fail('E_INSTALL_DEVICE','请在本机重新发起安装。');
    if (current.state === 'queued' || current.state === 'running') return current;
    if (current.state === 'waiting_configuration' && ['create','improve'].includes(current.kind) &&
        current.stage === 'waiting_configuration' && !current.workspace && !current.artifact) {
      this.assertRunnable(current);
      return this.transition(taskId, { state:'queued', stage:'queued', error:null });
    }
    if (!(['failed','interrupted','waiting_download'].includes(current.state)&&['create','improve'].includes(current.kind)||(current.state==='waiting_download'||current.state==='failed'&&current.error?.code==='E_DEVICE_HASH'&&current.artifact?.deliveryMode==='https')&&['external_install','workspace_install'].includes(current.kind))) {
      throw fail('E_TASK_NOT_RESUMABLE', '该任务当前不能恢复，请检查任务状态。');
    }
    if (!isResumable(current)) {
      throw fail('E_RESUME_UNCERTAIN', '无法证明安装尚未开始，请检查设备状态后重新发起。');
    }
    if (this.superseded(current)) throw fail('E_RESUME_SUPERSEDED', '该应用已有更新的成功版本，旧交付已停止。');
    return this.transition(taskId, { state: 'queued', stage: 'resume_queued', error: null });
  }
  get(taskId, ownerId, deviceId) {
    this.check();
    const task = this.data.tasks.find(t => t.taskId === taskId && t.ownerId === ownerId && t.deviceId === deviceId);
    if (!task) throw fail('E_TASK_NOT_FOUND', '任务不存在或无权访问');
    return copy(task);
  }
  findRequest(ownerId, deviceId, requestId) {
    if(devices.current()&&devices.current()!==deviceId)requestId=devices.requestId(requestId);
    this.check();
    if (!validId(ownerId) || !validId(deviceId) || !validId(requestId)) throw fail('E_TASK_INPUT', '任务查询参数无效');
    const task = this.data.tasks.find(t => t.ownerId === ownerId && t.deviceId === deviceId &&
      t.requestId === requestId);
    return task ? copy(task) : null;
  }
  list(ownerId, deviceId, afterSeq = 0) {
    this.check();
    if (!validId(ownerId) || !validId(deviceId) || !Number.isSafeInteger(afterSeq) || afterSeq < 0) throw fail('E_TASK_INPUT', '任务查询参数无效');
    return copy(this.data.tasks.filter(t => t.ownerId === ownerId && t.deviceId === deviceId && t.seq > afterSeq));
  }
  listForSync(ownerId, deviceId, afterSeq = 0) {
    this.check();
    if (!validId(ownerId) || !validId(deviceId) || !Number.isSafeInteger(afterSeq) || afterSeq < 0) throw fail('E_TASK_INPUT', '任务查询参数无效');
    return this.data.tasks.filter(t => t.ownerId === ownerId && t.deviceId === deviceId && t.seq > afterSeq)
      .map(t => ({ taskId:t.taskId, ownerId:t.ownerId, deviceId:t.deviceId, requestId:t.requestId,
        ...(t.originDeviceId?{originDeviceId:t.originDeviceId,clientRequestId:t.clientRequestId}:{}),
        text:t.text, kind:t.kind, ...(t.sourceRef ? {sourceRef:copy(t.sourceRef)} : {}), seq:t.seq, state:t.state, stage:t.stage,
        ...(projectedAppId(t) === undefined ? {} : {appId:projectedAppId(t)}),
        ...(t.sessionId === undefined ? {} : {sessionId:t.sessionId}),
        deliveryResumable:this.isResumable(t), canImprove:this.canImprove(t),
        ...(t.artifact && typeof t.artifact.bundleName === 'string' && /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(t.artifact.bundleName) &&
          Number.isSafeInteger(t.artifact.versionCode) && t.artifact.versionCode > 0 &&
          typeof t.artifact.versionName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t.artifact.versionName)
          ? { bundleName:t.artifact.bundleName, versionCode:t.artifact.versionCode, versionName:t.artifact.versionName } : {}),
        ...(t.result === undefined ? {} : {result:copy(t.result)}),
        ...(t.error === undefined ? {} : {error:copy(t.error)}) }));
  }
  pending() { this.check(); return copy(this.data.tasks.filter(t => t.state === 'queued')); }
  release() {
    try { const lock = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')); if (lock.token === this.lockToken) fs.unlinkSync(this.lockPath); } catch {}
    this.lockToken = null;
  }
  close() { if (!this.closed) { this.release(); this.closed = true; } }
}
module.exports = { TaskStore, isResumable, canImprove, projectedAppId, validSourceRef };


