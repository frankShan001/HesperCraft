'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createNotificationService, notificationForTask } = require('../src/notifications/notification-service');
const { TaskStore } = require('../src/tasks');

const actor = { ownerId: 'owner-1', deviceId: 'device-1' };
const token = 'X'.repeat(112);
const request = (op, args = {}) => ({ op, args });

test('chat terminal notices use chat kinds and open the exact task', () => {
  const base = { ...actor, taskId: 'chat-1', seq: 1, kind: 'chat', sessionId: 'session-1' };
  assert.deepEqual(notificationForTask({ ...base, state: 'failed' }),
    { id: 'task:1', kind: 'chat_failed', target: { kind: 'task', taskId:'chat-1', sessionId: 'session-1' } });
  assert.equal(notificationForTask({ ...base, state: 'interrupted' }).kind, 'chat_interrupted');
  assert.equal(notificationForTask({ ...base, state: 'cancelled' }).kind, 'chat_cancelled');
});

async function directory(t) {
  const name = await fs.mkdtemp(path.join(os.tmpdir(), 'courier-notification-service-'));
  t.after(() => fs.rm(name, { recursive: true, force: true }));
  return name;
}

test('registration takes scope only from authenticated actor and hides token in status', async t => {
  const service = createNotificationService({ directory: await directory(t) });
  await assert.rejects(service.handle(request('notifications.register', { pushToken: token, enabled: true }),
    undefined), { code: 'E_PUSH_SCOPE' });
  await assert.rejects(service.handle({ ...request('notifications.register', { pushToken: token, enabled: true }),
    ownerId: 'other' }, actor), { code: 'E_PUSH_SCOPE' });
  await assert.rejects(service.handle(request('notifications.register',
    { pushToken: token, enabled: true, ownerId: 'other' }), actor), { code: 'E_PUSH_REQUEST' });
  const result = await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  assert.deepEqual(result, { tokenStored: true, canAttemptRemotePush: false,
    code: 'E_PUSH_CONFIG_MISSING', pending: 0, dead: 0 });
  assert(!JSON.stringify(result).includes(token));
  const other = await service.handle(request('notifications.status'), { ownerId: 'owner-2', deviceId: 'device-1' });
  assert.equal(other.tokenStored, false);
  assert.equal(other.code, 'E_PUSH_TOKEN_NOT_REGISTERED');
  const stored = JSON.parse(await fs.readFile(path.join(service.directory, 'token-registry.json'), 'utf8'));
  assert.equal(stored.entries[0].ownerId, actor.ownerId);
  assert.equal(stored.entries[0].deviceId, actor.deviceId);
});

test('registry refuses Linux links and broad permissions before loading a token',
  { skip: process.platform === 'win32' }, async t => {
    const name = await directory(t);
    const source = path.join(name, 'source.json');
    await fs.writeFile(source, JSON.stringify({ version: 4, diverged: false, entries: [] }),
      { mode: 0o600 });
    const registry = path.join(name, 'token-registry.json');
    for (const kind of ['symlink', 'hardlink', 'permissions']) {
      if (kind === 'symlink') await fs.symlink(source, registry);
      else if (kind === 'hardlink') await fs.link(source, registry);
      else {
        await fs.writeFile(registry, await fs.readFile(source), { mode: 0o600 });
        await fs.chmod(registry, 0o644);
      }
      const service = createNotificationService({ directory: name });
      await assert.rejects(service.status(actor), { code: 'E_PUSH_REGISTRY_READ' });
      await fs.rm(registry);
    }
  });

test('registry directory sync uncertainty fails registration closed without sending',
  { skip: process.platform === 'win32' }, async t => {
    const name = await directory(t);
    let sent = 0;
    const service = createNotificationService({ directory: name,
      getTaskSequence: () => 0,
      sender: { status: async () => ({ ready: true, code: 'PUSH_READY' }),
        send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } } });
    const originalOpen = fs.open;
    let failed = false;
    fs.open = async (...args) => {
      const handle = await originalOpen(...args);
      if (args[0] === name && !failed) {
        handle.sync = async () => { failed = true; throw new Error('injected directory sync failure'); };
      }
      return handle;
    };
    try {
      await assert.rejects(service.handle(request('notifications.register',
        { pushToken: token, enabled: true }), actor), { code: 'E_PUSH_REGISTRY_WRITE' });
    } finally { fs.open = originalOpen; }
    assert.equal(failed, true);
    const status = await service.status(actor);
    assert.equal(status.code, 'E_PUSH_REGISTRY_WRITE');
    assert.equal(status.canAttemptRemotePush, false);
    assert.equal((await service.queueTask({ ...actor, taskId: 'x', seq: 1, kind: 'chat',
      state: 'succeeded', sessionId: 'session-1' })).code, 'E_PUSH_REGISTRY_WRITE');
    assert.equal(sent, 0);
  });

test('terminal tasks queue without HTTP and survive restart; revoked token cancels pending work', async t => {
  const name = await directory(t);
  const sent = [];
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async event => { sent.push(event); return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const first = createNotificationService({ directory: name, sender });
  await first.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const task = { ownerId: actor.ownerId, deviceId: actor.deviceId, taskId: 'task-1',
    seq: 12, state: 'succeeded', kind: 'create', appId: 'app-1', sessionId: 'session-1',
    text: 'private task requirement' };
  assert.deepEqual(await first.queueTask(task), { accepted: true, code: 'PUSH_QUEUED' });
  assert.equal(sent.length, 0);
  const reopened = createNotificationService({ directory: name, sender });
  assert.equal((await reopened.handle(request('notifications.status'), actor)).pending, 1);
  assert.deepEqual(await reopened.queueTask(task), { accepted: false, code: 'PUSH_DUPLICATE' });
  assert.deepEqual(await reopened.drain(), { processed: 1, code: 'PUSH_ACCEPTED' });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].target, { kind: 'task', taskId: 'task-1' });
  assert(!JSON.stringify(sent[0]).includes('private task requirement'));
  assert.equal((await reopened.handle(request('notifications.status'), actor)).pending, 0);
  assert.deepEqual(await reopened.queueTask({ ...task, seq: 13 }), { accepted: true, code: 'PUSH_QUEUED' });
  await reopened.handle(request('notifications.unregister'), actor);
  assert.equal((await reopened.handle(request('notifications.status'), actor)).tokenStored, false);
  assert.equal((await reopened.drain()).processed, 0);
});

test('restoring an older TaskStore snapshot latches divergence and blocks reused sequence after restart', async t => {
  const name = await directory(t);
  const store = new TaskStore(name);
  t.after(() => store.close());
  let sent = 0;
  const sender = { status: async () => ({ ready: true, code: 'PUSH_READY' }),
    send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: path.join(name, 'notifications'), sender,
    getTasks: () => store.list(actor.ownerId, actor.deviceId),
    getTaskSequence: () => store.data.seq });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const old = store.create({ ...actor, requestId: 'old-request', text: 'fixture', kind: 'chat',
    sessionId: 'session-1' }).task;
  const prior = store.transition(old.taskId, { state: 'succeeded', stage: 'succeeded' });
  assert.equal((await service.queueTask(prior)).code, 'PUSH_QUEUED');
  await service.reconcile(store.list(actor.ownerId, actor.deviceId));
  assert.equal((await service.drain()).processed, 1);
  assert.equal(sent, 1);
  store.close();
  await fs.writeFile(path.join(name, 'tasks.json'), JSON.stringify({ version: 1, seq: 0, tasks: [] }));
  const restored = new TaskStore(name);
  t.after(() => restored.close());
  const reopened = createNotificationService({ directory: path.join(name, 'notifications'), sender,
    getTasks: () => restored.list(actor.ownerId, actor.deviceId),
    getTaskSequence: () => restored.data.seq });
  const status = await reopened.status(actor);
  assert.equal(status.code, 'E_PUSH_STATE_DIVERGED');
  assert.equal(status.canAttemptRemotePush, false);
  await assert.rejects(reopened.handle(request('notifications.register',
    { pushToken: 'Y'.repeat(112), enabled: true }), actor), { code: 'E_PUSH_STATE_DIVERGED' });
  const registry = JSON.parse(await fs.readFile(path.join(name, 'notifications', 'token-registry.json'), 'utf8'));
  assert.equal(registry.diverged, true);
  const fresh = restored.create({ ...actor, requestId: 'fresh-request', text: 'fixture', kind: 'chat',
    sessionId: 'session-1' }).task;
  const newTerminal = restored.transition(fresh.taskId, { state: 'failed', stage: 'failed' });
  assert.notEqual(newTerminal.taskId, prior.taskId);
  assert.equal(newTerminal.seq, prior.seq);
  assert.equal((await reopened.queueTask(newTerminal)).code, 'E_PUSH_STATE_DIVERGED');
  assert.equal((await reopened.workerTick()).code, 'E_PUSH_STATE_DIVERGED');
  const restarted = createNotificationService({ directory: path.join(name, 'notifications'), sender,
    getTaskSequence: () => restored.data.seq });
  assert.equal((await restarted.status(actor)).code, 'E_PUSH_STATE_DIVERGED');
  assert.equal((await restarted.drain()).processed, 0);
  assert.equal(sent, 1);
});

test('current global TaskStore sequence allows delayed lower terminal event', async t => {
  let currentSeq = 0;
  const service = createNotificationService({ directory: await directory(t),
    getTasks: () => [], getTaskSequence: () => currentSeq });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  currentSeq = 5000;
  const task = { ...actor, taskId: 'late', seq: 5000, kind: 'chat', state: 'succeeded',
    sessionId: 'session-1' };
  assert.equal((await service.queueTask(task)).code, 'PUSH_QUEUED');
  assert.equal((await service.queueTask({ ...task, taskId: 'earlier', seq: 4999 })).code, 'PUSH_QUEUED');
  assert.notEqual((await service.status(actor)).code, 'E_PUSH_STATE_DIVERGED');
});

test('pending notice is not sent after the trusted TaskStore sequence moves back', async t => {
  let currentSeq = 1;
  let sent = 0;
  const sender = { status: async () => ({ ready: true, code: 'PUSH_READY' }),
    send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: await directory(t), sender,
    getTaskSequence: () => currentSeq });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const task = { ...actor, taskId: 'pending', seq: 1, kind: 'chat', state: 'succeeded',
    sessionId: 'session-1' };
  assert.equal((await service.queueTask(task)).code, 'PUSH_QUEUED');
  currentSeq = 0;
  assert.deepEqual(await service.drain(), { processed: 0, code: 'E_PUSH_STATE_DIVERGED' });
  assert.equal(sent, 0);
  assert.equal((await service.status(actor)).pending, 1);
});

test('new token replaces old queued token and malformed chat task is never queued', async t => {
  const service = createNotificationService({ directory: await directory(t) });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const task = { ...actor, taskId: 'chat-1', seq: 1, state: 'succeeded', kind: 'chat' };
  assert.equal((await service.queueTask(task)).code, 'PUSH_TASK_IGNORED');
  assert.equal((await service.queueTask({ ...task, sessionId: 'session-1' })).code, 'PUSH_QUEUED');
  const newer = 'Y'.repeat(112);
  await service.handle(request('notifications.register', { pushToken: newer, enabled: true }), actor);
  assert.equal((await service.handle(request('notifications.status'), actor)).pending, 1);
  assert.equal((await service.queueTask({ ...task, seq: 2, sessionId: 'session-1' })).code, 'PUSH_QUEUED');
});

test('failed token rotation keeps an old queued notice pending until registration retry', async t => {
  let sent = 0;
  const service = createNotificationService({ directory: await directory(t),
    sender: { status: async () => ({ ready: true, code: 'PUSH_READY' }),
      send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } } });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const task = { ...actor, taskId: 'rotation-task', seq: 1, kind: 'chat', state: 'succeeded',
    sessionId: 'session-1' };
  assert.equal((await service.queueTask(task)).code, 'PUSH_QUEUED');
  const rotate = service.outbox.replaceTokenForScope.bind(service.outbox);
  service.outbox.replaceTokenForScope = async () => { throw new Error('E_PUSH_OUTBOX_WRITE'); };
  await assert.rejects(service.handle(request('notifications.register',
    { pushToken: 'Y'.repeat(112), enabled: true }), actor), /E_PUSH_OUTBOX_WRITE/);
  assert.deepEqual(await service.drain(), { processed: 1, code: 'E_PUSH_TOKEN_ROTATION_PENDING' });
  assert.equal(sent, 0);
  assert.equal((await service.status(actor)).pending, 1);
  service.outbox.replaceTokenForScope = rotate;
  await service.handle(request('notifications.register', { pushToken: 'Y'.repeat(112), enabled: true }), actor);
  assert.equal((await service.drain()).processed, 1);
  assert.equal(sent, 1);
});

test('reconcile fills crash gap after registration without replaying old terminal tasks', async t => {
  const name = await directory(t);
  let now = 1000;
  const sender = { status: async () => ({ ready: false, code: 'E_PUSH_CONFIG_MISSING' }),
    send: async () => ({ disposition: 'blocked', code: 'E_PUSH_CONFIG_MISSING' }) };
  const service = createNotificationService({ directory: name, sender, clock: () => now });
  const old = { ...actor, taskId: 'old', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(999).toISOString() };
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const missed = { ...old, taskId: 'missed', seq: 2, updatedAt: new Date(1001).toISOString() };
  const live = { ...old, taskId: 'live', seq: 3, updatedAt: new Date(1002).toISOString() };
  assert.equal((await service.queueTask(live)).code, 'PUSH_QUEUED');
  assert.deepEqual(await service.reconcile([live, old, missed]),
    { scanned: 3, queued: 1, code: 'PUSH_RECONCILED' });
  assert.equal((await service.status(actor)).pending, 2);
  const reopened = createNotificationService({ directory: name, sender, clock: () => now });
  assert.deepEqual(await reopened.reconcile([old, missed, live]),
    { scanned: 0, queued: 0, code: 'PUSH_RECONCILED' });
  assert.equal((await reopened.status(actor)).pending, 2);
  now = 2000;
  await reopened.handle(request('notifications.register', { pushToken: 'Y'.repeat(112), enabled: true }), actor);
  const registry = JSON.parse(await fs.readFile(path.join(name, 'token-registry.json'), 'utf8'));
  assert.equal(registry.entries[0].firstRegisteredAt, 1000);
  assert.equal(registry.entries[0].reconciledThroughSeq, 3);
});

test('deleted chat session is skipped during scan and rechecked before worker send', async t => {
  const name = await directory(t);
  const hidden = new Set();
  let sent = 0;
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: name, sender, clock: () => 1000,
    isHidden: task => hidden.has(task.sessionId) });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const chat = { ...actor, taskId: 'chat-1', seq: 1, state: 'succeeded', kind: 'chat',
    sessionId: 'session-1', updatedAt: new Date(1001).toISOString() };
  hidden.add('session-1');
  assert.equal((await service.reconcile([chat])).queued, 0);
  assert.equal((await service.status(actor)).pending, 0);
  hidden.delete('session-1');
  assert.equal((await service.queueTask({ ...chat, seq: 2 })).code, 'PUSH_QUEUED');
  hidden.add('session-1');
  assert.equal((await service.drain()).code, 'E_PUSH_SESSION_DELETED');
  assert.equal(sent, 0);
  assert.equal((await service.status(actor)).dead, 1);
});

test('queued legacy chat target resolves exact task sequence before sending',async t=>{
  const sent=[];
  const tasks=[{...actor,taskId:'chat-old',seq:9,kind:'chat',sessionId:'session-1',events:[{seq:7},{seq:9}]}];
  const service=createNotificationService({directory:await directory(t),getTasks:()=>tasks,
    sender:{status:async()=>({ready:true,code:'PUSH_READY'}),send:async item=>{sent.push(item);return {disposition:'accepted',code:'PUSH_ACCEPTED'};}}});
  await service.handle(request('notifications.register',{pushToken:token,enabled:true}),actor);
  await service.outbox.enqueue({...actor,id:'task:9',token,kind:'chat_reply',target:{kind:'session',sessionId:'session-1'}});
  await service.drain();
  assert.deepEqual(sent[0].target,{kind:'task',taskId:'chat-old',sessionId:'session-1'});
});

test('worker retries a failed outbox write on the next tick without restart', async t => {
  let tasks = [];
  const sent = [];
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async item => { sent.push(item.id); return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: await directory(t), sender,
    clock: () => 1000, getTasks: () => tasks });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  tasks = [{ ...actor, taskId: 'missed', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(1000).toISOString() }];
  const enqueue = service.outbox.enqueue.bind(service.outbox);
  let failOnce = true;
  service.outbox.enqueue = event => {
    if (failOnce) { failOnce = false; return Promise.resolve({ accepted: false, code: 'E_PUSH_OUTBOX_WRITE' }); }
    return enqueue(event);
  };
  assert.deepEqual(await service.workerTick(), { processed: 0, code: 'E_PUSH_OUTBOX_WRITE' });
  assert.equal(sent.length, 0);
  assert.equal((await service.workerTick()).processed, 1);
  assert.deepEqual(sent, ['task:1']);
  const registry = JSON.parse(await fs.readFile(path.join(service.directory, 'token-registry.json'), 'utf8'));
  assert.equal(registry.entries[0].reconciledThroughSeq, 1);
});

test('full queue drains capacity and the following tick backfills the missed task', async t => {
  let tasks = [];
  const sent = [];
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async item => { sent.push(item.id); return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: await directory(t), sender,
    clock: () => 1000, getTasks: () => tasks });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  await service.outbox.load();
  for (let seq = 1000; seq < 2000; seq++) service.outbox.state.items.push({ id: `task:${seq}`,
    token, kind: 'task_succeeded', ...actor, target: { kind: 'task', taskId: `pending-${seq}` },
    attempts: 0, nextAt: 0, state: 'pending', code: '' });
  await service.outbox.save();
  tasks = [{ ...actor, taskId: 'missed', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(1000).toISOString() }];
  assert.equal((await service.workerTick()).processed, 10);
  let registry = JSON.parse(await fs.readFile(path.join(service.directory, 'token-registry.json'), 'utf8'));
  assert.equal(registry.entries[0].reconciledThroughSeq, 0);
  assert.equal((await service.workerTick()).processed, 10);
  registry = JSON.parse(await fs.readFile(path.join(service.directory, 'token-registry.json'), 'utf8'));
  assert.equal(registry.entries[0].reconciledThroughSeq, 1);
  assert.equal((await service.status(actor)).pending, 981);
  assert(!sent.includes('task:1'));
});

test('worker never queues deleted chat or another authenticated scope', async t => {
  let tasks = [];
  let sends = 0;
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async () => { sends++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: await directory(t), sender,
    clock: () => 1000, getTasks: () => tasks, isHidden: task => task.sessionId === 'deleted' });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  tasks = [
    { ...actor, taskId: 'chat-1', seq: 1, state: 'succeeded', kind: 'chat',
      sessionId: 'deleted', updatedAt: new Date(1000).toISOString() },
    { ownerId: 'other', deviceId: actor.deviceId, taskId: 'other-task', seq: 2,
      state: 'succeeded', kind: 'create', updatedAt: new Date(1000).toISOString() }
  ];
  assert.equal((await service.workerTick()).processed, 0);
  assert.equal((await service.status(actor)).pending, 0);
  assert.equal(sends, 0);
  assert.deepEqual(await service.registeredScopes(), [actor]);
});

test('worker ticks do not overlap while a send is in progress', async t => {
  let tasks = [];
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  let began;
  const started = new Promise(resolve => { began = resolve; });
  let sends = 0, snapshots = 0;
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async () => { sends++; began(); await waiting; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const service = createNotificationService({ directory: await directory(t), sender,
    clock: () => 1000, getTasks: () => { snapshots++; return tasks; } });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  tasks = [{ ...actor, taskId: 'task-1', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(1000).toISOString() }];
  const first = service.workerTick();
  await started;
  assert.deepEqual(await service.workerTick(), { processed: 0, code: 'PUSH_WORKER_BUSY' });
  release();
  assert.equal((await first).processed, 1);
  assert.equal(sends, 1);
  assert.equal(snapshots, 2); // first registration baseline and one worker tick
});

test('scope cursor prevents old replay after sent ID trimming and permits lower new seq', async t => {
  const name = await directory(t);
  const sender = { status: async () => ({ ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' }),
    send: async () => ({ disposition: 'accepted', code: 'PUSH_ACCEPTED' }) };
  const service = createNotificationService({ directory: name, sender, clock: () => 1000 });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const old = { ...actor, taskId: 'old', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(1001).toISOString() };
  await service.reconcile([old]);
  await service.drain();
  const outboxFile = path.join(name, 'notification-outbox.json');
  const outbox = JSON.parse(await fs.readFile(outboxFile, 'utf8'));
  outbox.version = 1; // simulate the prior schema with task:1 already trimmed away
  delete outbox.sentTaskSeqRanges;
  outbox.sentIds = Array.from({ length: 4096 }, (_, n) => `task:${n + 2}`);
  await fs.writeFile(outboxFile, JSON.stringify(outbox), { mode: 0o600 });
  const reopened = createNotificationService({ directory: name, sender, clock: () => 1000 });
  assert.equal((await reopened.queueTask(old)).code, 'PUSH_DUPLICATE');
  assert.equal((await reopened.queueTask({ ...old, taskId: 'new-high', seq: 5000 })).code, 'PUSH_QUEUED');
  assert.equal((await reopened.queueTask({ ...old, taskId: 'new-lower', seq: 4999 })).code, 'PUSH_QUEUED');
  assert.equal((await reopened.status(actor)).pending, 2);
});

test('first registration sequence baseline admits a same-millisecond new terminal event', async t => {
  const old = { ...actor, taskId: 'old', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(1000).toISOString() };
  let tasks = [old];
  const service = createNotificationService({ directory: await directory(t), clock: () => 1000,
    getTasks: () => tasks });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const fresh = { ...old, taskId: 'fresh', seq: 2 };
  tasks = [old, fresh];
  assert.deepEqual(await service.reconcile(tasks), { scanned: 1, queued: 1, code: 'PUSH_RECONCILED' });
  assert.equal((await service.queueTask(old)).code, 'PUSH_DUPLICATE');
  assert.equal((await service.status(actor)).pending, 1);
});

test('legacy registry keeps its timestamp boundary during sequence-baseline migration', async t => {
  const name = await directory(t);
  await fs.writeFile(path.join(name, 'token-registry.json'), JSON.stringify({ version: 2, entries: [
    { ...actor, token, enabled: true, updatedAt: 1000, firstRegisteredAt: 1000,
      reconciledThroughSeq: 0 }
  ] }), { mode: 0o600 });
  const service = createNotificationService({ directory: name, clock: () => 2000,
    getTasks: () => [] });
  const old = { ...actor, taskId: 'old', seq: 1, state: 'succeeded', kind: 'create',
    updatedAt: new Date(1000).toISOString() };
  const fresh = { ...old, taskId: 'fresh', seq: 2, updatedAt: new Date(1001).toISOString() };
  assert.deepEqual(await service.reconcile([old, fresh]),
    { scanned: 2, queued: 1, code: 'PUSH_RECONCILED' });
  assert.equal((await service.status(actor)).pending, 1);
  const stored = JSON.parse(await fs.readFile(path.join(name, 'token-registry.json'), 'utf8'));
  assert.equal(stored.version, 4);
  assert.equal(stored.diverged, false);
  assert.equal(stored.entries[0].firstRegisteredSeq, null);
});

test('reconcile recovers configuration and verified artifact events before terminal state', async t => {
  const service = createNotificationService({ directory: await directory(t), getTasks: () => [] });
  await service.handle(request('notifications.register', { pushToken: token, enabled: true }), actor);
  const task = { ...actor, taskId:'app-task', appId:'app-1', kind:'create', seq:5, state:'succeeded',
    artifact:{ checkpointVersion:1, sha256:'a'.repeat(64), bytes:42 }, events:[
      {seq:1,state:'queued',stage:'queued',at:'2026-01-01T00:00:00Z'},
      {seq:2,state:'waiting_configuration',stage:'waiting_configuration',at:'2026-01-01T00:00:01Z'},
      {seq:3,state:'running',stage:'signing',at:'2026-01-01T00:00:02Z',detail:{artifactBytes:42}},
      {seq:4,state:'running',stage:'transferring',at:'2026-01-01T00:00:03Z',detail:{artifactBytes:42}},
      {seq:5,state:'succeeded',stage:'succeeded',at:'2026-01-01T00:00:04Z'}] };
  assert.equal((await service.reconcile([task])).queued, 3);
  assert.equal((await service.reconcile([task])).queued, 0);
  const state = JSON.parse(await fs.readFile(path.join(service.directory,'notification-outbox.json'),'utf8'));
  assert.deepEqual(state.items.map(item => [item.id,item.kind]), [
    ['task:2','task_action_required'], ['task:4','artifact_ready'], ['task:5','task_succeeded']]);
  assert(!JSON.stringify(state).includes('需求'));
});

test('device waiting remains distinguishable from configuration and installation', () => {
  const base = { ...actor, taskId:'app-task', seq:1, kind:'create', state:'waiting_configuration' };
  assert.equal(notificationForTask({...base,error:{code:'E_DEVICE_OFFLINE'}}).kind,'task_device_waiting');
  assert.equal(notificationForTask({...base,error:{code:'E_APP_SIGNING_NOT_READY'}}).kind,'task_action_required');
  assert.equal(notificationForTask({...base,state:'succeeded'}).kind,'task_succeeded');
  assert.equal(notificationForTask({...base,state:'running',stage:'signing'}),null);
});
