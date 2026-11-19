import test from 'node:test';
import assert from 'node:assert/strict';
import { gitAuthorizationReturnId, readSavedGitAuthorization, officialGitUrl, validGitStatus, validGitAuthorization, repositoryLookupError } from '../entry/src/main/ets/model/GitRepository.ts';
import { validWorkspaceOperation } from '../entry/src/main/ets/model/WorkspaceProtocol.ts';
import { communityState, listingDirectoryState } from '../entry/src/main/ets/model/RepositoryCommunity.ts';

test('repository lookup validates a full name before making a read request', () => {
  for (const value of ['', '   ', 'owner', 'owner/', '/repo', 'owner/repo/extra', 'https://gitcode.com/owner/repo', 'owner/a b', 'o/'.padEnd(257,'a')])
    assert.ok(repositoryLookupError(value));
  for (const value of ['shansjl/HesperCraft', 'owner/my-app.git', ' org_name/project.name ', 'o/'.padEnd(256,'a')])
    assert.equal(repositoryLookupError(value),'');
});

test('official Git authorization links reject credential and host substitutions', () => {
  assert.equal(officialGitUrl('https://github.com/login/oauth/authorize?client_id=x&state=y','github'),true);
  assert.equal(officialGitUrl('https://github.com/apps/my-app/installations/new','github'),true);
  assert.equal(officialGitUrl('https://gitcode.com/oauth/authorize?client_id=x&state=y','gitcode'),true);
  for (const url of ['https://github.com.evil.test/login/oauth/authorize?x=y','https://github.com@evil.test/login/oauth/authorize?x=y',
    'http://github.com/login/oauth/authorize?x=y','https://github.com/login/oauth/authorize?x=y#bad'])
    assert.equal(officialGitUrl(url,'github'),false);
});
test('Git state validation keeps unconfigured and existing accounts distinct', () => {
  assert.equal(validGitStatus({providers:['gitcode','github','gitee'].map(platform=>({platform,configured:false,accounts:[]}))}),true);
  assert.equal(officialGitUrl('https://github.com/login/oauth/authorize?client_id=x','gitee'),false);
  const status={providers:[{platform:'gitcode',configured:false,accounts:[]}]};
  assert.equal(validGitStatus(status),true);
  assert.equal(validGitStatus({providers:[{platform:'gitcode',configured:true,oauthConfigured:false,
    accounts:[{id:'8f0bf721-cc43-4b5a-b0c7-2816d8a9aafc',login:'user',remoteUserId:'42',authType:'token'}]}]}),true);
  assert.equal(validGitStatus({providers:[{...status.providers[0],accounts:[{id:'invalid',login:'user'}]}]}),false);
  const auth={id:'8f0bf721-cc43-4b5a-b0c7-2816d8a9aafc',requestId:'4fd8e81b-4239-4a03-a14f-b31a341ad1f2',platform:'github',status:'authorized',expiresAt:'2026-12-01T00:00:00Z'};
  assert.equal(validGitAuthorization(auth),true);
  assert.equal(validGitAuthorization({...auth,authorizationUrl:'https://evil.test/login'}),false);
});
test('repository operations use the same bounded RPC namespace as the relay', () => {
  for (const op of ['repositories.list','repositories.pushPreview','repositories.setVisibility','repositories.installUpdate'])
    assert.equal(validWorkspaceOperation(op),true);
  assert.equal(validWorkspaceOperation('repositories.visibility.confirm'),false);
  assert.equal(validWorkspaceOperation('repositories.exec-shell'),false);
});

test('an open update has its own progress while the directory still lists the previous commit', () => {
  const update = {
    action: 'listing', listingAction: 'update', state: 'succeeded', appId: 'app-a',
    sourceKey: 'https://gitcode.com/developer/timer.git', result: { state: 'open' }
  };
  const directory = {
    appId: 'app-a', fullName: 'developer/timer', commit: 'b'.repeat(40),
    listed: true, listedCommit: 'a'.repeat(40), stale: false
  };

  assert.equal(communityState(update), '更新申请已提交 · 待处理');
  assert.equal(listingDirectoryState(update, directory), '当前目录 · 已收录 · aaaaaaaaaaaa');
  assert.equal(listingDirectoryState(update, { ...directory, stale: true }), '目录缓存 · 已收录 · aaaaaaaaaaaa');
  assert.equal(listingDirectoryState(update, { ...directory, appId: 'app-b' }), '目录状态待核对');
  assert.equal(listingDirectoryState(update, { ...directory, fullName: 'developer/another-repo' }), '目录状态待核对');
  assert.equal(listingDirectoryState(update), '目录状态待核对');
  assert.equal(communityState({ ...update, result: { state: 'open', reviewState: 'needs_information' } }), '需补充 · 请查看回复');
  assert.equal(communityState({ ...update, result: { state: 'closed' } }), '申请已结束 · 请查看回复');
});

test('GitHub return accepts only the fixed app route and resumes only its saved node scope',()=>{
  const id='17d80b66-f393-4d15-b77a-b3703469c92d';
  const auth={id,requestId:'4fd8e81b-4239-4a03-a14f-b31a341ad1f2',platform:'github',status:'pending',returnTo:'app',expiresAt:'2026-12-01T00:00:00Z'};
  assert.equal(gitAuthorizationReturnId('hespercraft://git-auth/callback?requestId='+id),id);
  for(const value of ['https://git-auth/callback?requestId='+id,'hespercraft://evil/callback?requestId='+id,'hespercraft://git-auth/callback?requestId='+id+'&token=x','hespercraft://git-auth/callback?requestId='+id+'#x'])assert.equal(gitAuthorizationReturnId(value),'');
  const raw=JSON.stringify({version:2,scope:'node-A|https://node-a/api',authorization:auth});
  assert.deepEqual(readSavedGitAuthorization(raw,'node-A|https://node-a/api'),auth);
  assert.equal(readSavedGitAuthorization(raw,'node-B|https://node-a/api'),undefined);
  assert.equal(readSavedGitAuthorization(JSON.stringify(auth),'node-A|https://node-a/api'),undefined);
  assert.equal(readSavedGitAuthorization(raw.replace('hespercraft','evil'),'node-B|https://node-b/api'),undefined);
  assert.equal(validGitAuthorization({...auth,status:'cancelled'}),true);
  assert.equal(validGitAuthorization({...auth,returnTo:'https://evil.test'}),false);
});
