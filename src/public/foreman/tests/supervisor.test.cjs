'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');
const { createSupervisor, DEFAULT_POLICY, requestStop, readSafeStatus } = require('../src/supervisor');

class FakeClock {
  constructor() { this.wall = 1760000000000; this.mono = 0; this.nextId = 1; this.timers = new Map(); }
  now = () => this.wall;
  monotonic = () => this.mono;
  setTimeout = (callback, delay) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.mono + delay, callback });
    return id;
  };
  clearTimeout = id => this.timers.delete(id);
  advance(ms) {
    const end = this.mono + ms;
    while (true) {
      let selected;
      for (const [id, timer] of this.timers) {
        if (timer.at <= end && (!selected || timer.at < selected.timer.at)) selected = { id, timer };
      }
      if (!selected) break;
      this.wall += selected.timer.at - this.mono;
      this.mono = selected.timer.at;
      this.timers.delete(selected.id);
      selected.timer.callback();
    }
    this.wall += end - this.mono;
    this.mono = end;
  }
}

class FakeChild extends EventEmitter {
  constructor(pid) {
    super(); this.pid = pid; this.killed = false; this.exitCode = null; this.signalCode = null;
    this.stdout = new EventEmitter(); this.stderr = new EventEmitter(); this.closed = false;
  }
  exit(code, signal = null) {
    if (this.closed) return;
    this.closed = true; this.exitCode = code; this.signalCode = signal;
    this.emit('close', code, signal);
  }
  kill(signal) {
    this.killed = true;
    if (signal === 'SIGTERM') this.exit(null, signal);
    return true;
  }
}

function tempRuntime(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-supervisor-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function mockWindowsRename(t, handler) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const rename = fs.renameSync;
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  fs.renameSync = (source, target) => handler(source, target, rename);
  t.after(() => {
    fs.renameSync = rename;
    Object.defineProperty(process, 'platform', platform);
  });
}

function fakeOptions(runtimeDir, clock, children, policy = {}) {
  return {
    runtimeDir, now: clock.now, monotonic: clock.monotonic,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    controlPollMs: 10,
    isPidAlive: () => true,
    spawnWorker: () => {
      const child = new FakeChild(45000 + children.length);
      children.push(child); return child;
    },
    policy: { ...DEFAULT_POLICY, retryDelaysMs: [10, 20, 30], ...policy },
  };
}

test('starts one worker, writes a minimal atomic status, and normal exit is not restarted', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  assert.equal(children.length, 1);
  const lock = JSON.parse(fs.readFileSync(supervisor.lockPath, 'utf8'));
  assert.match(lock.token, /^[a-f0-9]{64}$/);
  const status = JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8'));
  assert.equal(status.state, 'running');
  assert.equal(status.workerPid, children[0].pid);
  assert.deepEqual(Object.keys(status).sort(), [
    'code', 'controllerPid', 'exitCode', 'lastErrorCode', 'lastStartedAt', 'nextRestartAt',
    'restartCount', 'startedAt', 'state', 'updatedAt', 'uptimeMs', 'workerPid',
  ].sort());
  assert.equal(JSON.stringify(status).includes(lock.token), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(supervisor.statusPath).mode & 0o777, 0o600);

  children[0].exit(0);
  const final = await supervisor.completion;
  assert.equal(final.state, 'stopped');
  assert.equal(children.length, 1);
  assert.equal(fs.existsSync(supervisor.lockPath), false);
  assert.equal(JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8')).lastErrorCode, null);
});

test('refreshes process uptime every 30 seconds without claiming RPC health', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  const initial = JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8'));
  const originalRename = fs.renameSync;
  let statusWrites = 0;
  fs.renameSync = (source, target) => {
    if (target === supervisor.statusPath) statusWrites++;
    return originalRename(source, target);
  };
  t.after(() => { fs.renameSync = originalRename; });
  clock.advance(29999);
  const before = JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8'));
  assert.equal(before.updatedAt, initial.updatedAt);
  assert.equal(statusWrites, 0, 'control polls do not write status before the heartbeat interval');
  clock.advance(1);
  const refreshed = JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8'));
  assert.equal(refreshed.uptimeMs, 30000);
  assert.notEqual(refreshed.updatedAt, initial.updatedAt);
  assert.equal(statusWrites, 1);
  clock.advance(29999);
  assert.equal(statusWrites, 1, 'no extra status write before the next interval');
  children[0].exit(0);
  await supervisor.completion;
  assert.equal(clock.timers.size, 0, 'stopped supervisor leaves no control poll timer');
  const afterStopWrites = statusWrites;
  clock.advance(60000);
  assert.equal(statusWrites, afterStopWrites);
});

test('status replacement retries short Windows file sharing locks and keeps worker running', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  const original = fs.readFileSync(supervisor.statusPath, 'utf8');
  let denied = 0;
  mockWindowsRename(t, (source, target, rename) => {
    if (target === supervisor.statusPath && denied < 2) {
      denied++;
      throw Object.assign(new Error('simulated temporary file lock'), { code: 'EBUSY' });
    }
    return rename(source, target);
  });
  clock.advance(30000);
  assert.equal(denied, 2);
  assert.equal(supervisor.getStatus().state, 'running');
  const refreshed = JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8'));
  assert.equal(refreshed.uptimeMs, 30000);
  assert.notEqual(fs.readFileSync(supervisor.statusPath, 'utf8'), original);
  children[0].exit(0);
  await supervisor.completion;
});

test('permanent heartbeat status replacement failure preserves old file and stops safely', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  const original = fs.readFileSync(supervisor.statusPath, 'utf8');
  mockWindowsRename(t, (source, target, rename) => {
    if (target === supervisor.statusPath) {
      throw Object.assign(new Error('simulated permanent file lock'), { code: 'EACCES' });
    }
    return rename(source, target);
  });
  clock.advance(30000);
  const final = await supervisor.completion;
  assert.equal(final.state, 'permanent_failure');
  assert.equal(final.code, 'E_SUPERVISOR_STATE');
  assert.equal(fs.readFileSync(supervisor.statusPath, 'utf8'), original);
  assert.equal(fs.existsSync(supervisor.lockPath), false);
  assert.equal(children[0].killed, true);
});

test('stop does not unlink a lock that no longer carries its own token', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  fs.writeFileSync(supervisor.lockPath, JSON.stringify({ pid: process.pid, token: 'f'.repeat(64) }));
  children[0].exit(0);
  await supervisor.completion;
  assert.equal(fs.existsSync(supervisor.lockPath), true);
  assert.equal(JSON.parse(fs.readFileSync(supervisor.lockPath, 'utf8')).token, 'f'.repeat(64));
});

test('applies bounded exponential retries and stops after the rolling restart budget', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children, {
    restartWindowMs: 10000, maxRestarts: 2, stableWindowMs: 10000, retryDelaysMs: [10, 20],
  })).start();

  children[0].exit(23);
  assert.equal(supervisor.getStatus().state, 'backoff');
  assert.equal(supervisor.getStatus().restartCount, 1);
  clock.advance(10); assert.equal(children.length, 2);
  children[1].exit(23);
  assert.equal(supervisor.getStatus().restartCount, 2);
  clock.advance(20); assert.equal(children.length, 3);
  children[2].exit(23);

  const final = await supervisor.completion;
  assert.equal(final.state, 'restart_budget_exhausted');
  assert.equal(final.code, 'E_RESTART_BUDGET');
  assert.equal(final.restartCount, 2, 'restart count is scheduled retries, not crashes beyond the budget');
  assert.equal(final.lastErrorCode, 'E_WORKER_EXIT');
  assert.equal(children.length, 3, 'budget exhaustion does not spawn another worker');
  assert.equal(fs.existsSync(supervisor.lockPath), false);
});

test('a stable worker resets the retry budget and stop only signals its own worker', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children, {
    restartWindowMs: 10000, maxRestarts: 1, stableWindowMs: 1000, retryDelaysMs: [10],
  })).start();
  children[0].exit(1); clock.advance(10); assert.equal(children.length, 2);
  clock.advance(1000); children[1].exit(1);
  assert.equal(supervisor.getStatus().state, 'backoff');
  assert.equal(supervisor.getStatus().restartCount, 1);
  clock.advance(10); assert.equal(children.length, 3);
  await supervisor.stop();
  assert.equal(children[2].killed, true);
  assert.equal(children.length, 3);
  assert.equal(supervisor.getStatus().state, 'stopped');
  assert.equal(fs.existsSync(supervisor.lockPath), false);
});

test('fixed permanent TLS/config codes stop the worker without restart and ignore raw text', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  children[0].stderr.emit('data', Buffer.from('private diagnostic text E_TLS_PIN\n'));
  assert.equal(supervisor.getStatus().state, 'running', 'embedded codes in raw messages are ignored');
  children[0].stderr.emit('data', Buffer.from('E_TLS_PIN\n'));
  const final = await supervisor.completion;
  assert.equal(final.state, 'permanent_failure');
  assert.equal(final.code, 'E_TLS_PIN');
  assert.equal(children.length, 1);
  const saved = JSON.parse(fs.readFileSync(supervisor.statusPath, 'utf8'));
  assert.equal(saved.lastErrorCode, 'E_TLS_PIN');
  assert.equal(JSON.stringify(saved).includes('private diagnostic'), false);

  const configRuntime = tempRuntime(t), configClock = new FakeClock(), configChildren = [];
  const configSupervisor = createSupervisor(fakeOptions(configRuntime, configClock, configChildren)).start();
  configChildren[0].stderr.emit('data', Buffer.from('E_CONFIG_PAIRING\n'));
  const configFinal = await configSupervisor.completion;
  assert.equal(configFinal.state, 'permanent_failure');
  assert.equal(configFinal.lastErrorCode, 'E_CONFIG_PAIRING');
  assert.equal(configChildren.length, 1);
});

test('records only exact known transient diagnostic codes and never raw stderr', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  children[0].stderr.emit('data', Buffer.from('credential-secret E_SYNC_TIMEOUT details\n'));
  assert.equal(supervisor.getStatus().lastErrorCode, null);
  children[0].stderr.emit('data', Buffer.from('E_TLS_CONNECTION\n'));
  assert.equal(supervisor.getStatus().lastErrorCode, 'E_TLS_CONNECTION');
  const raw = fs.readFileSync(supervisor.statusPath, 'utf8');
  assert.equal(raw.includes('credential-secret'), false);
  assert.equal(supervisor.getStatus().state, 'running');
  children[0].exit(7);
  assert.equal(supervisor.getStatus().lastErrorCode, 'E_TLS_CONNECTION');
  assert.equal(supervisor.getStatus().state, 'backoff');
  await supervisor.stop();
  assert.equal(supervisor.getStatus().lastErrorCode, 'E_TLS_CONNECTION');
});

test('stale locks require a dead PID and recovery door; malformed locks are preserved', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const lockPath = path.join(runtime, 'supervisor.lock');
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 987654321, token: 'a'.repeat(64) }));
  const supervisor = createSupervisor({ ...fakeOptions(runtime, clock, children), isPidAlive: () => false }).start();
  const active = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert.notEqual(active.token, 'a'.repeat(64));
  assert.equal(fs.existsSync(lockPath + '.recovery'), false);
  await supervisor.stop();

  const malformedRuntime = tempRuntime(t);
  const malformedLock = path.join(malformedRuntime, 'supervisor.lock');
  fs.writeFileSync(malformedLock, 'unknown lock state');
  let spawned = false;
  const invalid = createSupervisor({ ...fakeOptions(malformedRuntime, clock, []), spawnWorker: () => { spawned = true; } });
  assert.throws(() => invalid.start(), error => error.code === 'E_SUPERVISOR_LOCK_INVALID');
  assert.equal(spawned, false);
  assert.equal(fs.readFileSync(malformedLock, 'utf8'), 'unknown lock state');

  const liveRuntime = tempRuntime(t), liveLock = path.join(liveRuntime, 'supervisor.lock');
  const liveRecord = JSON.stringify({ pid: process.pid, token: 'c'.repeat(64) });
  fs.writeFileSync(liveLock, liveRecord);
  let liveSpawned = false;
  const live = createSupervisor({ ...fakeOptions(liveRuntime, clock, []), spawnWorker: () => { liveSpawned = true; } });
  assert.throws(() => live.start(), error => error.code === 'E_SUPERVISOR_LOCK_BUSY');
  assert.equal(liveSpawned, false);
  assert.equal(fs.readFileSync(liveLock, 'utf8'), liveRecord);

  const recoveryRuntime = tempRuntime(t), recoveryLock = path.join(recoveryRuntime, 'supervisor.lock');
  const recoveryDoor = recoveryLock + '.recovery';
  const staleRecord = JSON.stringify({ pid: 987654322, token: 'd'.repeat(64) });
  fs.writeFileSync(recoveryLock, staleRecord); fs.writeFileSync(recoveryDoor, 'unknown recovery state');
  const guarded = createSupervisor({ ...fakeOptions(recoveryRuntime, clock, []), isPidAlive: () => false });
  assert.throws(() => guarded.start(), error => error.code === 'E_SUPERVISOR_RECOVERY_BUSY');
  assert.equal(fs.readFileSync(recoveryLock, 'utf8'), staleRecord);
  assert.equal(fs.readFileSync(recoveryDoor, 'utf8'), 'unknown recovery state');
});

test('a real local crashing child is restarted and stop reaps only that child', async t => {
  const runtime = tempRuntime(t), countFile = path.join(runtime, 'starts.txt');
  let child;
  const fixture = path.join(__dirname, 'fixtures/supervisor-crash-worker.cjs');
  const supervisor = createSupervisor({ runtimeDir: runtime, policy: {
    ...DEFAULT_POLICY, retryDelaysMs: [25], stableWindowMs: 10000,
  }, spawnWorker: () => {
    child = spawn(process.execPath, [fixture], {
      env: { ...process.env, SUPERVISOR_FIXTURE_COUNT: countFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return child;
  } }).start();
  t.after(async () => { if (!supervisor.getStatus().state.includes('stopped')) await supervisor.stop(); });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (fs.existsSync(countFile) && Number(fs.readFileSync(countFile, 'utf8')) >= 2) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(Number(fs.readFileSync(countFile, 'utf8')), 2);
  const workerPid = supervisor.getStatus().workerPid;
  assert.ok(Number.isSafeInteger(workerPid));
  const final = await supervisor.stop();
  assert.equal(final.state, 'stopped');
  assert.equal(fs.existsSync(supervisor.lockPath), false);
  if (process.platform !== 'win32') assert.throws(() => process.kill(workerPid, 0), error => error.code === 'ESRCH');
});

test('the production entry stops permanently on a local missing pairing profile', async t => {
  const runtime = tempRuntime(t);
  const missingProfile = path.join(runtime, 'missing-pairing-profile.json');
  const entry = path.join(__dirname, '../src/supervisor.js');
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, FACTORY_RUNTIME_DIR: runtime, FACTORY_PAIRING_FILE: missingProfile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const result = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  assert.equal(result.code, 1);
  assert.equal(output.includes('E_CONFIG_PAIRING'), false, 'worker diagnostics are not forwarded to supervisor output');
  const status = JSON.parse(fs.readFileSync(path.join(runtime, 'status.json'), 'utf8'));
  assert.equal(status.state, 'permanent_failure');
  assert.equal(status.code, 'E_CONFIG_PAIRING');
  assert.equal(status.restartCount, 0);
  assert.equal(fs.existsSync(path.join(runtime, 'supervisor.lock')), false);
});

test('matching control request stops only this controller worker; stale tokens are ignored', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  const lock = JSON.parse(fs.readFileSync(supervisor.lockPath, 'utf8'));
  const request = { command: 'stop', controllerPid: lock.pid, lockToken: 'f'.repeat(64) };
  fs.writeFileSync(supervisor.controlPath, JSON.stringify(request));
  clock.advance(10);
  assert.equal(children[0].killed, false);
  assert.equal(fs.existsSync(supervisor.controlPath), false, 'a stale request is discarded');

  const status = readSafeStatus(runtime);
  assert.equal(status.controllerAlive, true);
  assert.equal(status.workerAlive, false, 'fake worker PID does not prove a live process');
  assert.equal(JSON.stringify(status).includes(lock.token), false);
  assert.deepEqual(requestStop(runtime), { status: 'stop_requested' });
  clock.advance(10);
  const final = await supervisor.completion;
  assert.equal(final.state, 'stopped');
  assert.equal(children[0].killed, true);
  assert.equal(fs.existsSync(supervisor.lockPath), false);
  assert.equal(fs.existsSync(supervisor.controlPath), false);
});

test('stop control atomic write retries temporary Windows file sharing locks', async t => {
  const runtime = tempRuntime(t), clock = new FakeClock(), children = [];
  const supervisor = createSupervisor(fakeOptions(runtime, clock, children)).start();
  let denied = 0;
  mockWindowsRename(t, (source, target, rename) => {
    if (target === supervisor.controlPath && denied < 2) {
      denied++;
      throw Object.assign(new Error('simulated temporary file lock'), { code: 'EPERM' });
    }
    return rename(source, target);
  });
  assert.deepEqual(requestStop(runtime), { status: 'stop_requested' });
  assert.equal(denied, 2);
  clock.advance(10);
  assert.equal((await supervisor.completion).state, 'stopped');
  assert.equal(fs.existsSync(supervisor.controlPath), false);
});

test('CLI --stop shuts down a real controller and its own worker without external termination', async t => {
  const runtime = tempRuntime(t);
  const controller = spawn(process.execPath, [path.join(__dirname, 'fixtures/supervisor-controller.cjs')], {
    env: { ...process.env, FACTORY_RUNTIME_DIR: runtime }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (controller.exitCode === null) controller.kill('SIGKILL'); });
  const deadline = Date.now() + 5000;
  let status;
  while (Date.now() < deadline) {
    try { status = JSON.parse(fs.readFileSync(path.join(runtime, 'status.json'), 'utf8')); }
    catch {}
    if (status && status.state === 'running' && Number.isSafeInteger(status.workerPid)) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(status?.state, 'running');
  const workerPid = status.workerPid;
  const lockToken = JSON.parse(fs.readFileSync(path.join(runtime, 'supervisor.lock'), 'utf8')).token;
  const statusCli = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../src/supervisor.js'), '--status'], {
      env: { ...process.env, FACTORY_RUNTIME_DIR: runtime }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
  assert.equal(statusCli.code, 0);
  assert.equal(JSON.parse(statusCli.stdout).controllerAlive, true);
  assert.equal(JSON.parse(statusCli.stdout).workerAlive, true);
  assert.equal(statusCli.stdout.includes(lockToken), false);
  const stopCli = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../src/supervisor.js'), '--stop'], {
      env: { ...process.env, FACTORY_RUNTIME_DIR: runtime }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
  assert.equal(stopCli.code, 0);
  assert.deepEqual(JSON.parse(stopCli.stdout), { status: 'stop_requested' });
  assert.equal(stopCli.stdout.includes(lockToken), false);
  const controllerExit = await new Promise((resolve, reject) => {
    controller.once('error', reject);
    controller.once('close', (code, signal) => resolve({ code, signal }));
  });
  assert.equal(controllerExit.code, 0);
  assert.equal(fs.existsSync(path.join(runtime, 'supervisor.lock')), false);
  if (process.platform !== 'win32') assert.throws(() => process.kill(workerPid, 0), error => error.code === 'ESRCH');
});
