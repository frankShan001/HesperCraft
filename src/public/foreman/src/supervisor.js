'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { workspaceRoot } = require('./config');

const PERMANENT_CODES = new Set([
  'E_CONFIG_PAIRING', 'E_CONFIG_LLM', 'E_CONFIG_PROVIDER', 'E_CONFIG_PIPELINE',
  'E_TLS_PIN', 'E_TLS_VERIFY', 'E_AUTH', 'E_AUTH_PROTOCOL', 'E_AUTH_IDENTITY',
  'E_AUTH_INVALID', 'E_AUTH_REQUIRED', 'E_AUTH_ROLE', 'E_AUTH_REVOKED', 'E_AUTH_STATE',
  'E_AUTH_STORE', 'E_TASK_WRITE', 'E_TASK_DIRECTORY', 'E_TASK_CORRUPT', 'E_TASK_LOCKED',
  'E_VERSION_LOCKED', 'E_VERSION_LEDGER',
]);
const TRANSIENT_DIAGNOSTIC_CODES = new Set([
  'E_TLS_CONNECT', 'E_TLS_CONNECTION', 'E_SYNC_TIMEOUT', 'E_SYNC_BACKPRESSURE',
  'E_SYNC_FAILED', 'E_DEVICE_OFFLINE', 'E_TASK_INTERRUPTED',
]);
const DEFAULT_POLICY = Object.freeze({
  restartWindowMs: 10 * 60 * 1000,
  maxRestarts: 5,
  stableWindowMs: 5 * 60 * 1000,
  retryDelaysMs: Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]),
  stopGraceMs: 5000,
});
const CODE_LINE = /^E_[A-Z0-9_]{1,60}$/;
const MAX_STDERR_LINE = 96;
const CONTROL_FILE = 'supervisor.control.json';
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80];

function codedError(code) { return Object.assign(new Error(code), { code }); }

function replaceAtomic(temp, target) {
  let waitedMs = 0;
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(temp, target); return; }
    catch (error) {
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) ||
          delay === undefined || waitedMs + delay > 150) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      waitedMs += delay;
    }
  }
}

function readSafeJson(file, maxBytes, code) {
  let info;
  try { info = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw codedError(code); }
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw codedError(code);
  try { return { value: JSON.parse(fs.readFileSync(file, 'utf8')), info }; }
  catch { throw codedError(code); }
}

function isProcessAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

function writePrivateAtomic(directory, file, value) {
  const temporary = path.join(directory, `.control-${crypto.randomBytes(12).toString('hex')}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(value) + '\n', 'utf8');
    fs.fsyncSync(descriptor); fs.closeSync(descriptor); descriptor = undefined;
    if (process.platform !== 'win32') fs.chmodSync(temporary, 0o600);
    replaceAtomic(temporary, file);
  } catch (error) {
    if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} }
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

function readControlRecord(directory) {
  const record = readSafeJson(path.join(directory, CONTROL_FILE), 1024, 'E_SUPERVISOR_CONTROL_INVALID');
  if (!record) return null;
  const value = record.value;
  if (!value || value.command !== 'stop' || !Number.isSafeInteger(value.controllerPid) || value.controllerPid < 1 ||
      typeof value.lockToken !== 'string' || !/^[a-f0-9]{64}$/.test(value.lockToken)) {
    throw codedError('E_SUPERVISOR_CONTROL_INVALID');
  }
  return { value, info: record.info };
}

function unlinkControlIfUnchanged(directory, snapshot) {
  if (!snapshot) return;
  const file = path.join(directory, CONTROL_FILE);
  try {
    const current = readControlRecord(directory);
    if (current && current.info.dev === snapshot.info.dev && current.info.ino === snapshot.info.ino &&
        current.value.controllerPid === snapshot.value.controllerPid &&
        current.value.lockToken === snapshot.value.lockToken) fs.unlinkSync(file);
  } catch {}
}

function requestStop(runtimeValue) {
  const directory = privateRuntimeDir(runtimeValue);
  const lockFile = path.join(directory, 'supervisor.lock');
  let lock;
  try { lock = readLock(lockFile).value; }
  catch (error) { if (error.code === 'ENOENT') throw codedError('E_SUPERVISOR_NOT_RUNNING'); throw error; }
  if (!isProcessAlive(lock.pid)) throw codedError('E_SUPERVISOR_NOT_RUNNING');
  writePrivateAtomic(directory, path.join(directory, CONTROL_FILE), {
    command: 'stop', controllerPid: lock.pid, lockToken: lock.token, requestedAt: new Date().toISOString(),
  });
  return { status: 'stop_requested' };
}

function readSafeStatus(runtimeValue) {
  const directory = privateRuntimeDir(runtimeValue);
  const lockFile = path.join(directory, 'supervisor.lock');
  const statusFile = path.join(directory, 'status.json');
  let lock = null;
  try { lock = readLock(lockFile).value; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const record = readSafeJson(statusFile, 4096, 'E_SUPERVISOR_STATUS_INVALID');
  const allowed = ['controllerPid', 'workerPid', 'state', 'restartCount', 'startedAt', 'updatedAt',
    'lastStartedAt', 'nextRestartAt', 'uptimeMs', 'exitCode', 'code', 'lastErrorCode'];
  let status = null;
  if (record) {
    if (!record.value || typeof record.value !== 'object' || Array.isArray(record.value)) throw codedError('E_SUPERVISOR_STATUS_INVALID');
    status = Object.fromEntries(allowed.filter(key => Object.hasOwn(record.value, key)).map(key => [key, record.value[key]]));
    const validPid = value => value === null || (Number.isSafeInteger(value) && value > 0);
    const validDate = value => value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
    const validCode = value => value === null || (typeof value === 'string' && CODE_LINE.test(value));
    if (!validPid(status.controllerPid) || !validPid(status.workerPid) ||
        typeof status.state !== 'string' || !/^[a-z_]{1,40}$/.test(status.state) ||
        !Number.isSafeInteger(status.restartCount) || status.restartCount < 0 ||
        !validDate(status.startedAt) || !validDate(status.updatedAt) ||
        !validDate(status.lastStartedAt) || !validDate(status.nextRestartAt) ||
        !Number.isSafeInteger(status.uptimeMs) || status.uptimeMs < 0 ||
        !(status.exitCode === null || Number.isSafeInteger(status.exitCode)) ||
        !validCode(status.code) || !validCode(status.lastErrorCode)) throw codedError('E_SUPERVISOR_STATUS_INVALID');
  }
  const controllerPid = lock ? lock.pid : (status && Number.isSafeInteger(status.controllerPid) ? status.controllerPid : null);
  const workerPid = status && Number.isSafeInteger(status.workerPid) ? status.workerPid : null;
  return {
    supervisor: status,
    controllerAlive: controllerPid === null ? false : isProcessAlive(controllerPid),
    workerAlive: workerPid === null ? false : isProcessAlive(workerPid),
  };
}

function privateRuntimeDir(value) {
  const requested = value || process.env.FACTORY_RUNTIME_DIR || path.join(workspaceRoot, 'local/runtime/foreman');
  const directory = path.resolve(requested);
  if ([directory, ...parentPaths(directory)].some(item => {
    try { return fs.lstatSync(item).isSymbolicLink(); } catch { return false; }
  })) {
    throw Object.assign(new Error('E_SUPERVISOR_RUNTIME'), { code: 'E_SUPERVISOR_RUNTIME' });
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw Object.assign(new Error('E_SUPERVISOR_RUNTIME'), { code: 'E_SUPERVISOR_RUNTIME' });
  }
  if (process.platform !== 'win32') fs.chmodSync(directory, 0o700);
  return directory;
}

function parentPaths(value) {
  const parents = [];
  let current = path.dirname(value);
  while (current !== path.dirname(current)) { parents.push(current); current = path.dirname(current); }
  parents.push(current);
  return parents;
}

function readLock(file) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) {
    throw Object.assign(new Error('E_SUPERVISOR_LOCK_INVALID'), { code: 'E_SUPERVISOR_LOCK_INVALID' });
  }
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw Object.assign(new Error('E_SUPERVISOR_LOCK_INVALID'), { code: 'E_SUPERVISOR_LOCK_INVALID' }); }
  if (!Number.isSafeInteger(value.pid) || value.pid < 1 || typeof value.token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.token)) {
    throw Object.assign(new Error('E_SUPERVISOR_LOCK_INVALID'), { code: 'E_SUPERVISOR_LOCK_INVALID' });
  }
  return { value, identity: `${info.dev}:${info.ino}:${value.pid}:${value.token}` };
}

function createSupervisor(options = {}) {
  const runtimeDir = privateRuntimeDir(options.runtimeDir);
  const lockPath = path.join(runtimeDir, 'supervisor.lock');
  const recoveryPath = lockPath + '.recovery';
  const statusPath = path.join(runtimeDir, 'status.json');
  const controlPath = path.join(runtimeDir, CONTROL_FILE);
  const pid = options.pid || process.pid;
  const spawnWorker = options.spawnWorker || (() => spawn(process.execPath,
    [path.join(__dirname, 'index.js')], { cwd: workspaceRoot, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
  const now = options.now || (() => Date.now());
  const monotonic = options.monotonic || (() => performance.now());
  const timerSet = options.setTimeout || setTimeout;
  const timerClear = options.clearTimeout || clearTimeout;
  const isPidAlive = options.isPidAlive || (candidate => {
    try { process.kill(candidate, 0); return true; }
    catch (error) { return error.code !== 'ESRCH'; }
  });
  const policy = { ...DEFAULT_POLICY, ...(options.policy || {}) };
  if (!Number.isSafeInteger(policy.restartWindowMs) || policy.restartWindowMs < 1000 ||
      !Number.isSafeInteger(policy.maxRestarts) || policy.maxRestarts < 1 || policy.maxRestarts > 20 ||
      !Number.isSafeInteger(policy.stableWindowMs) || policy.stableWindowMs < 1000 ||
      !Array.isArray(policy.retryDelaysMs) || !policy.retryDelaysMs.length ||
      policy.retryDelaysMs.some(delay => !Number.isSafeInteger(delay) || delay < 1 || delay > 30000) ||
      !Number.isSafeInteger(policy.stopGraceMs) || policy.stopGraceMs < 50 || policy.stopGraceMs > 30000) {
    throw Object.assign(new Error('E_SUPERVISOR_POLICY'), { code: 'E_SUPERVISOR_POLICY' });
  }

  const controlPollMs = options.controlPollMs === undefined ? 1000 : options.controlPollMs;
  if (!Number.isSafeInteger(controlPollMs) || controlPollMs < 10 || controlPollMs > 5000) {
    throw codedError('E_SUPERVISOR_POLICY');
  }
  let lockToken = null, child = null, retryTimer = null, killTimer = null, controlTimer = null;
  let stopping = false, finished = false, permanentCode = null, lastErrorCode = null, spawnErrorCode = null;
  let activeStartedAt = null, activeStartedMono = null, lastStartedAt = null, nextRestartAt = null;
  let stderrCode = null, stderrBuffer = '', stderrDiscardLine = false;
  let workerDiagnosticCode = null;
  let lastStatusRefreshMono = monotonic();
  const restartTimes = [];
  const startedAt = new Date(now()).toISOString();
  let resolveCompletion;
  const completion = new Promise(resolve => { resolveCompletion = resolve; });
  const state = {
    controllerPid: pid, workerPid: null, state: 'starting', restartCount: 0,
    startedAt, updatedAt: startedAt, lastStartedAt: null, nextRestartAt: null,
    uptimeMs: 0, exitCode: null, code: null, lastErrorCode: null,
  };

  function timestamp(value = now()) { return new Date(value).toISOString(); }

  function writeAtomic(file, value) {
    const temporary = path.join(runtimeDir, `.status-${crypto.randomBytes(12).toString('hex')}.tmp`);
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(value) + '\n', 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor); descriptor = undefined;
      if (process.platform !== 'win32') fs.chmodSync(temporary, 0o600);
      replaceAtomic(temporary, file);
      if (process.platform !== 'win32') {
        const directory = fs.openSync(runtimeDir, 'r');
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
      }
    } catch (error) {
      if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} }
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  function persist() {
    state.updatedAt = timestamp();
    state.workerPid = child && Number.isSafeInteger(child.pid) ? child.pid : null;
    if (activeStartedMono !== null) state.uptimeMs = Math.floor(Math.max(0, monotonic() - activeStartedMono));
    state.restartCount = restartTimes.length;
    state.lastStartedAt = lastStartedAt;
    state.nextRestartAt = nextRestartAt;
    state.lastErrorCode = lastErrorCode;
    try { writeAtomic(statusPath, state); return true; }
    catch {
      if (state.code !== 'E_SUPERVISOR_STATE') {
        state.code = 'E_SUPERVISOR_STATE'; lastErrorCode = 'E_SUPERVISOR_STATE'; permanentCode = 'E_SUPERVISOR_STATE';
        stopping = true;
        if (retryTimer) { timerClear(retryTimer); retryTimer = null; }
        if (child && !child.killed) terminateWorker(child);
        else finish('permanent_failure', 1, 'E_SUPERVISOR_STATE');
      }
      return false;
    }
  }

  function lockOwnsFile() {
    if (!lockToken) return false;
    try {
      const { value } = readLock(lockPath);
      return value.pid === pid && value.token === lockToken;
    } catch { return false; }
  }

  function releaseLock() {
    if (lockOwnsFile()) {
      try { fs.unlinkSync(lockPath); } catch {}
    }
    lockToken = null;
  }

  function scheduleControlPoll() {
    if (finished || stopping || controlTimer) return;
    controlTimer = timerSet(() => {
      controlTimer = null;
      if (finished || stopping) return;
      let request;
      try { request = readControlRecord(runtimeDir); }
      catch { request = null; }
      if (request) {
        const ownedRequest = request.value.controllerPid === pid && request.value.lockToken === lockToken;
        if (ownedRequest && lockOwnsFile()) {
          unlinkControlIfUnchanged(runtimeDir, request);
          stop();
          return;
        }
        if (!ownedRequest) unlinkControlIfUnchanged(runtimeDir, request);
      }
      const currentMono = monotonic();
      if (child && activeStartedMono !== null && currentMono - lastStatusRefreshMono >= 30000) {
        lastStatusRefreshMono = currentMono;
        persist();
      }
      scheduleControlPoll();
    }, controlPollMs);
  }

  function discardOwnedControlRequest() {
    try {
      const request = readControlRecord(runtimeDir);
      if (request && request.value.controllerPid === pid && request.value.lockToken === lockToken) {
        unlinkControlIfUnchanged(runtimeDir, request);
      }
    } catch {}
  }

  function claimRecoveryLock() {
    const token = crypto.randomBytes(32).toString('hex');
    let descriptor, created = false, inode = null;
    try {
      descriptor = fs.openSync(recoveryPath, 'wx', 0o600);
      created = true; inode = fs.fstatSync(descriptor);
      fs.writeFileSync(descriptor, JSON.stringify({ pid, token })); fs.fsyncSync(descriptor);
      fs.closeSync(descriptor); descriptor = undefined;
      return token;
    } catch (error) {
      if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} }
      if (error.code === 'EEXIST') throw Object.assign(new Error('E_SUPERVISOR_RECOVERY_BUSY'), { code: 'E_SUPERVISOR_RECOVERY_BUSY' });
      if (created) {
        try {
          const current = fs.lstatSync(recoveryPath);
          const value = JSON.parse(fs.readFileSync(recoveryPath, 'utf8'));
          if (current.isFile() && !current.isSymbolicLink() && current.dev === inode.dev &&
              current.ino === inode.ino && value.pid === pid && value.token === token) fs.unlinkSync(recoveryPath);
        } catch {}
      }
      throw Object.assign(new Error('E_SUPERVISOR_LOCK_INVALID'), { code: 'E_SUPERVISOR_LOCK_INVALID' });
    }
  }

  function releaseRecoveryLock(token) {
    try {
      const info = fs.lstatSync(recoveryPath);
      const record = JSON.parse(fs.readFileSync(recoveryPath, 'utf8'));
      if (info.isFile() && !info.isSymbolicLink() && record.pid === pid && record.token === token) fs.unlinkSync(recoveryPath);
    } catch {}
  }

  function reclaimDeadLock() {
    let old;
    try { old = readLock(lockPath); }
    catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (isPidAlive(old.value.pid)) {
      throw Object.assign(new Error('E_SUPERVISOR_LOCK_BUSY'), { code: 'E_SUPERVISOR_LOCK_BUSY' });
    }
    const recoveryToken = claimRecoveryLock();
    try {
      const current = readLock(lockPath);
      if (current.identity !== old.identity || isPidAlive(current.value.pid)) {
        throw Object.assign(new Error('E_SUPERVISOR_LOCK_BUSY'), { code: 'E_SUPERVISOR_LOCK_BUSY' });
      }
      fs.unlinkSync(lockPath);
    } finally { releaseRecoveryLock(recoveryToken); }
  }

  function createLock(token) {
    const record = JSON.stringify({ pid, token });
    let descriptor, inode = null, created = false;
    try {
      descriptor = fs.openSync(lockPath, 'wx', 0o600); created = true; inode = fs.fstatSync(descriptor);
      try { fs.writeFileSync(descriptor, record); fs.fsyncSync(descriptor); }
      finally { fs.closeSync(descriptor); }
      lockToken = token;
      return true;
    } catch (error) {
      if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} }
      if (error.code === 'EEXIST') return false;
      if (created) {
        try {
          const current = fs.lstatSync(lockPath);
          const value = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
          if (current.isFile() && !current.isSymbolicLink() && current.dev === inode.dev &&
              current.ino === inode.ino && value.pid === pid && value.token === token) fs.unlinkSync(lockPath);
        } catch {}
      }
      throw Object.assign(new Error('E_SUPERVISOR_LOCK_WRITE'), { code: 'E_SUPERVISOR_LOCK_WRITE' });
    }
  }

  function acquireLock() {
    const token = crypto.randomBytes(32).toString('hex');
    if (createLock(token)) return;
    reclaimDeadLock();
    if (!createLock(token)) throw Object.assign(new Error('E_SUPERVISOR_LOCK_BUSY'), { code: 'E_SUPERVISOR_LOCK_BUSY' });
  }

  function parseWorkerStderr(chunk) {
    for (const character of chunk.toString('utf8')) {
      if (character === '\n') {
        const line = stderrBuffer.endsWith('\r') ? stderrBuffer.slice(0, -1) : stderrBuffer;
        if (!stderrDiscardLine && CODE_LINE.test(line)) {
          if (PERMANENT_CODES.has(line)) {
            stderrCode = line; permanentCode = line; lastErrorCode = line;
            state.state = 'permanent_failure'; state.code = line; persist();
            if (child && !child.killed) terminateWorker(child);
          } else if (TRANSIENT_DIAGNOSTIC_CODES.has(line) && lastErrorCode !== line) {
            workerDiagnosticCode = line;
            lastErrorCode = line;
            persist();
          } else if (TRANSIENT_DIAGNOSTIC_CODES.has(line)) {
            workerDiagnosticCode = line;
          }
        }
        stderrBuffer = ''; stderrDiscardLine = false;
      } else if (!stderrDiscardLine) {
        if (stderrBuffer.length >= MAX_STDERR_LINE) { stderrBuffer = ''; stderrDiscardLine = true; }
        else stderrBuffer += character;
      }
    }
  }

  function terminateWorker(target) {
    if (!target || (target.exitCode !== null && target.exitCode !== undefined) ||
        (target.signalCode !== null && target.signalCode !== undefined)) return;
    if (!killTimer) killTimer = timerSet(() => {
      killTimer = null;
      if (target.exitCode === null && target.signalCode === null) {
        try { target.kill('SIGKILL'); } catch {}
      }
    }, policy.stopGraceMs);
    if (!target.killed) { try { target.kill('SIGTERM'); } catch {} }
  }

  function finish(finalState, exitCode, code = null) {
    if (finished) return;
    finished = true; stopping = true;
    if (retryTimer) { timerClear(retryTimer); retryTimer = null; }
    if (killTimer) { timerClear(killTimer); killTimer = null; }
    if (controlTimer) { timerClear(controlTimer); controlTimer = null; }
    discardOwnedControlRequest();
    child = null; activeStartedAt = null; activeStartedMono = null; nextRestartAt = null;
    state.state = finalState; state.workerPid = null; state.exitCode = exitCode;
    state.code = code || stderrCode || lastErrorCode;
    persist(); releaseLock();
    resolveCompletion(state);
  }

  function onWorkerClosed(code, signal) {
    child = null;
    if (killTimer) { timerClear(killTimer); killTimer = null; }
    if (stopping) { finish(permanentCode ? 'permanent_failure' : 'stopped', permanentCode ? 1 : 0, permanentCode); return; }
    const uptimeMs = activeStartedMono === null ? 0 : Math.max(0, monotonic() - activeStartedMono);
    state.uptimeMs = Math.floor(uptimeMs);
    activeStartedAt = null; activeStartedMono = null;
    if (uptimeMs >= policy.stableWindowMs) restartTimes.length = 0;
    if (permanentCode || (stderrCode && PERMANENT_CODES.has(stderrCode))) {
      permanentCode = permanentCode || stderrCode;
      lastErrorCode = permanentCode;
      finish('permanent_failure', code === 0 ? 1 : code, permanentCode); return;
    }
    if (code === 0 && !signal) { finish('stopped', 0, null); return; }
    lastErrorCode = workerDiagnosticCode || spawnErrorCode || (code === null ? 'E_WORKER_SIGNAL' : 'E_WORKER_EXIT');
    spawnErrorCode = null;
    const atWall = now(), atMono = monotonic();
    while (restartTimes.length && atMono - restartTimes[0] > policy.restartWindowMs) restartTimes.shift();
    if (restartTimes.length >= policy.maxRestarts) {
      finish('restart_budget_exhausted', 1, 'E_RESTART_BUDGET'); return;
    }
    restartTimes.push(atMono);
    const delay = policy.retryDelaysMs[Math.min(restartTimes.length - 1, policy.retryDelaysMs.length - 1)];
    nextRestartAt = timestamp(atWall + delay);
    state.state = 'backoff'; state.exitCode = code; state.code = lastErrorCode;
    if (!persist() || finished) return;
    retryTimer = timerSet(() => {
      retryTimer = null; nextRestartAt = null;
      if (!stopping) spawnNext();
    }, delay);
  }

  function spawnNext() {
    if (stopping || finished) return;
    let spawned;
    try { spawned = spawnWorker(); }
    catch { spawnErrorCode = 'E_WORKER_SPAWN'; onWorkerClosed(-1, null); return; }
    child = spawned; stderrCode = null; workerDiagnosticCode = null; stderrBuffer = ''; stderrDiscardLine = false;
    activeStartedAt = timestamp(); activeStartedMono = monotonic();
    lastStatusRefreshMono = activeStartedMono;
    lastStartedAt = activeStartedAt;
    state.state = 'running'; state.code = null; state.exitCode = null; state.uptimeMs = 0;
    if (spawned.stdout && typeof spawned.stdout.on === 'function') spawned.stdout.on('data', () => {});
    if (spawned.stderr && typeof spawned.stderr.on === 'function') spawned.stderr.on('data', parseWorkerStderr);
    spawned.once('close', onWorkerClosed);
    spawned.once('error', () => { spawnErrorCode = 'E_WORKER_SPAWN'; lastErrorCode = spawnErrorCode; });
    persist();
  }

  function start() {
    if (lockToken || child || finished) throw Object.assign(new Error('E_SUPERVISOR_STATE'), { code: 'E_SUPERVISOR_STATE' });
    acquireLock();
    state.state = 'starting';
    try {
      if (!persist()) throw Object.assign(new Error('E_SUPERVISOR_STATE'), { code: 'E_SUPERVISOR_STATE' });
      scheduleControlPoll();
      spawnNext();
    }
    catch (error) { releaseLock(); throw error; }
    return api;
  }

  function stop() {
    if (finished) return completion;
    stopping = true; state.state = 'stopping'; nextRestartAt = null;
    if (retryTimer) { timerClear(retryTimer); retryTimer = null; }
    persist();
    if (child) terminateWorker(child); else finish('stopped', 0, null);
    return completion;
  }

  const api = { start, stop, completion, statusPath, lockPath, controlPath, getStatus: () => ({ ...state }) };
  return api;
}

function startSupervisor(options) { return createSupervisor(options).start(); }

function main(argv = process.argv.slice(2)) {
  try {
    if (argv.length === 1 && argv[0] === '--stop') {
      console.log(JSON.stringify(requestStop()));
      return 0;
    }
    if (argv.length === 1 && argv[0] === '--status') {
      console.log(JSON.stringify(readSafeStatus()));
      return 0;
    }
    if (argv.length) throw codedError('E_SUPERVISOR_USAGE');
    const supervisor = startSupervisor();
    supervisor.completion.then(result => { process.exitCode = result.state === 'stopped' ? 0 : 1; });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { supervisor.stop(); });
    return 0;
  } catch (error) {
    const code = error && CODE_LINE.test(error.code || '') ? error.code : 'E_SUPERVISOR_START';
    console.error(code); process.exitCode = 1;
    return 1;
  }
}

if (require.main === module) main();

module.exports = { createSupervisor, startSupervisor, requestStop, readSafeStatus, main, DEFAULT_POLICY };
