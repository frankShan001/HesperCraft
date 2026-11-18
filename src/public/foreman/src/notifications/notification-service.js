'use strict';

const path = require('node:path');
const { PushSender } = require('./push-sender');
const { NotificationOutbox } = require('./notification-outbox');
const { readPrivateJson, writePrivateJson } = require('./private-state-file');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TOKEN = /^[\x21-\x7e]{40,512}$/;
const MAX_REGISTRATIONS = 128;

function id(value) { return typeof value === 'string' && ID.test(value); }
function fail(code) { return Object.assign(new Error(code), { code }); }

function scope(actor, request) {
  if (!actor || !id(actor.ownerId) || !id(actor.deviceId)) throw fail('E_PUSH_SCOPE');
  if ((request?.ownerId !== undefined && request.ownerId !== actor.ownerId) ||
      (request?.deviceId !== undefined && request.deviceId !== actor.deviceId)) throw fail('E_PUSH_SCOPE');
  return { ownerId: actor.ownerId, deviceId: actor.deviceId };
}

function notificationForTask(task) {
  if (!task || !id(task.taskId) || !Number.isSafeInteger(task.seq) || task.seq < 1) return null;
  let kind;
  if (task.state === 'succeeded') kind = task.kind === 'chat' ? 'chat_reply' : 'task_succeeded';
  else if (task.kind === 'chat' && task.state === 'failed') kind = 'chat_failed';
  else if (task.kind === 'chat' && task.state === 'interrupted') kind = 'chat_interrupted';
  else if (task.kind === 'chat' && task.state === 'cancelled') kind = 'chat_cancelled';
  else if (task.kind !== 'chat' && task.state === 'waiting_configuration') kind =
    ['E_DEVICE_OFFLINE','E_DEVICE_IDENTITY'].includes(task.error?.code) ? 'task_device_waiting' : 'task_action_required';
  else if (task.kind !== 'chat' && task.state === 'running' && task.artifactReady === true) kind = 'artifact_ready';
  else if (task.kind !== 'chat' && task.state === 'failed' && task.error?.code === 'E_DEVICE_OFFLINE') kind = 'task_device_waiting';
  else if (task.state === 'failed') kind = task.deliveryResumable === true ||
    ['E_AUTH_REQUIRED', 'E_AUTH_STATUS', 'E_AUTH_UNKNOWN', 'E_NODE_AUTH_REQUIRED'].includes(task.error?.code) ?
    'task_action_required' : 'task_failed';
  else if (task.state === 'interrupted') kind = 'task_interrupted';
  else if (task.state === 'cancelled') kind = 'task_cancelled';
  else return null;
  if (task.kind === 'chat' && !id(task.sessionId)) return null;
  // Keep sessionId internally for the deleted-session delivery guard.
  const target = { kind:'task', taskId:task.taskId,
    ...(task.kind==='chat'?{sessionId:task.sessionId}:{}) };
  return { id: 'task:' + task.seq, kind, target };
}

class NotificationService {
  constructor({ directory, configPath, sender, clock = () => Date.now(), isHidden, getTasks,
    getTaskSequence } = {}) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw fail('E_PUSH_DIRECTORY');
    this.directory = directory;
    this.registryPath = path.join(directory, 'token-registry.json');
    this.sender = sender || new PushSender({ configPath });
    this.clock = clock;
    this.registry = null;
    this.registryWriteUncertain = false;
    this.divergenceNeedsPersist = false;
    this.queue = Promise.resolve();
    this.reconcileQueue = Promise.resolve();
    this.workerTickPromise = null;
    this.timer = null;
    this.lastWorkerCode = 'PUSH_IDLE';
    this.isHidden = typeof isHidden === 'function' ? isHidden : null;
    this.getTasks = typeof getTasks === 'function' ? getTasks : null;
    this.getTaskSequence = typeof getTaskSequence === 'function' ? getTaskSequence : null;
    this.outbox = new NotificationOutbox({ filePath: path.join(directory, 'notification-outbox.json'),
      sender: { send: async item => {
        if(this.authorizeDevice)try{await this.authorizeDevice(item.deviceId);}catch(error){return ['E_AUTH_REVOKED','E_DEVICE_NOT_FOUND'].includes(error.code)?{disposition:'permanent',code:'E_PUSH_DEVICE_REVOKED'}:{disposition:'blocked',code:'E_PUSH_DEVICE_CHECK'};}
        if (item.kind.startsWith('chat_') && this.isHidden) {
          try {
            if (this.isHidden({ kind: 'chat', ownerId: item.ownerId, deviceId: this.workspaceDeviceId||item.deviceId,
              sessionId: item.target.sessionId, seq: Number(item.id.slice(5)) }))
              return { disposition: 'permanent', code: 'E_PUSH_SESSION_DELETED' };
          } catch { return { disposition: 'blocked', code: 'E_PUSH_SESSION_CHECK' }; }
        }
        const current = await this.withRegistry(async () => {
          const entry = this.registry.entries.find(value => value.ownerId === item.ownerId &&
            value.deviceId === item.deviceId);
          return entry && entry.enabled === true ? entry.token === item.token : null;
        });
        if (current === null) return { disposition: 'permanent', code: 'E_PUSH_TOKEN_REVOKED' };
        if (!current) return { disposition: 'blocked', code: 'E_PUSH_TOKEN_ROTATION_PENDING' };
        const continuity = await this.checkContinuity();
        let target=item.target;
        if (target.kind==='app' && id(target.taskId)) target={kind:'task',taskId:target.taskId};
        if (target.kind==='session' && item.id.startsWith('task:') && this.getTasks) {
          // Older persisted chat notifications only contain a session. Resolve
          // the exact durable event sequence, never guess the latest task.
          try {
            const seq=Number(item.id.slice(5)),matches=(await this.getTasks()).filter(t=>
              t.ownerId===item.ownerId && t.deviceId===item.deviceId && t.kind==='chat' &&
              t.sessionId===target.sessionId && Array.isArray(t.events) && t.events.some(e=>e.seq===seq));
            if(matches.length===1 && id(matches[0].taskId))target={kind:'task',taskId:matches[0].taskId,sessionId:target.sessionId};
          } catch { /* Keep the historical session destination if it cannot be resolved. */ }
        }
        return continuity.ok ? this.sender.send({...item,target}) :
          { disposition: 'blocked', code: continuity.code };
      } }, clock });
  }

  withRegistry(work) {
    const result = this.queue.then(async () => { await this.loadRegistry(); return work(); });
    this.queue = result.catch(() => {});
    return result;
  }

  async loadRegistry() {
    if (this.registry) return;
    const data = await readPrivateJson(this.registryPath, 2000000, 'E_PUSH_REGISTRY_READ');
    if (data === undefined) {
      this.registry = { version: 4, diverged: false, entries: [] };
      return;
    }
    if (![1, 2, 3, 4].includes(data?.version) ||
        (data.version === 4 && typeof data.diverged !== 'boolean') ||
        !Array.isArray(data.entries) || data.entries.length > MAX_REGISTRATIONS ||
        !data.entries.every(entry => id(entry.ownerId) && id(entry.deviceId) &&
          typeof entry.token === 'string' && TOKEN.test(entry.token) && entry.enabled === true &&
          Number.isSafeInteger(entry.updatedAt) && entry.updatedAt >= 0 &&
          (data.version === 1 || (Number.isSafeInteger(entry.firstRegisteredAt) &&
            entry.firstRegisteredAt >= 0 && Number.isSafeInteger(entry.reconciledThroughSeq) &&
            entry.reconciledThroughSeq >= 0)) &&
          (data.version < 3 || entry.firstRegisteredSeq === null ||
            (Number.isSafeInteger(entry.firstRegisteredSeq) && entry.firstRegisteredSeq >= 0))) ||
        new Set(data.entries.map(entry => `${entry.ownerId}\0${entry.deviceId}`)).size !== data.entries.length)
      throw fail('E_PUSH_REGISTRY_READ');
    if (data.version === 1) {
      for (const entry of data.entries) {
        entry.firstRegisteredAt = entry.updatedAt;
        entry.reconciledThroughSeq = 0;
      }
    }
    if (data.version < 3) {
      for (const entry of data.entries) entry.firstRegisteredSeq = null;
    }
    if (data.version < 4) { data.version = 4; data.diverged = false; }
    this.registry = data;
  }

  /** The current TaskStore global sequence is read after durable markers, never from a prior task list. */
  async checkContinuity() {
    if (this.registryWriteUncertain)
      return { ok: false, code: this.registry?.diverged ? 'E_PUSH_STATE_DIVERGED' : 'E_PUSH_REGISTRY_WRITE' };
    if (this.outbox.writeUncertain) return { ok: false, code: 'E_PUSH_OUTBOX_WRITE' };
    try {
      const latched = await this.withRegistry(async () => {
        if (!this.registry.diverged) return false;
        if (this.divergenceNeedsPersist) {
          try { await this.saveRegistry(); this.divergenceNeedsPersist = false; }
          catch { /* Keep the in-process latch and retry on the next check. */ }
        }
        return true;
      });
      if (latched) return { ok: false, code: 'E_PUSH_STATE_DIVERGED' };
    } catch { return { ok: false, code: 'E_PUSH_REGISTRY_READ' }; }
    if (!this.getTaskSequence) return { ok: true, code: 'PUSH_CONTINUITY_UNCHECKED' };
    let outboxHigh;
    try { outboxHigh = await this.outbox.continuityHighWater(); }
    catch (error) { return { ok: false, code: error?.code === 'E_PUSH_OUTBOX_WRITE' ?
      'E_PUSH_OUTBOX_WRITE' : 'E_PUSH_OUTBOX_READ' }; }
    try {
      return await this.withRegistry(async () => {
        if (this.registry.diverged) return { ok: false, code: 'E_PUSH_STATE_DIVERGED' };
        const registryHigh = this.registry.entries.reduce((highest, entry) =>
          Math.max(highest, entry.reconciledThroughSeq, entry.firstRegisteredSeq || 0), 0);
        let current;
        try { current = this.getTaskSequence(); }
        catch { return { ok: false, code: 'E_PUSH_TASK_SNAPSHOT' }; }
        if (!Number.isSafeInteger(current) || current < 0)
          return { ok: false, code: 'E_PUSH_TASK_SNAPSHOT' };
        if (current >= Math.max(outboxHigh, registryHigh))
          return { ok: true, code: 'PUSH_CONTINUITY_OK' };
        this.registry.diverged = true;
        this.divergenceNeedsPersist = true;
        try { await this.saveRegistry(); this.divergenceNeedsPersist = false; }
        catch { /* A failed latch write still blocks this process; the next check retries. */ }
        this.lastWorkerCode = 'E_PUSH_STATE_DIVERGED';
        return { ok: false, code: 'E_PUSH_STATE_DIVERGED' };
      });
    } catch { return { ok: false, code: 'E_PUSH_REGISTRY_READ' }; }
  }

  async saveRegistry() {
    if (this.registryWriteUncertain) throw fail('E_PUSH_REGISTRY_WRITE');
    try { await writePrivateJson(this.registryPath, this.registry, 2000000, 'E_PUSH_REGISTRY_WRITE'); }
    catch (error) {
      if (error.committed) this.registryWriteUncertain = true;
      throw error;
    }
  }

  async status(actor) {
    const key = scope(actor);
    const continuity = await this.checkContinuity();
    const tokenStored = await this.withRegistry(() => this.registry.entries.some(value =>
      value.ownerId === key.ownerId && value.deviceId === key.deviceId));
    const sender = await this.sender.status();
    const queue = await this.outbox.statusForScope(key.ownerId, key.deviceId);
    return { tokenStored, canAttemptRemotePush: tokenStored && sender.ready === true && continuity.ok,
      code: continuity.ok ? (tokenStored ? sender.code : 'E_PUSH_TOKEN_NOT_REGISTERED') :
        continuity.code, ...queue };
  }

  async registeredScopes() {
    return this.withRegistry(() => this.registry.entries.map(value =>
      ({ ownerId: value.ownerId, deviceId: value.deviceId })));
  }

  async handle(request, actor) {
    const key = scope(actor, request);
    if (!request || !['notifications.register', 'notifications.unregister', 'notifications.status'].includes(request.op) ||
        !request.args || typeof request.args !== 'object' || Array.isArray(request.args) ||
        Object.keys(request.args).some(name => !['pushToken', 'enabled'].includes(name)))
      throw fail('E_PUSH_REQUEST');
    if (request.op === 'notifications.status') {
      if (Object.keys(request.args).length) throw fail('E_PUSH_REQUEST');
      return this.status(key);
    }
    if (request.op === 'notifications.unregister') {
      if (Object.keys(request.args).length) throw fail('E_PUSH_REQUEST');
      await this.withRegistry(async () => {
        const before = this.registry.entries.length;
        const previous = structuredClone(this.registry);
        this.registry.entries = this.registry.entries.filter(value =>
          value.ownerId !== key.ownerId || value.deviceId !== key.deviceId);
        if (this.registry.entries.length !== before) {
          try { await this.saveRegistry(); }
          catch (error) { this.registry = error.committed ? null : previous; throw error; }
        }
      });
      await this.outbox.removeScope(key.ownerId, key.deviceId);
      return this.status(key);
    }
    if (Object.keys(request.args).sort().join(',') !== 'enabled,pushToken' ||
        request.args.enabled !== true || typeof request.args.pushToken !== 'string' ||
        !TOKEN.test(request.args.pushToken)) throw fail('E_PUSH_TOKEN_FORMAT');
    const continuity = await this.checkContinuity();
    if (!continuity.ok) throw fail(continuity.code);
    let firstRegisteredSeq = null;
    const alreadyRegistered = await this.withRegistry(() => this.registry.entries.some(value =>
      value.ownerId === key.ownerId && value.deviceId === key.deviceId));
    if (!alreadyRegistered && this.getTasks) {
      let tasks;
      try { tasks = await this.getTasks(); }
      catch { throw fail('E_PUSH_TASK_SNAPSHOT'); }
      if (!Array.isArray(tasks) || tasks.length > 20000 ||
          !tasks.every(task => task && id(task.ownerId) && id(task.deviceId) &&
            Number.isSafeInteger(task.seq) && task.seq > 0)) throw fail('E_PUSH_TASK_SNAPSHOT');
      firstRegisteredSeq = tasks.filter(task => task.ownerId === key.ownerId && (task.originDeviceId||task.deviceId) === key.deviceId)
        .reduce((highest, task) => Math.max(highest, task.seq), 0);
    }
    await this.withRegistry(async () => {
      const prior = this.registry.entries.find(value => value.ownerId === key.ownerId &&
        value.deviceId === key.deviceId);
      if (prior?.token === request.args.pushToken) return;
      if (!prior && this.registry.entries.length >= MAX_REGISTRATIONS) throw fail('E_PUSH_REGISTRY_FULL');
      const previous = structuredClone(this.registry);
      if (prior) { prior.token = request.args.pushToken; prior.updatedAt = this.clock(); }
      else this.registry.entries.push({ ownerId: key.ownerId, deviceId: key.deviceId,
        token: request.args.pushToken, enabled: true, updatedAt: this.clock(),
        firstRegisteredAt: this.clock(), firstRegisteredSeq,
        reconciledThroughSeq: firstRegisteredSeq ?? 0 });
      try { await this.saveRegistry(); }
      catch (error) {
        this.registry = error.committed ? null : previous;
        throw fail('E_PUSH_REGISTRY_WRITE');
      }
    });
    await this.outbox.replaceTokenForScope(key.ownerId, key.deviceId, request.args.pushToken);
    return this.status(key);
  }

  async queueTask(task) {
    if (!task || !id(task.ownerId) || !id(task.deviceId)) return { accepted: false, code: 'E_PUSH_SCOPE' };
    const event = notificationForTask(task);
    if (!event) return { accepted: false, code: 'PUSH_TASK_IGNORED' };
    if (task.kind === 'chat' && this.isHidden) {
      try { if (this.isHidden(task)) return { accepted: false, code: 'PUSH_TASK_IGNORED' }; }
      catch { return { accepted: false, code: 'E_PUSH_SESSION_CHECK' }; }
    }
    if(task.originDeviceId)task={...task,deviceId:task.originDeviceId};
    const continuity = await this.checkContinuity();
    if (!continuity.ok) return { accepted: false, code: continuity.code };
    try {
      const registration = await this.withRegistry(async () => this.registry.entries.find(value =>
        value.ownerId === task.ownerId && value.deviceId === task.deviceId));
      if (!registration) return { accepted: false, code: 'E_PUSH_TOKEN_NOT_REGISTERED' };
      if (task.seq <= registration.reconciledThroughSeq) return { accepted: false, code: 'PUSH_DUPLICATE' };
      return await this.outbox.enqueue({ ...event, ownerId: task.ownerId, deviceId: task.deviceId,
        token: registration.token });
    } catch { return { accepted: false, code: 'E_PUSH_QUEUE' }; }
  }

  /** Recover the durable-task -> outbox gap without replaying history before first registration. */
  reconcile(tasks, options = {}) {
    const result = this.reconcileQueue.then(() => this.reconcileNow(tasks, options));
    this.reconcileQueue = result.catch(() => {});
    return result;
  }

  async reconcileNow(tasks, { isHidden } = {}) {
    if (!Array.isArray(tasks) || tasks.length > 20000) return { scanned: 0, queued: 0, code: 'E_PUSH_RECONCILE_INPUT' };
    const continuity = await this.checkContinuity();
    if (!continuity.ok) return { scanned: 0, queued: 0, code: continuity.code };
    if (typeof isHidden === 'function') this.isHidden = isHidden;
    let queued = 0;
    let scanned = 0;
    let failure = null;
    const registrations = await this.withRegistry(() => structuredClone(this.registry.entries));
    for (const registration of registrations) {
      const scoped = tasks.filter(task => task?.ownerId === registration.ownerId &&
        (task?.originDeviceId||task?.deviceId) === registration.deviceId && Number.isSafeInteger(task.seq) && task.seq > 0)
        .flatMap(task => {
          const artifact = task.artifact;
          const verifiedArtifact = artifact && artifact.checkpointVersion === 1 &&
            /^[a-f0-9]{64}$/.test(artifact.sha256 || '') && Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0;
          const prior = (task.events || []).filter(event => event.seq < task.seq &&
            (event.state === 'waiting_configuration' || (event.state === 'running' &&
              event.stage === 'transferring' && verifiedArtifact && event.detail?.artifactBytes === artifact.bytes)))
            .map(event => ({ ...task, seq: event.seq, state: event.state, stage: event.stage,
              updatedAt: event.at, error: event.detail?.errorCode ? { code: event.detail.errorCode } : undefined,
              artifactReady: event.stage === 'transferring' }));
          const last = (task.events || []).find(event => event.seq === task.seq);
          return [...prior, { ...task, artifactReady: task.state === 'running' && task.stage === 'transferring' &&
            !!verifiedArtifact && last?.detail?.artifactBytes === artifact.bytes }];
        }).sort((left, right) => left.seq - right.seq);
      let through = registration.reconciledThroughSeq;
      for (const task of scoped) {
        if (task.seq <= through) continue;
        scanned++;
        const updatedAt = Date.parse(task.updatedAt || '');
        const afterRegistration = registration.firstRegisteredSeq === null ?
          Number.isFinite(updatedAt) && updatedAt > registration.firstRegisteredAt :
          task.seq > registration.firstRegisteredSeq;
        if (afterRegistration &&
            notificationForTask(task)) {
          const result = await this.queueTask(task);
          if (result.accepted) queued++;
          else if (!['PUSH_DUPLICATE', 'PUSH_TASK_IGNORED'].includes(result.code)) {
            failure = result.code;
            break;
          }
        }
        through = task.seq;
      }
      if (through > registration.reconciledThroughSeq) await this.withRegistry(async () => {
        const current = this.registry.entries.find(value => value.ownerId === registration.ownerId &&
          value.deviceId === registration.deviceId && value.firstRegisteredAt === registration.firstRegisteredAt);
        if (!current || through <= current.reconciledThroughSeq) return;
        const previous = current.reconciledThroughSeq;
        current.reconciledThroughSeq = through;
        try { await this.saveRegistry(); }
        catch (error) {
          if (error.committed) this.registry = null;
          else current.reconciledThroughSeq = previous;
          throw fail('E_PUSH_REGISTRY_WRITE');
        }
      });
      if (failure) break;
    }
    return { scanned, queued, code: failure || 'PUSH_RECONCILED' };
  }

  async drain(limit = 10) {
    try {
      const continuity = await this.checkContinuity();
      if (!continuity.ok) {
        this.lastWorkerCode = continuity.code;
        return { processed: 0, code: continuity.code };
      }
      const result = await this.outbox.drain(limit);
      this.lastWorkerCode = result.code;
      return result;
    } catch {
      this.lastWorkerCode = 'E_PUSH_WORKER';
      return { processed: 0, code: this.lastWorkerCode };
    }
  }

  workerTick() {
    if (this.workerTickPromise) return Promise.resolve({ processed: 0, code: 'PUSH_WORKER_BUSY' });
    const run = async () => {
      if (this.getTasks) {
        let tasks;
        try { tasks = await this.getTasks(); }
        catch {
          this.lastWorkerCode = 'E_PUSH_TASK_SNAPSHOT';
          return { processed: 0, code: this.lastWorkerCode };
        }
        let reconciled;
        try { reconciled = await this.reconcile(tasks); }
        catch {
          this.lastWorkerCode = 'E_PUSH_RECONCILE';
          return { processed: 0, code: this.lastWorkerCode };
        }
        if (!['PUSH_RECONCILED', 'E_PUSH_OUTBOX_FULL'].includes(reconciled.code)) {
          this.lastWorkerCode = reconciled.code;
          return { processed: 0, code: this.lastWorkerCode };
        }
      }
      return this.drain(10);
    };
    const result = run().catch(() => {
      this.lastWorkerCode = 'E_PUSH_WORKER';
      return { processed: 0, code: this.lastWorkerCode };
    });
    this.workerTickPromise = result;
    void result.finally(() => { if (this.workerTickPromise === result) this.workerTickPromise = null; });
    return result;
  }

  start(intervalMs = 30000) {
    if (this.timer) return;
    const interval = Math.max(5000, Math.min(300000, intervalMs));
    this.timer = setInterval(() => { void this.workerTick(); }, interval);
    this.timer.unref?.();
    void this.workerTick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  workerStatus() { return { code: this.lastWorkerCode, running: !!this.timer }; }
}

function createNotificationService(options) { return new NotificationService(options); }

module.exports = { createNotificationService, NotificationService, notificationForTask };
