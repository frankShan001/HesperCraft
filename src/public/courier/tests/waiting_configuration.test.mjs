import test from 'node:test';
import assert from 'node:assert/strict';
import { Conversation, stageLabel } from '../entry/src/main/ets/model/Conversation.ts';
import { canCancelWorkspaceTask, taskOutcome, taskNext } from '../entry/src/main/ets/model/Workspace.ts';
import { NotificationInbox } from '../entry/src/main/ets/model/NotificationInbox.ts';

test('waiting task remains the same resumable-by-configuration operation',()=>{
  const task={state:'waiting_configuration',stage:'waiting_configuration',kind:'create',errorCode:'E_APP_SIGNING_NOT_READY'};
  assert.equal(canCancelWorkspaceTask(task),true);
  assert.match(taskOutcome(task),/操作已保留/);
  assert.match(taskNext(task),/继续同一个操作/);
  assert.match(stageLabel(task.stage),/等待/);
  const inbox=new NotificationInbox();
  const notice=inbox.observeTask({version:1,ownerId:'owner',deviceId:'device',taskId:'t',requestId:'r',
    text:'input',seq:1,state:task.state,kind:'create',appId:'app'},100);
  assert.equal(notice.kind,'task_action_required');
});

test('application receipt accepts waiting then continues without manufacturing chat',()=>{
  const conversation=new Conversation();
  const chat={version:1,ownerId:'owner',deviceId:'device',taskId:'parent',requestId:'r',text:'做一个应用',
    kind:'chat',sessionId:'s',seq:1,state:'succeeded',stage:'succeeded',summary:'已受理',
    operations:[{taskId:'child',appId:'a',kind:'create',state:'queued',seq:1}]};
  assert.equal(conversation.applyTask(chat,'12:00'),true);
  const child={...chat,taskId:'child',requestId:'child-r',kind:'create',appId:'a',sessionId:undefined,
    seq:2,state:'waiting_configuration',stage:'waiting_configuration',error:{code:'E_DEVICE_OFFLINE',message:''}};
  assert.equal(conversation.applyTask(child,'12:01'),true);
  assert.equal(conversation.messages.length,2);
  assert.equal(conversation.messages[1].operations[0].state,'waiting_configuration');
  assert.equal(conversation.applyTask({...child,seq:3,state:'queued',stage:'queued'},'12:02'),true);
  assert.equal(conversation.messages[1].operations[0].state,'queued');
});
