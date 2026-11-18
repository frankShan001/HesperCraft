import assert from 'node:assert/strict';
import test from 'node:test';
import * as NodeManagement from '../entry/src/main/ets/model/NodeManagement.ts';

test('AGC phone view projects only safe status and never calls project access signing success', () => {
  const status=NodeManagement.checkedAgcStatus({configured:true,state:'ready',projectSelected:true,
    checkedAt:'2026-11-04T18:30:00Z',clientSecret:'must-not-render',clientId:'private-id',token:'secret'});
  assert.deepEqual(Object.keys(status).sort(),['checkedAt','configured','projectSelected','state']);
  assert.equal(NodeManagement.nodeAgcLabel(status),'AGC 项目访问已验证');
  assert.equal(NodeManagement.nodeAgcLabel(undefined),'签名状态待检查');
  assert(!JSON.stringify(status).includes('secret'));
  assert.throws(()=>NodeManagement.checkedAgcStatus({configured:false,state:'ready',projectSelected:false}),/E_NODE_AGC_RESPONSE/);
  assert.equal(new URL(NodeManagement.NODE_CONSOLE_URL).port,'9443');
});

test('first use creates a missing HUKS key before exporting it; later use reuses it', async () => {
  let exists = false;
  const calls = [];
  const provider = {
    async hasKey() { calls.push('has'); return exists; },
    async generate() { calls.push('generate'); exists = true; },
    async exportPublic() {
      calls.push('export');
      assert.equal(exists, true);
      return new Uint8Array([1, 2, 3]);
    }
  };
  assert.deepEqual(await NodeManagement.ensureNodePublicKey(provider), new Uint8Array([1, 2, 3]));
  assert.deepEqual(calls, ['has', 'generate', 'export']);
  calls.length = 0;
  assert.deepEqual(await NodeManagement.ensureNodePublicKey(provider), new Uint8Array([1, 2, 3]));
  assert.deepEqual(calls, ['has', 'export']);
});

test('node grant accepts only the fixed endpoint, matching node and short expiry', () => {
  const now = Date.now();
  const grant = { version: 1, nodeId: 'node-1', apiBase: NodeManagement.NODE_API_BASE,
    token: 'A'.repeat(43), expiresAt: new Date(now + 60 * 60 * 1000).toISOString() };
  assert.equal(NodeManagement.validNodeGrant(grant, 'node-1', now), true);
  assert.equal(NodeManagement.validNodeGrant({ ...grant, apiBase: 'http://10.0.0.1/' }, 'node-1', now), false);
  assert.equal(NodeManagement.validNodeGrant({ ...grant, expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString() }, 'node-1', now), false);
  assert.equal(NodeManagement.validNodeGrant(grant, 'node-2', now), false);
});

test('v2 management authorization survives time passing and remains node-bound', () => {
  const now=Date.now();
  const grant={version:2,nodeId:'node-1',apiBase:NodeManagement.NODE_API_BASE,token:'A'.repeat(43),expiresAt:null};
  assert.equal(NodeManagement.validNodeGrant(grant,'node-1',now+365*86400000),true);
  assert.equal(NodeManagement.validNodeGrant(grant,'node-2',now),false);
  assert.equal(NodeManagement.validNodeGrant({...grant,version:1},'node-1',now),false);
  assert.equal(NodeManagement.validNodeGrant({...grant,version:2,expiresAt:'invalid'},'node-1',now),false);
});

test('installed and completed jobs do not imply readiness', () => {
  assert.equal(NodeManagement.nodeInstallLabel({ nodeInstalled: null }), '安装状态未知');
  assert.equal(NodeManagement.nodeInstallLabel({ nodeInstalled: true, nodeVersionVerified: false }), '已安装，版本未核实');
  assert.match(NodeManagement.nodeJobLabel({ state: 'succeeded' }), /仍需核验/);
});

test('node status uses plain language without claiming unknown services or unverified AI ready', () => {
  const snapshot = { health: 'ok', foreman: 'inactive', relay: 'unknown', device: 'unknown',
    setupState: 'awaiting_cli_selection', aiStatus: 'not_configured' };
  assert.equal(NodeManagement.nodeServiceLabel(snapshot.health), '运行中');
  assert.equal(NodeManagement.nodeServiceLabel(snapshot.foreman), '未启动');
  assert.equal(NodeManagement.nodeServiceLabel(snapshot.relay), '待检查');
  assert.equal(NodeManagement.nodeDeviceLabel(snapshot.device), '待检查');
  assert.equal(NodeManagement.nodeAiLabel(snapshot), '尚未启用');
  assert.match(NodeManagement.nodeAiNext(snapshot), /选择一个 AI 工具/);
  assert.equal(NodeManagement.nodeAiLabel(snapshot, 'waiting'), '待授权');
  assert.equal(NodeManagement.nodeAuthorizationLabel('waiting'), '等待完成官方登录');
  snapshot.setupState = 'awaiting_validation';
  snapshot.aiStatus = 'configured';
  assert.equal(NodeManagement.nodeAiLabel(snapshot), '待验证');
  snapshot.setupState = 'ready';
  assert.equal(NodeManagement.nodeAiLabel(snapshot), '待检查');
  snapshot.aiStatus = 'ready';
  assert.equal(NodeManagement.nodeAiLabel(snapshot), '可用');
});

test('only a verified recipe or legacy catalog entry can produce a plan', () => {
  assert.equal(NodeManagement.canPlanNodeTool({ supportTier: 'installed_recipe' }), true);
  assert.equal(NodeManagement.canPlanNodeTool({ supportTier: undefined }), true);
  assert.equal(NodeManagement.canPlanNodeTool({ supportTier: 'manual_guided' }), false);
  assert.equal(NodeManagement.canPlanNodeTool({ supportTier: 'not_compatible' }), false);
  assert.equal(NodeManagement.canPlanNodeTool({ supportTier: 'unknown_future_tier' }), false);
});

test('official CodeBuddy login accepts only the exact HTTPS host', () => {
  assert.equal(NodeManagement.officialCodeBuddyUrl('https://copilot.tencent.com/login?code=abc'), true);
  for (const value of ['http://copilot.tencent.com/login', 'https://copilot.tencent.com.evil.test/login',
    'https://user@copilot.tencent.com/login', 'https://copilot.tencent.com:8443/login',
    'https://copilot.tencent.com/login#fragment']) {
    assert.equal(NodeManagement.officialCodeBuddyUrl(value), false, value);
  }
});

test('selected tools restore verified authorization without inheriting another tools account',()=>{
 const snapshot={activeToolId:'codebuddy',activeProfileId:'account-codebuddy',setupAuthorization:'authorized',setupState:'ready'};
 const tool={id:'codebuddy',nodeInstalled:true};
 assert.equal(NodeManagement.nodeToolAuthorized(snapshot,tool),true);
 assert.equal(NodeManagement.nodeToolState(tool,snapshot),'已授权 · 可用');
 assert.equal(NodeManagement.nodeToolAuthorized(snapshot,{id:'codex'}),false);
 assert.equal(NodeManagement.nodeToolState({id:'codex',nodeInstalled:true},snapshot),'已安装 · 配置状态待检查');
});
