import test from 'node:test';
import assert from 'node:assert/strict';
import { heartbeatExpired, foregroundProbeExpired, foregroundProbeDecision, resumeSyncIsCurrent, nextReconnectDelay,
  HEARTBEAT_TIMEOUT_MS, MAX_RECONNECT_DELAY_MS, FOREGROUND_DEFER_LIMIT_MS } from '../entry/src/main/ets/model/ConnectionPolicy.ts';

test('heartbeat expires only after a real missing response', () => {
  assert.equal(heartbeatExpired(100000, 0), false);
  assert.equal(heartbeatExpired(100000, 100000 - HEARTBEAT_TIMEOUT_MS), false);
  assert.equal(heartbeatExpired(100001, 100000 - HEARTBEAT_TIMEOUT_MS), true);
});

test('a foreground probe requires a new PONG', () => {
  assert.equal(foregroundProbeExpired(500, 499), true);
  assert.equal(foregroundProbeExpired(500, 500), true);
  assert.equal(foregroundProbeExpired(500, 501), false);
});

test('an idle HDC session does not suppress cloud probe and busy send has a bounded defer', () => {
  assert.equal(foregroundProbeDecision(0, false, 0), 'probe');
  assert.equal(foregroundProbeDecision(1, false, 0), 'defer');
  assert.equal(foregroundProbeDecision(0, true, FOREGROUND_DEFER_LIMIT_MS - 1), 'defer');
  assert.equal(foregroundProbeDecision(0, true, FOREGROUND_DEFER_LIMIT_MS), 'reconnect');
});

test('resume sync rejects stale socket, stale recovery epoch, and offline completion', () => {
  assert.equal(resumeSyncIsCurrent(2, 4, false, true, 2, 4, true), true);
  assert.equal(resumeSyncIsCurrent(1, 4, false, true, 2, 4, true), false);
  assert.equal(resumeSyncIsCurrent(2, 3, false, true, 2, 4, true), false);
  assert.equal(resumeSyncIsCurrent(2, 4, true, false, 2, 4, true), false);
  assert.equal(resumeSyncIsCurrent(2, 4, false, true, 2, 4, false), false);
});

test('reconnect delay grows with a cap', () => {
  assert.deepEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000].map(nextReconnectDelay),
    [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.equal(nextReconnectDelay(0), 2000);
  assert.equal(nextReconnectDelay(100000), MAX_RECONNECT_DELAY_MS);
});
