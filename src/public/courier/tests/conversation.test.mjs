import test from 'node:test';
import assert from 'node:assert/strict';
import { Conversation, stageLabel } from '../entry/src/main/ets/model/Conversation.ts';
import { RequestOutbox } from '../entry/src/main/ets/model/RequestOutbox.ts';
import { parseEndpoint } from '../entry/src/main/ets/model/Endpoint.ts';

const snapshot = (patch = {}) => ({ version: 1, ownerId: 'owner', deviceId: 'phone',
  taskId: 'task-1', requestId: 'request-1-1', text: '做一个计时器', seq: 1,
  state: 'queued', stage: 'queued', ...patch });

test('first-app signing failures explain the official account step without claiming installation', () => {
  const session=new Conversation();
  session.applyTask(snapshot({state:'failed',stage:'failed',error:{code:'E_AUTH_REQUIRED',message:'failed'}}),'12:00');
  const reply=session.messages.find(item=>item.role==='assistant');
  assert.match(reply.text,/AGC 接入与签名配置/);assert.match(reply.text,/尚未尝试生成/);
  assert.equal(reply.canImprove,false);assert.equal(reply.deliveryResumable,false);
});

test('an accepted task in one session does not block another session, while unconfirmed input stays protected', () => {
  const session = new Conversation();
  const first = session.begin('开发 A', '12:00', 100, '', 'app-a', 'session-a', 'create');
  assert.throws(() => session.begin('讨论 B', '12:00', 101, '', '', 'session-b', 'chat'), /E_CHAT_BUSY/);
  assert(session.applyTask(snapshot({ requestId: first, sessionId: 'session-a', appId: 'app-a' }), '12:00'));
  const second = session.begin('讨论 B', '12:00', 102, '', '', 'session-b', 'chat');
  assert.notEqual(second, first);
  assert.equal(session.messages.find(item => item.requestId === second).sessionId, 'session-b');
  assert(session.applyTask(snapshot({ requestId: first, seq: 2, sessionId: 'session-a',
    state: 'succeeded', stage: 'succeeded' }), '12:01'));
  assert.equal(session.activeRequestId, second);
});

test('new installed version retires old modify and delivery actions, including after restart', () => {
  const session = new Conversation();
  const app = { bundleName: 'com.example.tool', versionCode: 1 };
  assert(session.applyTask(snapshot({ ...app, state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:00'));
  assert(session.applyTask(snapshot({ ...app, taskId: 'old-delivery', requestId: 'old-request', seq: 2,
    state: 'failed', stage: 'failed', deliveryResumable: true }), '12:01'));
  assert(session.markResumePending('old-delivery', 1));
  assert(session.applyTask(snapshot({ ...app, versionCode: 2, taskId: 'current', requestId: 'current-request',
    seq: 3, state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:02'));
  assert.equal(session.canImprove('task-1'), false);
  assert.equal(session.canResume('old-delivery'), false);
  assert.equal(session.canImprove('current'), true);
  assert.equal(session.messages.find(m => m.taskId === 'old-delivery').resumePending, false);
  assert.deepEqual(session.recoverableResumeAttempts(2), []);
  const restored = new Conversation();
  restored.restore(JSON.stringify(session.messages));
  assert.equal(restored.canImprove('task-1'), false);
  assert.equal(restored.canResume('old-delivery'), false);
  assert.equal(restored.canImprove('current'), true);
  // A later event for an old task cannot bring its action back.
  assert(restored.applyTask(snapshot({ ...app, seq: 4, state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:03'));
  assert.equal(restored.canImprove('task-1'), false);
});

test('version invalidation is scoped to bundle and handles history arriving after the current result', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ bundleName: 'com.example.tool', versionCode: 5,
    taskId: 'current', requestId: 'current-request', seq: 9,
    state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:00'));
  assert(session.applyTask(snapshot({ bundleName: 'com.example.other', versionCode: 1,
    taskId: 'other', requestId: 'other-request', seq: 7,
    state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:00'));
  assert(session.applyTask(snapshot({ bundleName: 'com.example.tool', versionCode: 2, seq: 8,
    state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:00'));
  assert.equal(session.canImprove('task-1'), false);
  assert.equal(session.canImprove('other'), true);
  assert.equal(session.canImprove('current'), true);
  assert(session.applyTask(snapshot({ taskId: 'failed', requestId: 'failed-request', seq: 10,
    state: 'failed', stage: 'failed', deliveryResumable: true }), '12:00'));
  assert(session.receiveActionError('failed', 'E_RESUME_SUPERSEDED', '请选择最新版本'));
  assert.equal(session.canResume('failed'), false);
});

test('installed version watermark survives pagination, message eviction and restart', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ bundleName: 'com.example.tool', versionCode: 50,
    seq: 100, taskId: 'current', requestId: 'current-request',
    state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:00'));
  for (let i = 0; i < 40; i++) {
    assert(session.applyTask(snapshot({ taskId: 'history-' + i, requestId: 'history-req-' + i,
      seq: i + 1, state: 'succeeded', stage: 'succeeded' }), '12:01'));
  }
  assert.equal(session.messages.some(item => item.taskId === 'current'), false);
  const restored = new Conversation();
  restored.restore(session.serialize());
  assert(restored.applyTask(snapshot({ bundleName: 'com.example.tool', versionCode: 2, seq: 101,
    state: 'succeeded', stage: 'succeeded', canImprove: true }), '12:02'));
  assert.equal(restored.canImprove('task-1'), false);
  assert(restored.applyTask(snapshot({ bundleName: 'com.example.tool', versionCode: 3, seq: 102,
    taskId: 'old-delivery', requestId: 'old-request', state: 'failed', stage: 'failed',
    deliveryResumable: true }), '12:03'));
  assert.equal(restored.canResume('old-delivery'), false);
  const rollback = restored.serialize();
  restored.clear();
  restored.restore(rollback);
  assert.equal(restored.canImprove('task-1'), false);
  assert.equal(restored.canResume('old-delivery'), false);
});

test('resume recovery requires a newer recovery epoch and preserves a newer attempt token', () => {
  const session = new Conversation();
  const failed = snapshot({ seq: 5, state: 'failed', stage: 'failed', deliveryResumable: true });
  assert(session.applyTask(failed, '12:00'));
  assert(session.markResumePending('task-1', 0));
  assert.deepEqual(session.recoverableResumeAttempts(0), []);
  assert.equal(session.confirmResumeSync([]), false);
  assert.equal(session.canResume('task-1'), false);
  const oldSync = session.recoverableResumeAttempts(1);
  assert.equal(oldSync.length, 1);
  assert.equal(session.applyTask(failed, '12:01'), false);
  assert.equal(session.canResume('task-1'), false);
  assert(session.receiveActionError('task-1', 'E_EXECUTOR_OFFLINE', '稍后重试'));
  assert(session.markResumePending('task-1', 1));
  assert.equal(session.confirmResumeSync(oldSync), false);
  assert.equal(session.canResume('task-1'), false);
  assert.deepEqual(session.recoverableResumeAttempts(1), []);
  const newSync = session.recoverableResumeAttempts(2);
  assert(session.confirmResumeSync(newSync));
  assert.equal(session.canResume('task-1'), true);
  assert(session.markResumePending('task-1', 2));
  const stale = session.recoverableResumeAttempts(3);
  assert(session.applyTask(snapshot({ seq: 6, state: 'running', stage: 'transferring' }), '12:02'));
  assert.equal(session.confirmResumeSync(stale), false);
  assert.equal(session.canResume('task-1'), false);
});

test('an unqueued resume attempt is cancellable and cannot remain disabled', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 5, state: 'failed', stage: 'failed',
    deliveryResumable: true }), '12:00'));
  assert(session.markResumePending('task-1', 4));
  assert(session.cancelResumePending('task-1'));
  assert.equal(session.canResume('task-1'), true);
  assert.deepEqual(session.recoverableResumeAttempts(5), []);
});

test('TASK snapshots update one stable row and ignore duplicate or older sequence', () => {
  const session = new Conversation();
  const id = session.begin('做一个计时器', '12:00', 1);
  assert.equal(id, 'request-1-1');
  assert(session.applyTask(snapshot(), '12:00'));
  const before = session.messages[1];
  assert.equal(before.taskId, 'task-1');
  assert(session.applyTask(snapshot({ seq: 2, state: 'running', stage: 'building' }), '12:01'));
  assert.equal(session.messages[1].id, before.id);
  assert.equal(session.messages[1].serverSeq, 2);
  assert.match(session.messages[1].text, /构建应用/);
  assert.equal(session.applyTask(snapshot({ seq: 1 }), '12:01'), false);
  assert.equal(session.applyTask(snapshot({ seq: 3, taskId: 'different-task' }), '12:02'), false);
  assert.equal(session.messages.length, 2);
});

test('accepted task survives 120 second wait, and completion requires server success', () => {
  const session = new Conversation();
  const id = session.begin('做一个计时器', '12:00', 1);
  assert(session.applyTask(snapshot(), '12:00'));
  assert.equal(session.timeout(id), false);
  assert.equal(session.activeRequestId, id);
  assert(session.applyTask(snapshot({ seq: 3, state: 'succeeded', stage: 'succeeded',
    versionName: '1.6.1' }), '12:02'));
  assert.equal(session.messages[1].status, 'received');
  assert.equal(session.activeRequestId, '');
  assert.match(session.messages[1].text, /1\.6\.1/);
});

test('uncertain unaccepted request remains active for same-ID reconciliation until TASK or explicit rejection', () => {
  const session = new Conversation();
  const id = session.begin('做一个计时器', '12:00', 1);
  assert.equal(session.timeout(id), true);
  assert.equal(session.activeRequestId, id);
  assert.equal(session.unconfirmed(id), true);
  assert.equal(session.unconfirmed(id), false);
  assert.equal(session.messages[1].status, 'timeout');
  assert(session.applyTask(snapshot(), '12:01'));
  assert.equal(session.unconfirmed(id), false);
  assert.equal(session.messages[1].taskId, 'task-1');
  assert.equal(stageLabel('repairing'), '修正编译问题');
});

test('large history sync preserves pending improve rows and base across serialization', () => {
  for (const count of [35, 1000]) {
    const session = new Conversation();
    const pending = session.begin('加一个暂停按钮', '12:00', 12, 'base-task');
    for (let i = 0; i < count; i++) {
      assert(session.applyTask(snapshot({ taskId: `history-task-${i}`, requestId: `history-request-${i}`,
        seq: i + 1, state: 'succeeded', stage: 'succeeded' }), '12:01'));
    }
    assert.equal(session.messages.length, 60);
    assert.equal(session.messages.filter(item => item.requestId === pending).length, 2);
    const restored = new Conversation();
    restored.restore(JSON.stringify(session.messages));
    assert.equal(restored.activeRequestId, pending);
    assert.equal(restored.requestText(pending), '加一个暂停按钮');
    assert.equal(restored.baseTaskIdForRequest(pending), 'base-task');
    assert.equal(restored.messages.filter(item => item.requestId === pending).length, 2);
  }
});

test('durable outbox can repair an older truncated pending row without inventing a new ID', () => {
  const session = new Conversation();
  session.restore('[]');
  assert(session.restoreUnconfirmed('request-old', '加一个暂停按钮', 'base-task', '12:00'));
  assert.equal(session.activeRequestId, 'request-old');
  assert.equal(session.requestText('request-old'), '加一个暂停按钮');
  assert.equal(session.baseTaskIdForRequest('request-old'), 'base-task');
  assert.equal(session.restoreUnconfirmed('request-old', '另一条需求', 'base-task', '12:01'), false);
});

test('restored working B defers durable improve A across restart until B ends', () => {
  const initial = new Conversation();
  const b = initial.begin('任务 B', '12:00', 10);
  assert(initial.applyTask(snapshot({ requestId: b, taskId: 'task-b', text: '任务 B',
    seq: 1, state: 'running', stage: 'building' }), '12:01'));
  const outbox = new RequestOutbox();
  outbox.create('request-a', '给 A 加暂停按钮', 'base-task-a');
  assert.equal(initial.recoverPending('request-a', outbox.pending.text,
    outbox.pending.baseTaskId, '12:02'), 'deferred');
  assert.equal(initial.activeRequestId, b);
  assert.equal(outbox.pending.requestId, 'request-a');
  const restored = new Conversation();
  restored.restore(JSON.stringify(initial.messages));
  const restoredOutbox = new RequestOutbox();
  restoredOutbox.restore(outbox.serialize());
  assert.equal(restored.recoverPending('request-a', restoredOutbox.pending.text,
    restoredOutbox.pending.baseTaskId, '12:03'), 'deferred');
  assert.equal(restoredOutbox.pending.requestId, 'request-a');
  assert.equal(restored.activeRequestId, b);
  assert(restored.applyTask(snapshot({ requestId: b, taskId: 'task-b', text: '任务 B',
    seq: 2, state: 'interrupted', stage: 'interrupted' }), '12:04'));
  assert.equal(restored.activeRequestId, '');
  assert.equal(restored.recoverPending('request-a', restoredOutbox.pending.text,
    restoredOutbox.pending.baseTaskId, '12:05'), 'ready');
  assert.equal(restored.activeRequestId, 'request-a');
  assert.equal(restored.requestText('request-a'), '给 A 加暂停按钮');
  assert.equal(restored.baseTaskIdForRequest('request-a'), 'base-task-a');
  assert.equal(restoredOutbox.pending.requestId, 'request-a');
});

test('explicit rejection of hidden A records failure while working B remains active', () => {
  const session = new Conversation();
  const b = session.begin('任务 B', '12:00', 20);
  assert(session.applyTask(snapshot({ requestId: b, taskId: 'task-b', text: '任务 B',
    state: 'running', stage: 'building' }), '12:01'));
  assert.equal(session.rejectUnconfirmed('request-a', '改进 A', 'base-a', '12:02',
    '执行端未连接', 'E_EXECUTOR_OFFLINE'), true);
  assert.equal(session.activeRequestId, b);
  assert.equal(session.messages.find(item => item.requestId === 'request-a' && item.role === 'assistant')?.status,
    'failed');
  assert.equal(session.recoverPending('request-a', '改进 A', 'base-a', '12:03'), 'terminal');
});

test('offline sync reconstructs user and task rows from a snapshot', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 8, state: 'running', stage: 'installing' }), '12:00'));
  assert.equal(session.messages.length, 2);
  assert.equal(session.messages[0].role, 'user');
  assert.equal(session.messages[1].status, 'working');
  assert.equal(session.latestSeq(), 8);
  const restored = new Conversation();
  restored.restore(JSON.stringify(session.messages));
  assert.equal(restored.messages.length, 2);
  assert.equal(restored.activeRequestId, 'request-1-1');
  assert.equal(restored.latestSeq(), 8);
});

test('only a verified resumable failed task can request the same task id', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 4, state: 'failed', stage: 'failed',
    deliveryResumable: true, error: { code: 'E_INSTALL', message: '安装暂不可用' } }), '12:00'));
  assert.equal(session.canResume('task-1'), true);
  assert.equal(session.markResumePending('task-1'), true);
  assert.equal(session.canResume('task-1'), false);
  assert.equal(session.receiveActionError('task-1', 'E_EXECUTOR_OFFLINE', '执行端暂不在线'), true);
  assert.equal(session.canResume('task-1'), true);
  const restored = new Conversation();
  restored.restore(JSON.stringify(session.messages));
  assert.equal(restored.canResume('task-1'), true);
  assert(restored.applyTask(snapshot({ seq: 5, state: 'running', stage: 'installing' }), '12:01'));
  assert.equal(restored.canResume('task-1'), false);
  assert.equal(restored.messages.length, 2);
});

test('uncertain installation disables resume and accepted task never becomes a new create', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 3, state: 'interrupted', stage: 'interrupted',
    deliveryResumable: true }), '12:00'));
  assert.equal(session.receiveActionError('task-1', 'E_RESUME_UNCERTAIN', '安装状态不确定'), true);
  assert.equal(session.canResume('task-1'), false);
  assert.equal(session.hasTask('request-1-1'), true);
  assert.equal(session.messages[1].taskId, 'task-1');
  assert.equal(session.messages[1].status, 'interrupted');
});

test('improve requires an explicit successful trusted baseline and creates a separate request', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 6, state: 'succeeded', stage: 'succeeded',
    canImprove: true }), '12:00'));
  assert.equal(session.canImprove('task-1'), true);
  const requestId = session.begin('把计时器改成可暂停', '12:01', 12, 'task-1');
  assert.equal(session.baseTaskIdForRequest(requestId), 'task-1');
  assert.equal(session.messages[1].status, 'received');
  assert.equal(session.receiveError('旧基线不可用', requestId, 'E_IMPROVE_BASE'), true);
  assert.equal(session.messages[1].status, 'received');
  assert.equal(session.requestText(requestId), '把计时器改成可暂停');
  const restored = new Conversation();
  restored.restore(JSON.stringify(session.messages));
  assert.equal(restored.canImprove('task-1'), true);
  assert.equal(restored.baseTaskIdForRequest(requestId), 'task-1');
  assert.equal(restored.messages.length, 4);
});

test('success without canImprove does not advertise source iteration', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 7, state: 'succeeded', stage: 'succeeded' }), '12:00'));
  assert.equal(session.canImprove('task-1'), false);
});

test('unaccepted error is shown but cannot overwrite an accepted task', () => {
  const session = new Conversation();
  const id = session.begin('做一个计时器', '12:00', 1);
  assert(session.receiveError('执行端未连接', id, 'E_EXECUTOR_OFFLINE'));
  assert.equal(session.messages[1].status, 'failed');
  assert.equal(session.activeRequestId, '');
  assert.equal(session.receiveError('伪造成功', id, ''), false);
  assert(session.applyTask(snapshot({ seq: 2 }), '12:01'));
  assert.equal(session.receiveError('迟到错误', id, 'E_EXECUTOR_OFFLINE'), false);
});

test('interruption without a verified resume flag never invites duplicate create', () => {
  const session = new Conversation();
  assert(session.applyTask(snapshot({ seq: 5, state: 'interrupted', stage: 'interrupted',
    error: { code: 'E_TASK_INTERRUPTED', message: '执行端重启' } }), '12:00'));
  assert.equal(session.messages[1].status, 'interrupted');
  assert.match(session.messages[1].text, /不要重复提交/);
  assert.equal(session.canResume('task-1'), false);
  assert.equal(stageLabel('verifying'), '核对实际版本');
});

test('invalid connection settings provide actionable codes', () => {
  assert.deepEqual(parseEndpoint(' 127.0.0.1 ', '9100'), { host: '127.0.0.1', port: 9100 });
  assert.throws(() => parseEndpoint('', '9100'), /E_HOST_EMPTY/);
  assert.throws(() => parseEndpoint('https://example.com/a', '9100'), /E_HOST_FORMAT/);
  assert.throws(() => parseEndpoint('999.1.1.1', '9100'), /E_HOST_FORMAT/);
  assert.throws(() => parseEndpoint('127.0.0.1', '0'), /E_PORT_RANGE/);
});

