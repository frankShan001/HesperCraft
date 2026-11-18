import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationStatus, notificationQueueSummary } from '../entry/src/main/ets/model/NotificationStatus.ts';
import { WorkspaceModel } from '../entry/src/main/ets/model/Workspace.ts';

test('registered push remains unverified and inbox is independent', () => {
  const status=notificationStatus(true,true,false,'PUSH_REGISTERED');
  assert.match(status.local,/站内通知.*同步/);
  assert.match(status.local,/系统权限/);
  assert.match(status.remote,/实际送达仍需验证/);
  assert.equal(status.code,'PUSH_REGISTERED');
});

test('disabled and offline unregistration do not claim cloud closure', () => {
  const status=notificationStatus(false,false,true,'E_PUSH_UNREGISTER_WAIT');
  assert.match(status.local,/仍可查看/);
  assert.match(status.remote,/关闭请求尚未同步/);
  assert.match(status.connection,/未连接.*同步/);
  assert.equal(status.code,'E_PUSH_UNREGISTER_WAIT');
});

test('remote preference migration and identity failure give distinct repair steps', () => {
  const disabled = notificationStatus(true, true, false, 'PUSH_DISABLED');
  assert.match(disabled.remote, /重新同步远程通知/);
  const identity = notificationStatus(true, true, false, 'E_PUSH_IDENTITY');
  assert.match(identity.remote, /身份验证/);
  assert.match(identity.remote, /保留原包名和签名/);
  assert.doesNotMatch(identity.remote, /已具备尝试条件/);
});

test('service credentials, rights and device token give distinct next steps', () => {
  assert.match(notificationStatus(true,true,false,'E_PUSH_CONFIG_MISSING').remote,/服务账号/);
  assert.match(notificationStatus(true,true,false,'E_PUSH_SERVICE_ACCOUNT').remote,/服务账号/);
  assert.match(notificationStatus(true,true,false,'E_PUSH_CONFIG_INVALID').remote,/权益/);
  assert.match(notificationStatus(true,true,false,'E_PUSH_RIGHTS').remote,/权益/);
  assert.match(notificationStatus(true,true,false,'E_PUSH_TOKEN').remote,/令牌/);
  assert.match(notificationStatus(true,true,false,'E_PUSH_NOTIFICATION_PERMISSION').remote,/系统设置/);
});

test('unknown codes stay available while unsafe input is not displayed', () => {
  assert.equal(notificationStatus(true,false,false,'E_PUSH_NEW_STATUS').code,'E_PUSH_NEW_STATUS');
  assert.equal(notificationStatus(true,false,false,'E_WORKSPACE_OFFLINE').code,'E_WORKSPACE_OFFLINE');
  assert.equal(notificationStatus(true,false,false,'secret value').code,'E_PUSH_UNAVAILABLE');
  assert.match(notificationStatus(true,false,false,'E_PUSH_NEW_STATUS').connection,/未连接/);
});

test('restored state divergence directs the owner to consistent recovery', () => {
  const status=notificationStatus(true,true,false,'E_PUSH_STATE_DIVERGED');
  assert.match(status.remote,/不一致.*暂停/);
  assert.match(status.remote,/不要单独删除/);
});

test('queue counts are bounded diagnostics and do not claim device delivery', () => {
  assert.match(notificationQueueSummary({pending:3,dead:1}),/待处理 3 条，未成功 1 条/);
  assert.match(notificationQueueSummary({pending:0,dead:0}),/不代表手机已收取/);
  for(const value of [{},{pending:-1,dead:0},{pending:1.5,dead:0},{pending:1000,dead:1},
    {pending:Infinity,dead:0},{pending:'3',dead:0}]) assert.equal(notificationQueueSummary(value),'');
});

test('late registration cannot replace a newer notification check or revoke response', () => {
  const model=new WorkspaceModel();
  const registration=model.request('notifications.register',{enabled:true,pushToken:'fixture-token'},'push');
  const check=model.request('notifications.status',{},'push');
  assert.equal(model.accept({version:1,requestId:registration,op:'notifications.register',ok:true}),false);
  const revoke=model.request('notifications.unregister',{},'push');
  assert.equal(model.accept({version:1,requestId:check,op:'notifications.status',ok:true}),false);
  assert.equal(model.accept({version:1,requestId:revoke,op:'notifications.unregister',ok:true}),true);
});
