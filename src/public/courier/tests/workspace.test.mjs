import test from 'node:test';
import { deviceName, deviceDescription } from '../entry/src/main/ets/model/ConnectedDevices.ts';
import assert from 'node:assert/strict';

test('device names use real metadata and distinguish old unnamed devices without exposing full identifiers',()=>{
 const device={deviceId:'device-123456789',name:'原有设备',type:'phone',current:false,connection:'offline'};
 assert.equal(deviceName(device),'未提供名称 · 456789');
 assert.equal(deviceName({...device,model:'ABC-AL00'}),'ABC-AL00');
 assert.equal(deviceName({...device,name:'我的手机',model:'ABC-AL00'}),'我的手机');
 assert.equal(deviceDescription({...device,name:'我的手机',model:'ABC-AL00',current:true}),'当前设备 · 手机 · ABC-AL00 · 456789');
});
import { WorkspaceModel, safeSourceMediaUrl, mergeAssistantTools, timelineFacts, rankingStatisticsTime } from '../entry/src/main/ets/model/Workspace.ts';

test('identical active reads coalesce without combining channels, pages, force refreshes or writes',()=>{
 const model=new WorkspaceModel();const id=model.request('apps.get',{appId:'one'});
 assert.equal(model.inFlight('apps.get',{appId:'one'}),id);
 assert.equal(model.inFlight('apps.get',{appId:'two'}),'');
 assert.equal(model.inFlight('apps.get',{appId:'one',force:true}),'');
 assert.equal(model.inFlight('apps.get',{appId:'one'},'other'),'');
 model.request('apps.get',{appId:'two'});assert.equal(model.inFlight('apps.get',{appId:'one'}),'');
 model.request('apps.install',{appId:'one'});assert.equal(model.inFlight('apps.install',{appId:'one'}),'');
 const page=model.request('catalog.list',{cursor:'20',limit:20});assert.equal(model.inFlight('catalog.list',{cursor:'40',limit:20}),'');
 model.cancel(page);assert.equal(model.inFlight('catalog.list',{cursor:'20',limit:20}),'');
});

test('ranking statistics show actual metric observation times, including retained cached values', () => {
  const old = '2026-11-14T12:20:00Z', recent = '2026-11-15T01:30:00Z';
  const items = [{repositoryMetrics:{stars:12,downloads:5,checkedAt:recent,starsCheckedAt:old}},
    {repositoryMetrics:{stars:8,downloads:2,checkedAt:recent}}];
  assert.equal(rankingStatisticsTime(items,'stars'),'统计时间：'+localEventTime(old)+' 至 '+localEventTime(recent));
  assert.equal(rankingStatisticsTime(items,'downloads'),'统计时间：'+localEventTime(recent));
  assert.equal(rankingStatisticsTime([{repositoryMetrics:{stars:1,downloads:0,checkedAt:'invalid'}}],'stars'),'统计时间未提供');
  assert.equal(rankingStatisticsTime([],'stars'),'统计时间未提供');
});

test('assistant pages merge tools without mutating the published list or duplicating models', () => {
  const old = [{toolId:'a',name:'A',available:true,models:[{model:'m1',name:'One',profileId:'p1'}]}];
  const merged = mergeAssistantTools(old,[{toolId:'a',name:'A',available:true,models:[
    {model:'m1',name:'One',profileId:'p1'},{model:'m2',name:'Two',profileId:'p2'}]},
    {toolId:'b',name:'B',available:false,models:[]}]);
  assert.equal(old[0].models.length,1);
  assert.deepEqual(merged[0].models.map(model=>model.model),['m1','m2']);
  assert.equal(merged.length,1);
});

test('repository preview URLs allow public image hosts and reject credentials, private hosts and scripts',()=>{
  assert.equal(safeSourceMediaUrl('https://raw.gitcode.com/owner/repo/blobs/abc/icon.png'),'https://raw.gitcode.com/owner/repo/blobs/abc/icon.png');
  for(const url of ['https://127.0.0.1/icon.png','https://raw.gitcode.com.evil.example/icon.png','https://user:secret@raw.gitcode.com/icon.png','https://raw.gitcode.com/icon.svg','https://raw.gitcode.com/icon.png?token=secret','http://raw.gitcode.com/icon.png'])assert.equal(safeSourceMediaUrl(url),'');
});

test('workspace replies must match an outstanding request and operation', () => {
  const model = new WorkspaceModel();
  const id = model.request('apps.list');
  assert.equal(model.accept({ version: 1, requestId: id, op: 'tasks.list', ok: true }), false);
  assert.equal(model.accept({ version: 1, requestId: id, op: 'apps.list', ok: true }), true);
  assert.equal(model.accept({ version: 1, requestId: id, op: 'apps.list', ok: true }), false);
});

test('native streams resume cached cursors across session switches and discard late old polls', () => {
  const model=new WorkspaceModel(),op='conversation.events',channel='conversation-read';
  const first=model.request(op,{sessionId:'one',afterSeq:30},channel);
  assert.equal(model.accept({version:1,requestId:first,op,ok:true}),true);
  const stale=model.request(op,{sessionId:'one',afterSeq:35},channel);
  const second=model.request(op,{sessionId:'two',afterSeq:75},channel);
  assert.equal(model.accept({version:1,requestId:stale,op,ok:true}),false);
  assert.equal(model.accept({version:1,requestId:second,op,ok:true}),true);
  const resumed=model.request(op,{sessionId:'one',afterSeq:35},channel);
  assert.equal(model.accept({version:1,requestId:resumed,op,ok:true}),true);
});

test('library filters and application categories keep pagination scoped', () => {
  for (const [op, field, first, second] of [['apps.library', 'filter', 'all', 'collected'], ['catalog.list', 'category', 'games', 'utilities']]) {
    const model = new WorkspaceModel();
    model.request(op, {[field]: first});
    const oldPage = model.request(op, {[field]: first, cursor: '20'});
    const current = model.request(op, {[field]: second});
    assert.equal(model.accept({version: 1, requestId: oldPage, op, ok: true}), false);
    assert.equal(model.accept({version: 1, requestId: current, op, ok: true}), true);
    const wrongCursor = model.request(op, {[field]: first, cursor: '20'});
    assert.equal(model.accept({version: 1, requestId: wrongCursor, op, ok: true}), false);
  }
});
test('cancelled and malformed results do not become data', () => {
  const model = new WorkspaceModel();
  const id = model.request('apps.list'); model.cancel(id);
  assert.equal(model.accept({ version: 1, requestId: id, op: 'apps.list', ok: true }), false);
  assert.deepEqual(model.parse('{'), {});
  assert.deepEqual(model.parse('{"items":[]}'), { items: [] });
});

test('timeline evidence is rendered as facts, not JSON', () => {
  const model = new WorkspaceModel();
  const text = model.describe({ items: [{ seq: 2, stage: 'checking', detail: {
    fileCount: 1, changes: { modified: ['entry/src/main.ets'] }
  } }] });
  assert.match(text, /文件数：1/);
  assert.match(text, /修改：entry\/src\/main\.ets/);
  assert.doesNotMatch(text, /\{"/);
});
test('timeline facts show only present nonnegative integer evidence', () => {
  assert.equal(timelineFacts({fileCount:0,attempt:2,artifactBytes:1024}), '文件数：0\n尝试次数：2\n产物大小：1 KB（1,024 字节）');
  assert.equal(timelineFacts({artifactBytes:346587}), '产物大小：338.5 KB（346,587 字节）');
  assert.equal(timelineFacts({artifactBytes:1048576}), '产物大小：1 MB（1,048,576 字节）');
  assert.equal(timelineFacts({artifactBytes:0}), '产物大小：0 字节');
  assert.equal(timelineFacts({artifactBytes:NaN}), '');
  assert.equal(timelineFacts({fileCount:-1,attempt:1.5}), '');
  assert.equal(timelineFacts(undefined), '');
});
test('paged results merge without duplicating task IDs', () => {
  const model = new WorkspaceModel();
  assert.deepEqual(model.merge([{ taskId: 'a' }], [{ taskId: 'a' }, { taskId: 'b' }]),
    [{ taskId: 'a' }, { taskId: 'b' }]);
});

test('paged tasks and sessions retain separate identities within one app', () => {
  const model = new WorkspaceModel();
  const firstTask = { appId: 'app-one', taskId: 'task-one', seq: 3 };
  const secondTask = { appId: 'app-one', taskId: 'task-two', seq: 5 };
  assert.deepEqual(model.merge([firstTask], [firstTask, secondTask]), [firstTask, secondTask]);
  const firstSession = { appId: 'app-one', sessionId: 'session-one', seq: 8 };
  const secondSession = { appId: 'app-one', sessionId: 'session-two', seq: 9 };
  assert.deepEqual(model.merge([firstSession], [firstSession, secondSession]), [firstSession, secondSession]);
});

test('paged timeline uses event seq and versions use task ID', () => {
  const model = new WorkspaceModel();
  const firstEvent = { seq: 11, stage: 'generating' };
  const secondEvent = { seq: 12, stage: 'building' };
  assert.deepEqual(model.merge([firstEvent], [firstEvent, secondEvent]), [firstEvent, secondEvent]);
  const firstVersion = { taskId: 'task-one', seq: 18, versionCode: 1000001 };
  const secondVersion = { taskId: 'task-two', seq: 22, versionCode: 1000002 };
  assert.deepEqual(model.merge([firstVersion], [firstVersion, secondVersion]), [firstVersion, secondVersion]);
});

test('fresh list invalidates delayed first and subsequent pages', () => {
  const model = new WorkspaceModel();
  const old = model.request('tasks.list', { query: 'old' });
  const oldPage = model.request('tasks.list', { query: 'old', afterSeq: 10 });
  const fresh = model.request('tasks.list', { query: 'new' });
  assert.equal(model.accept({ version: 1, requestId: old, op: 'tasks.list', ok: true }), false);
  assert.equal(model.accept({ version: 1, requestId: oldPage, op: 'tasks.list', ok: true }), false);
  assert.equal(model.accept({ version: 1, requestId: fresh, op: 'tasks.list', ok: true }), true);
});

test('a cursor from a different query cannot append into the current query', () => {
  const model = new WorkspaceModel();
  model.request('catalog.list', { query: 'new' });
  const stale = model.request('catalog.list', { query: 'old', cursor: 'old-cursor' });
  assert.equal(model.accept({ version: 1, requestId: stale, op: 'catalog.list', ok: true }), false);
});

import { canCancelWorkspaceTask } from '../entry/src/main/ets/model/Workspace.ts';
test('task cancellation follows safe queued and active stages', () => {
  assert.equal(canCancelWorkspaceTask({ state: 'queued' }), true);
  assert.equal(canCancelWorkspaceTask({ state: 'running', stage: 'building' }), true);
  assert.equal(canCancelWorkspaceTask({ state: 'running', stage: 'installing' }), false);
  assert.equal(canCancelWorkspaceTask({ state: 'succeeded' }), false);
});
test('running cancellation acknowledgement remains pending', () => {
  const text = new WorkspaceModel().describe({ task: { state: 'running' }, cancelRequested: true });
  assert.match(text, /等待操作确认/);
  assert.doesNotMatch(text, /状态：已取消/);
});

import { PagedTaskText, workspaceStateLabel } from '../entry/src/main/ets/model/Workspace.ts';
import { sourceChecks, sourceInspectionSummary, sourceInspectionEvidence, canBuildSource,
  canInstallSource } from '../entry/src/main/ets/model/Workspace.ts';
test('fixed source inspection gates build and independent install without claiming safety', () => {
  const checks = { version: 1, commit: 'a'.repeat(40), issues: [{ code: 'E_PERMISSION_REVIEW', severity: 'review',
    ruleId: 'permissions', path: 'entry/module.json5', line: 4, summary: '需要核对权限用途' }],
    facts: { bundleName: 'example.app', versionCode: 1, permissions: ['ohos.permission.INTERNET'], license: 'MIT' },
    evidence: [{ path: 'entry/module.json5', bytes: 42, sha256: 'b'.repeat(64) }],
    scope: { complete: true, scannedFiles: 3, scannedBytes: 100, manifestSha256: 'c'.repeat(64),
      excludedDirectories: ['.git'], unscanned: [], reviewStatus: 'unreviewed' } };
  assert.equal(sourceChecks({ inspection: { checks } }, {}), checks);
  assert.equal(canBuildSource(checks, checks.commit), true);
  assert.equal(canBuildSource(checks, 'd'.repeat(40)), false);
  assert.equal(canInstallSource(checks, checks.commit, { available: true, mode: 'independent-debug' }), true);
  assert.equal(canInstallSource(checks, checks.commit, { available: false, mode: 'independent-debug' }), false);
  assert.equal(canInstallSource(checks, checks.commit, { available: true, mode: 'factory' }), false);
  assert.match(sourceInspectionSummary(checks, checks.commit), /未人工审查/);
  assert.match(sourceInspectionEvidence(checks), /E_PERMISSION_REVIEW/);
  assert.match(sourceInspectionEvidence(checks), /entry\/module.json5:4/);
  assert.equal(canBuildSource({ ...checks, scope: { ...checks.scope, complete: false } }, checks.commit), false);
  assert.equal(canBuildSource({ ...checks, issues: [{ ...checks.issues[0], severity: 'blocker' }] }, checks.commit), false);
  assert.match(sourceInspectionSummary(undefined, checks.commit), /重新检查/);
});
test('original request pages stay scoped to their task and retain full text', () => {
  const reader = new PagedTaskText(); reader.begin('task-a');
  assert.equal(reader.append({ taskId: 'task-a', content: '第一段', nextOffset: 9, hasMore: true }), true);
  assert.equal(reader.append({ taskId: 'task-b', content: '错', nextOffset: 12, hasMore: false }), false);
  assert.equal(reader.append({ taskId: 'task-a', content: '第二段', nextOffset: 18, hasMore: false }), true);
  assert.equal(reader.text, '第一段第二段');
  reader.clear(); assert.equal(reader.text, '');
});
test('request pagination rejects non-advancing and excessive chunks', () => {
  const reader = new PagedTaskText(); reader.begin('task-a');
  assert.equal(reader.append({ taskId: 'task-a', content: 'a', nextOffset: 0, hasMore: true }), false);
  assert.equal(reader.append({ taskId: 'task-a', content: 'a'.repeat(65537), nextOffset: 65537 }), false);
  assert.equal(workspaceStateLabel('succeeded'), '已完成');
});

test('archived session pages cannot enter the active session list', () => {
  const model = new WorkspaceModel();
  const archived = model.request('sessions.list', { archived: true, limit: 20 });
  const oldPage = model.request('sessions.list', { archived: true, afterSeq: 20, limit: 20 });
  const active = model.request('sessions.list', { archived: false, limit: 20 });
  assert.equal(model.accept({ version: 1, requestId: archived, op: 'sessions.list', ok: true }), false);
  assert.equal(model.accept({ version: 1, requestId: oldPage, op: 'sessions.list', ok: true }), false);
  assert.equal(model.accept({ version: 1, requestId: active, op: 'sessions.list', ok: true }), true);
});

import { projectInputError } from '../entry/src/main/ets/model/Workspace.ts';
test('personal source validates name, HTTPS URL and complete pinned commit before sending', () => {
  const commit = 'a'.repeat(40);
  assert.equal(projectInputError('项目', 'https://gitee.com/a/b', commit), '');
  assert.match(projectInputError(' ', 'https://gitee.com/a/b', commit), /E_PROJECT_NAME/);
  assert.match(projectInputError('项目', 'http://gitee.com/a/b', commit), /E_PROJECT_REPOSITORY/);
  assert.match(projectInputError('项目', 'https://gitee.com/a/b?x=1', commit), /E_PROJECT_REPOSITORY/);
  assert.equal(projectInputError('项目', 'https://gitee.com/a/b', commit, 'examples/app'), '');
  assert.match(projectInputError('项目', 'https://gitee.com/a/b', commit, '../app'), /E_PROJECT_PATH/);
  assert.match(projectInputError('项目', 'https://gitee.com/a/b', 'abc'), /E_PROJECT_COMMIT/);
  assert.match(projectInputError('项目', 'https://gitee.com/a/b', 'A'.repeat(40)), /E_PROJECT_COMMIT/);
});

import { workspaceErrorAdvice } from '../entry/src/main/ets/model/Workspace.ts';
test('catalog and sandbox errors give actionable recovery without prescribing one runtime', () => {
  assert.match(workspaceErrorAdvice('E_CATALOG_NOT_FOUND'), /撤回/);
  assert.match(workspaceErrorAdvice('E_SANDBOX_UNAVAILABLE'), /隔离构建环境/);
  assert.doesNotMatch(workspaceErrorAdvice('E_SANDBOX_UNAVAILABLE'), /Docker/);
  assert.equal(workspaceErrorAdvice('E_UNKNOWN'), '');
});
import { externalSource, safeRepositoryUrl, sourceInspectionCode, taskStatus, taskOutcome,
  taskNext, localEventTime, timelineSummary } from '../entry/src/main/ets/model/Workspace.ts';
test('external provenance must be pinned, bounded and safe before display or navigation', () => {
  const sourceRef = { id: 'project-one', repository: 'https://github.com/owner/repo',
    commit: 'a'.repeat(40), subPath: 'examples/app' };
  const item = { origin: 'external', sourceAvailable: false, sourceRef };
  assert.deepEqual(externalSource(item), sourceRef);
  assert.deepEqual(externalSource({ origin: 'external', sourceRef }), sourceRef);
  assert.equal(externalSource({ ...item, sourceAvailable: true }), undefined);
  assert.equal(externalSource({ ...item, origin: 'created' }), undefined);
  assert.equal(externalSource({ ...item, sourceRef: { ...sourceRef, commit: 'bad' } }), undefined);
  assert.equal(externalSource({ ...item, sourceRef: { ...sourceRef, repository: 'https://github.com@evil.test/repo' } }), undefined);
  assert.equal(externalSource({ ...item, sourceRef: { ...sourceRef, repository: 'https://github.com/a/token=secret' } }), undefined);
  assert.equal(externalSource({ ...item, sourceRef: { ...sourceRef, repository: 'https://github.com/' + 'a'.repeat(520) } }), undefined);
  assert.equal(safeRepositoryUrl('javascript:alert(1)'), false);
});
test('uncertain signing and offline delivery have safe, specific next steps', () => {
  assert.match(taskNext({state:'failed',errorCode:'E_AGC_UNCERTAIN'}),/不要重复申请或重建/);
  assert.match(taskNext({state:'interrupted',errorCode:'E_APP_SIGNING_UNCERTAIN'}),/不要重复申请/);
  assert.match(taskNext({state:'failed',errorCode:'E_AGC_CERT_CREATE_REJECTED'}),/不要废除其他证书/);
  assert.match(taskNext({state:'failed',errorCode:'E_DEVICE_OFFLINE',deliveryResumable:true}),/继续交付/);
  assert.match(taskNext({state:'failed',errorCode:'E_DEVICE_OFFLINE',deliveryResumable:false}),/没有可续接/);
  assert.match(taskNext({state:'running',errorCode:'E_AGC_UNCERTAIN'}),/等待操作更新/);
});

test('task headline, local time and inspection reason lead before diagnostic details', () => {
  assert.equal(taskStatus({ state: 'succeeded', stage: 'succeeded' }), '已完成');
  assert.equal(taskStatus({ state: 'running', stage: 'signing' }), '处理中 · 核验签名');
  assert.match(taskOutcome({ state: 'succeeded', kind: 'external_install', versionName: '1.0.0' }), /安装成功/);
  assert.match(taskOutcome({ state: 'succeeded', kind: 'create', versionName: '1.0.2' }), /应用已创建，版本 1.0.2/);
  assert.match(taskNext({ errorCode: 'E_EXTERNAL_INSTALL_UNCERTAIN' }), /不要重复安装/);
  assert.match(localEventTime('2026-11-04T00:00:00.123Z'), /^\d+月\d+日 \d\d:\d\d$/);
  assert.equal(localEventTime('invalid'), '');
  assert.equal(timelineSummary([{stage:'building'},{stage:'building'},{stage:'signing'}]), '构建应用 → 核验签名');
  const checks = { version:1,commit:'a'.repeat(40),issues:[{severity:'blocker',summary:'未找到许可证正文。'}],
    scope:{complete:true,scannedFiles:3,scannedBytes:100} };
  const summary = sourceInspectionSummary(checks, checks.commit);
  assert.match(summary, /^暂不能构建：未找到许可证正文/);
  assert.doesNotMatch(summary, /^E_/);
  assert.equal(sourceInspectionCode(checks, checks.commit), 'E_SOURCE_INSPECT_REQUIRED');
});
test('external installation conflicts and post-install cleanup have distinct guidance', () => {
  assert.match(workspaceErrorAdvice('E_EXTERNAL_INSTALL_BUSY'), /操作中心/);
  assert.match(workspaceErrorAdvice('E_EXTERNAL_INSTALL_UNCERTAIN'), /确认前不要重复安装/);
  assert.match(workspaceStateLabel('cleanup_warning'), /临时文件待清理/);
  const text = new WorkspaceModel().describe({ task: {
    state: 'succeeded', kind: 'external_install', cleanupPending: true,
    cleanupCode: 'E_EXTERNAL_CLEANUP'
  } });
  assert.match(text, /应用安装成功/);
  assert.match(text, /临时文件仍待清理/);
  assert.doesNotMatch(text, /尚未安装/);
});


test('global update reads preserve visible filter paging and cancelled replies cannot restore an old count',()=>{
  const model=new WorkspaceModel();
  const list=model.request('apps.library',{filter:'collected',query:'timer',limit:20});
  const summary=model.request('apps.library',{limit:1},'library-updates');
  assert.equal(model.channelFor(summary),'library-updates');
  assert.equal(model.accept({requestId:list,op:'apps.library',ok:true,data:'{}'}),true);
  const page=model.request('apps.library',{filter:'collected',query:'timer',cursor:'20',limit:20});
  model.cancel(summary);
  const fresh=model.request('apps.library',{limit:1},'library-updates');
  assert.equal(model.accept({requestId:summary,op:'apps.library',ok:true,data:'{"updateCount":9}'}),false);
  assert.equal(model.accept({requestId:fresh,op:'apps.library',ok:true,data:'{"updateCount":0}'}),true);
  assert.equal(model.accept({requestId:page,op:'apps.library',ok:true,data:'{}'}),true);
});
