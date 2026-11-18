import test from 'node:test';
import assert from 'node:assert/strict';
import { newestTasks, taskKindLabel, taskTriggerLabel, mergedInstallationRecords } from '../entry/src/main/ets/model/TaskRecords.ts';
import { WorkspaceModel } from '../entry/src/main/ets/model/Workspace.ts';

test('task creation order does not jump when an older task gets new progress', () => {
  const items = [{taskId:'old',createdAt:'2026-11-09T00:00:00Z',createdSeq:1,seq:999},
    {taskId:'new',createdAt:'2026-11-10T00:00:00Z',createdSeq:2,seq:3}];
  assert.deepEqual(newestTasks(items).map(x=>x.taskId),['new','old']);
  assert.equal(items[0].taskId,'old');
  assert.equal(taskKindLabel('chat'),'助手对话');
  assert.equal(taskTriggerLabel('assistant'),'助手自动发起');
});

test('installation evidence joins by task without collapsing two installs of one version', () => {
  const tasks=[{taskId:'first',kind:'external_install',state:'succeeded',updatedAt:'2026-11-12T06:19:00Z'},
    {taskId:'second',kind:'workspace_install',state:'succeeded',updatedAt:'2026-11-12T19:32:00Z'},
    {taskId:'failed',kind:'workspace_install',state:'failed',updatedAt:'2026-11-13T01:00:00Z',errorCode:'E_DEVICE_OFFLINE'}];
  const sourceRef={id:'source-one',repository:'https://gitcode.com/example/drink',commit:'a'.repeat(40),subPath:''};
  const versions=tasks.slice(0,2).map(task=>({taskId:task.taskId,versionName:'1.0.1',versionCode:1000001,
    at:task.updatedAt,origin:'external',sourceRef}));
  const before=JSON.stringify([tasks,versions]);
  const records=mergedInstallationRecords(tasks,versions);
  assert.deepEqual(records.map(row=>row.key),['failed','second','first']);
  assert.equal(records.length,3);
  assert.equal(records[0].item.state,'failed');assert.equal(records[0].verification,undefined);
  assert.equal(records[1].item.kind,'workspace_install');
  assert.equal(records[1].verification.versionCode,1000001);
  assert.equal(records[1].verification.sourceRef.commit,'a'.repeat(40));
  assert.equal(records[2].item.kind,'external_install');
  assert.equal(JSON.stringify([tasks,versions]),before);
});

test('installation records tolerate independent reads and retain older verification-only tasks', () => {
  const task={taskId:'recent',kind:'improve',state:'running',updatedAt:'2026-11-15T00:00:00Z'};
  const verification={taskId:'older',versionName:'1.0.1',versionCode:1000001,at:'2026-11-12T00:00:00Z'};
  assert.equal(mergedInstallationRecords([task],[])[0].verification,undefined);
  const first=mergedInstallationRecords([],[verification]);
  assert.equal(first.length,1);assert.equal(first[0].item.taskId,'older');
  const merged=mergedInstallationRecords([task],[verification,verification]);
  assert.equal(merged.length,2);assert.equal(merged[1].verification,verification);
  assert.deepEqual(mergedInstallationRecords([],[]),[]);
});

test('newest-first older pages keep generation and are rejected after changing filters', () => {
  const model = new WorkspaceModel();
  const first=model.request('tasks.list',{order:'desc',limit:20});
  const older=model.request('tasks.list',{order:'desc',beforeSeq:40,limit:20});
  assert.equal(model.isPage(older),true);
  assert.equal(model.accept({requestId:first,op:'tasks.list',version:1,ok:true}),true);
  model.request('tasks.list',{order:'desc',query:'计时',limit:20});
  assert.equal(model.accept({requestId:older,op:'tasks.list',version:1,ok:true}),false);
});
