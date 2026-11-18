import test from 'node:test';
import assert from 'node:assert/strict';
import { validWorkspaceOperation, validActionErrorTarget } from '../entry/src/main/ets/model/WorkspaceProtocol.ts';

test('workspace operation guard accepts notification requests and results, with bounded syntax', () => {
  for (const op of ['notifications.status','notifications.register','notifications.unregister','tasks.get','assistant.capabilities','sessions.configure',
    'packages.pending','packages.prepare','packages.ready','packages.install','devices.list','devices.remove','apps.install'])
    assert.equal(validWorkspaceOperation(op), true);
  for (const op of ['admin.status','notifications.status.more','notifications.','notifications.'+'x'.repeat(33),'notifications.1'])
    assert.equal(validWorkspaceOperation(op), false);
});

test('chat and improve errors require requestId and reject taskId; resume is task scoped', () => {
  for (const action of ['chat','improve']) {
    assert.equal(validActionErrorTarget(action,'req-1'),true);
    assert.equal(validActionErrorTarget(action,'req-1','task-1'),false);
    assert.equal(validActionErrorTarget(action,undefined),false);
    assert.equal(validActionErrorTarget(action,'../bad'),false);
  }
  assert.equal(validActionErrorTarget('resume',undefined,'task-1'),true);
  assert.equal(validActionErrorTarget('resume','req-1','task-1'),false);
  assert.equal(validActionErrorTarget('unknown','req-1'),false);
});
