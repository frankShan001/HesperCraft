import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestOutbox, RequestOutcomeGuard, sendAfterPersist,
  MAX_AUTO_ATTEMPTS, MIN_RETRY_INTERVAL_MS } from '../entry/src/main/ets/model/RequestOutbox.ts';

test('uncertain create resends only the same durable request with at most three automatic attempts', () => {
  const first = new RequestOutbox();
  first.create('request-123-1', '做一个计时器');
  assert.equal(first.markAttempt(1000), true);
  const restored = new RequestOutbox();
  restored.restore(first.serialize());
  assert.deepEqual(restored.pending, first.pending);
  assert.equal(restored.markAttempt(1000 + MIN_RETRY_INTERVAL_MS - 1), false);
  assert.equal(restored.markAttempt(1000 + MIN_RETRY_INTERVAL_MS), true);
  assert.equal(restored.markAttempt(1000 + MIN_RETRY_INTERVAL_MS * 2), true);
  assert.equal(restored.pending.autoAttempts, MAX_AUTO_ATTEMPTS);
  assert.equal(restored.markAttempt(1000 + MIN_RETRY_INTERVAL_MS * 3), false);
  assert.equal(restored.pending.requestId, 'request-123-1');
  assert.equal(restored.markAttempt(1000 + MIN_RETRY_INTERVAL_MS * 3, true), true);
  assert.equal(restored.pending.requestId, 'request-123-1');
  restored.clear('different-id');
  assert.ok(restored.pending);
  restored.clear('request-123-1');
  assert.equal(restored.pending, undefined);
});

test('improve payload and old uncertain history preserve the original base task', () => {
  const outbox = new RequestOutbox();
  outbox.create('request-456-2', '加一个暂停按钮', 'task-7');
  outbox.markAttempt(100);
  const restored = new RequestOutbox();
  restored.restore(outbox.serialize());
  assert.equal(restored.pending.baseTaskId, 'task-7');
  assert.equal(restored.pending.text, '加一个暂停按钮');
  const old = new RequestOutbox();
  old.restoreUnconfirmed('request-legacy', '原需求', 'task-6');
  assert.equal(old.pending.autoAttempts, MAX_AUTO_ATTEMPTS);
  assert.equal(old.markAttempt(1000), false);
  assert.equal(old.markAttempt(1000, true), true);
});

test('malformed persisted outbox cannot trigger a send', () => {
  const outbox = new RequestOutbox();
  outbox.restore('{"requestId":"../escape","text":"hello","baseTaskId":"","autoAttempts":1,"manualAttempts":0,"lastAttemptAt":100}');
  assert.equal(outbox.pending, undefined);
  outbox.restore('{"requestId":"request-1","text":"hello","baseTaskId":"","autoAttempts":99,"manualAttempts":0,"lastAttemptAt":100}');
  assert.equal(outbox.pending, undefined);
});

test('blocked persistence plus explicit rejection invalidates in-flight replay before send', async () => {
  const outbox = new RequestOutbox();
  outbox.create('request-race', '需求');
  outbox.markAttempt(1000);
  const candidate = outbox.pending;
  const outcome = new RequestOutcomeGuard();
  outcome.watch(candidate.requestId);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let sent = 0;
  let failed = false;
  let durable = '';
  let saving = Promise.resolve();
  const save = () => {
    const raw = outbox.serialize();
    saving = saving.then(async () => { if (raw !== 'null') await gate; durable = raw; });
    return saving;
  };
  const replay = sendAfterPersist(save,
    () => outbox.pending === candidate && !failed && !outcome.hasResult(candidate.requestId),
    () => { sent++; return true; });
  outcome.observe(candidate.requestId);
  failed = true;
  outbox.clear(candidate.requestId);
  const rejectedSave = save();
  release();
  assert.equal(await replay, false);
  await rejectedSave;
  assert.equal(sent, 0);
  assert.equal(outbox.serialize(), 'null');
  assert.equal(durable, 'null');
  assert.equal(outcome.hasResult(candidate.requestId), true);
});

test('queued rejection during a blocked replay persists failed state after replay is cancelled', async () => {
  const outbox = new RequestOutbox();
  outbox.create('request-queued', '需求');
  const candidate = outbox.pending;
  const guard = new RequestOutcomeGuard();
  guard.watch(candidate.requestId);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let durableOutbox = '';
  let durableFailed = false;
  let failed = false;
  let sent = 0;
  const replay = sendAfterPersist(async () => {
    await gate;
    durableOutbox = outbox.serialize();
  }, () => outbox.pending === candidate && !guard.hasResult(candidate.requestId) && !failed,
  () => { sent++; return true; });
  guard.observe(candidate.requestId); // Wire callback, before UI processing.
  const rejection = replay.then(() => {
    failed = true;
    outbox.clear(candidate.requestId);
    durableOutbox = outbox.serialize();
    durableFailed = failed;
  });
  release();
  assert.equal(await replay, false);
  await rejection;
  assert.equal(sent, 0);
  assert.equal(durableOutbox, 'null');
  assert.equal(durableFailed, true);
});

test('unrelated task flood cannot evict the watched rejection marker', () => {
  const guard = new RequestOutcomeGuard();
  guard.watch('request-race');
  guard.observe('request-race');
  for (let i = 0; i < 1000; i++) guard.observe(`other-${i}`);
  assert.equal(guard.hasResult('request-race'), true);
  guard.watch('request-new');
  assert.equal(guard.hasResult('request-race'), false);
});
