import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationInbox, notificationMessageId, notificationLaunchTarget, normalizeNotificationTarget } from '../entry/src/main/ets/model/NotificationInbox.ts';

test('push event ID does not suppress a valid notification route', () => {
  const settings = () => ({ kind: 'settings', section: 'notifications' });
  assert.deepEqual(notificationLaunchTarget(settings(), 'push-offline-20261110-r1'), settings());
  assert.deepEqual(notificationLaunchTarget(settings(), 'event:grant-1'), { ...settings(), noticeId: 'event:grant-1' });
  assert.equal(notificationLaunchTarget({ kind: 'task', taskId: '' }, 'event:grant-1'), undefined);
});
test('old targets with a task id open the task while session-only notices stay usable',()=>{
  assert.deepEqual(notificationLaunchTarget({kind:'app',appId:'app-1',taskId:'task-1'},'task:12'),
    {kind:'task',taskId:'task-1',noticeId:'task:12'});
  assert.deepEqual(notificationLaunchTarget({kind:'session',sessionId:'s',taskId:'task-2'},'task:13'),
    {kind:'task',taskId:'task-2',noticeId:'task:13'});
  assert.deepEqual(notificationLaunchTarget({kind:'session',sessionId:'s'},'task:14'),
    {kind:'session',sessionId:'s',noticeId:'task:14'});
  assert.deepEqual(normalizeNotificationTarget({kind:'settings',section:'notifications-center',noticeId:'event:old'}),
    {kind:'settings',section:'notifications',noticeId:'event:old'});
  assert.deepEqual(normalizeNotificationTarget({kind:'app',appId:'app-1',taskId:'task-1'}),{kind:'task',taskId:'task-1'});
});

const task = (patch = {}) => ({ version: 1, ownerId: 'owner', deviceId: 'device',
  taskId: 'task-1', requestId: 'request-1', text: 'private requirement',
  seq: 1, state: 'succeeded', stage: 'succeeded', ...patch });

test('local notification identifier matches server Push Kit format', () => {
  assert.equal(notificationMessageId('task:12'), 'courier_51b2d1014a19652e');
  assert.equal(notificationMessageId('event:grant-1'), 'courier_4e9f815dacfbefba');
});

test('old task cursor seeds upgrade and later sync adds only new events', () => {
  const inbox = new NotificationInbox();
  inbox.seedTaskHighWater(10);
  assert.equal(inbox.observeTask(task({ seq: 9 }), 100), undefined);
  assert.equal(inbox.observeTask(task({ seq: 10 }), 100), undefined);
  assert.equal(inbox.observeTask(task({ seq: 11, state: 'running' }), 100), undefined);
  const result = inbox.observeTask(task({ seq: 12, kind: 'chat', sessionId: 'session-2', appId: 'app-1' }), 101);
  assert.equal(result.kind, 'chat_reply');
  assert.deepEqual(result.target, { kind: 'task', taskId: 'task-1' });
  assert.equal(inbox.observeTask(task({ seq: 12 }), 102), undefined);
  assert.equal(inbox.highWater(), 12);
  assert(!inbox.serialize().includes('private requirement'));
});

test('app task never maps through a chat session, actionable failure stays private', () => {
  const inbox = new NotificationInbox();
  const result = inbox.observeTask(task({ seq: 1, kind: 'create', sessionId: 'session-2',
    appId: 'app-1', state: 'failed', error: { code: 'E_AUTH_REQUIRED', message: 'private credential' } }), 10);
  assert.equal(result.kind, 'task_action_required');
  assert.deepEqual(result.target, { kind: 'task', taskId: 'task-1' });
  assert(!inbox.serialize().includes('private credential'));
});

test('chat failure and interruption preserve their wording and open their task', () => {
  const inbox = new NotificationInbox();
  const failed = inbox.observeTask(task({ kind: 'chat', sessionId: 'session-2', state: 'failed',
    error: { code: 'E_AUTH_REQUIRED', message: 'secret' } }), 100);
  const interrupted = inbox.observeTask(task({ kind: 'chat', sessionId: 'session-2', seq: 2,
    state: 'interrupted' }), 101);
  assert.equal(failed.kind, 'chat_failed');
  assert.equal(failed.title, '聊天回复暂未完成');
  assert.equal(interrupted.kind, 'chat_interrupted');
  assert.deepEqual(interrupted.target, { kind: 'task', taskId: 'task-1' });
});

test('read state and critical event IDs survive restart and refused OS permission', () => {
  const inbox = new NotificationInbox();
  const event = { id: 'grant-1', kind: 'authorization_expiring',
    target: { kind: 'settings', section: 'connection' } };
  assert(inbox.observeEvent(event, 200));
  assert.equal(inbox.unreadCount(), 1);
  assert(inbox.setDelivery('event:grant-1', 'denied'));
  assert(inbox.markRead('event:grant-1'));
  const reopened = new NotificationInbox();
  assert(reopened.restore(inbox.serialize()));
  assert.equal(reopened.unreadCount(), 0);
  assert.equal(reopened.get('event:grant-1').delivery, 'denied');
  assert.equal(reopened.observeEvent(event, 201), undefined);
});

test('damaged inbox does not erase prior state; old events remain suppressed after trim', () => {
  const inbox = new NotificationInbox();
  inbox.observeTask(task({ seq: 2 }), 200);
  const saved = inbox.serialize();
  assert.equal(inbox.restore('{broken'), false);
  assert.equal(inbox.serialize(), saved);
  for (let seq = 3; seq <= 250; seq++) inbox.observeTask(task({ seq }), 200 + seq);
  assert.equal(inbox.list().length, 200);
  assert.equal(inbox.observeTask(task({ seq: 2 }), 500), undefined);
});

test('remote notification clicks stay read when task synchronization arrives later, including after restart', () => {
  const inbox=new NotificationInbox();assert.equal(inbox.markRead('task:20'),true);
  assert.equal(inbox.markRead('task:20'),false);assert.equal(inbox.markRead('../bad'),false);
  const next=new NotificationInbox();assert(next.restore(inbox.serialize()));
  assert.equal(next.observeTask(task({seq:20,kind:'chat',sessionId:'chat-a'}),300).read,true);
  assert.equal(next.unreadCount(),0);
  assert.equal(JSON.parse(next.serialize()).pendingReadIds.length,0);
  assert.equal(next.observeTask(task({seq:21,kind:'chat',sessionId:'chat-b'}),301).read,false);
  assert.equal(next.unreadCount(),1);
});
