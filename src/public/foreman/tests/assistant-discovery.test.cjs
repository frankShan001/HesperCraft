'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {TaskStore}=require('../src/tasks');
const {ForemanClient,snapshot}=require('../src/client');
const {SessionService}=require('../src/session-service');
const {createWorkspaceApi}=require('../src/workspace-api');
const {parseAssistant,promptFor}=require('../src/assistant-actions');
const {runDiscoveryAction,discoveryContext}=require('../src/assistant-discovery');
const {CatalogService}=require('../../catalog/src');
const {ApplicationDiscovery}=require('../../catalog/src/discovery');
const scope={ownerId:'owner',deviceId:'device'},sha='b'.repeat(40);
const search={type:'source.search',source:'center',query:'翻转',filters:[{label:'翻转',terms:['翻转','flip']}],sort:'relevance',ecosystem:'harmonyos',days:0,confidence:.99};
function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'chat-discovery-'));
  const store=new TaskStore(path.join(directory,'tasks'));
  const catalog=new CatalogService({directory:path.join(directory,'catalog')});
  catalog.center=async()=>({stale:false,entries:[{id:'cards',name:'翻转卡片',summary:'HarmonyOS card flip 翻转效果',repository:'https://github.com/example/cards',commit:sha,subPath:'demo',license:'MIT',review:{status:'passed'}}]});
  const api=createWorkspaceApi({store,profile:scope,sessionService:{},env:{},catalogFactory:()=>catalog,
    discoveryFactory:o=>new ApplicationDiscovery({...o,fetchJson:async()=>({sha})}),
    configLoader:()=>{throw Error('discovery must not load build/signing configuration');}});
  const make=(id,text,sessionId='default',actor=scope)=>{
    const task=store.create({...actor,requestId:id,kind:'chat',sessionId,text}).task;
    return store.transition(task.taskId,{state:'running',stage:'discussing'});
  };
  t.after(()=>{store.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {store,api,catalog,make};
}
test('strict contract admits only discovery tools and explicit source choices',()=>{
  assert.equal(parseAssistant(JSON.stringify({reply:'我来查',action:search})).action.type,'source.search');
  const defaults=parseAssistant(JSON.stringify({reply:'查找',action:{type:'source.search',query:'记账',confidence:1}})).action;
  assert.equal(defaults.source,'all');assert.equal(defaults.ecosystem,'harmonyos');
  const gitcode=parseAssistant(JSON.stringify({reply:'查 GitCode',action:{type:'source.search',query:'动画',providers:['gitcode'],confidence:1}})).action;
  assert.equal(gitcode.source,'web');assert.deepEqual(gitcode.providers,['gitcode']);
  assert.equal(parseAssistant(JSON.stringify({reply:'x',action:{...search,providers:['unknown']}})).action,undefined);
  for(const action of [{...search,command:'shell'},{...search,days:-1},{...search,filters:[{label:'x',terms:[]}]},
    {type:'source.add',candidateId:'invented',confidence:1},{type:'node.configure',confidence:1}])
    assert.equal(parseAssistant(JSON.stringify({reply:'x',action})).action,undefined);
});
test('public repository links survive chat, history and full-reply redaction while private data stays hidden',t=>{
  const {store,make}=fixture(t),task=make('redaction','验证显示');
  const one='https://gitcode.com/Users/app',two='https://github.com/root/repo';
  const result=snapshot({...task,result:{summary:`${one} ${two} C:\\private\\material /opt/private/material actual-secret token=private-value`}},'actual-secret');
  assert(result.summary.includes(one));assert(result.summary.includes(two));
  assert(!result.summary.includes('actual-secret'));assert(!result.summary.includes('private-value'));
  assert(!result.summary.includes('C:\\private'));assert(!result.summary.includes('/opt/private'));
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{summary:result.summary}});
  const sessions=new SessionService({directory:store.directory,store});
  for(const [op,key] of [['tasks.reply','content'],['tasks.get','summary']]) {
    const response=sessions.handle({...scope,requestId:'read-'+op,op,args:{taskId:task.taskId}});
    const summary=op==='tasks.get'?response.task[key]:response[key];
    assert(summary.includes(one));assert(summary.includes(two));
    assert(!summary.includes('private-value'));assert(!summary.includes('/opt/private'));
  }
});
test('real catalog search -> persisted conversation selection -> add fixed version; repeated add deduplicates',async t=>{
  const {store,api,catalog,make}=fixture(t);
  const one=make('search','请在中心找翻转效果的应用');
  const found=await runDiscoveryAction({action:search,task:one,store,workspaceApi:api});
  assert.match(found.summary,/匹配“翻转”/);assert.match(found.summary,/未实测/);
  store.transition(one.taskId,{state:'succeeded',stage:'succeeded',result:found});
  const ref=found.discovery.candidates[0].candidateId;
  const two=make('add','把第一个加入我的来源');
  const added=await runDiscoveryAction({action:{type:'source.add',candidateId:ref,confidence:1},task:two,store,workspaceApi:api});
  assert.equal(added.sourceAdded.commit,sha);assert.match(added.summary,/已加入/);
  const again=await runDiscoveryAction({action:{type:'source.add',candidateId:ref,confidence:1},task:two,store,workspaceApi:api});
  assert.equal(again.sourceAdded.projectId,added.sourceAdded.projectId);
  const list=await catalog.handle({...scope,op:'projects.list',requestId:'list',args:{}});
  assert.equal(list.items.length,1);assert.equal(list.items[0].subPath,'demo');
  assert.equal(store.list(scope.ownerId,scope.deviceId).length,2);
  store.close();const restored=new TaskStore(store.directory);
  assert.equal(discoveryContext(restored,two).candidates[0].candidateId,ref);restored.close();
});
test('selection cannot cross conversation or owner and a search-only instruction cannot add anything',async t=>{
  const {store,api,make}=fixture(t),task=make('s','找翻转');
  const result=await runDiscoveryAction({action:search,task,store,workspaceApi:api});
  store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result});
  const action={type:'source.add',candidateId:result.discovery.candidates[0].candidateId,confidence:1};
  for(const next of [make('other-session','添加第一个','other'),make('other-owner','添加第一个','default',{ownerId:'foreign',deviceId:'device'})])
    await assert.rejects(runDiscoveryAction({action,task:next,store,workspaceApi:api}),{code:'E_DISCOVERY_SELECTION'});
  await assert.rejects(runDiscoveryAction({action,task:make('read','只搜索，不要添加来源'),store,workspaceApi:api}),{code:'E_SOURCE_ADD_INTENT'});
  await assert.rejects(runDiscoveryAction({action,task:make('wrong-index','把第二个加入来源'),store,workspaceApi:api}),{code:'E_DISCOVERY_SELECTION'});
});
test('explicit URL resolves before adding and model-invented URL is rejected',async t=>{
  const {store,api,make}=fixture(t);
  const action={type:'source.add',repository:'https://github.com/example/cards',ref:'HEAD',subPath:'demo',confidence:1};
  const task=make('url','请添加 https://github.com/example/cards 到我的来源');
  const result=await runDiscoveryAction({action,task,store,workspaceApi:api});assert.equal(result.sourceAdded.commit,sha);
  await assert.rejects(runDiscoveryAction({action,task:make('invented','加入我没给链接的仓库'),store,workspaceApi:api}),{code:'E_DISCOVERY_SELECTION'});
  const controller=new AbortController();controller.abort();
  await assert.rejects(runDiscoveryAction({action,task,store,workspaceApi:api,signal:controller.signal}),{code:'E_TASK_CANCELLED'});
  const late=new AbortController();
  api.resolveApplicationSource=async()=>{late.abort();return {name:'other',repository:'https://github.com/example/other',commit:sha,subPath:''};};
  const other=make('cancel-resolve','添加 https://github.com/example/other 到来源');
  await assert.rejects(runDiscoveryAction({action:{...action,repository:'https://github.com/example/other'},task:other,store,workspaceApi:api,signal:late.signal}),{code:'E_TASK_CANCELLED'});
  const listed=await api.handle({...scope,requestId:'check-canceled',op:'projects.list',args:{}});
  assert.equal(listed.items.length,1);
});
test('Foreman runs the actual chat/provider/dispatcher path and replaces unverified model claims with tool results',async t=>{
  const {store,api,make}=fixture(t);
  const profile={version:2,host:'localhost',port:1,serverName:'localhost',ca:'-----BEGIN CERTIFICATE-----\ntest',serverCertSha256:'a'.repeat(64),credentialId:'cred',token:'fixture-token-never-log',...scope,role:'foreman'};
  let calls=0,action=search;
  const provider={name:'api',call(prompt,done){calls++;assert(prompt.includes('source.search'));done(null,JSON.stringify({reply:'我已经安装了项目',action}));}};
  const client=new ForemanClient({profile,store,workspaceApi:api,provider});client.sendTask=()=>{};client.send=()=>{};
  const task=store.create({...scope,requestId:'pipeline',kind:'chat',sessionId:'default',text:'在中心找翻转应用'}).task;
  client.authenticated=true;client.pump();
  for(let i=0;i<100 && store.get(task.taskId,...Object.values(scope)).state!=='succeeded';i++)await new Promise(r=>setTimeout(r,5));
  const result=store.get(task.taskId,scope.ownerId,scope.deviceId);
  assert.equal(result.state,'succeeded');assert.equal(calls,1);assert.match(result.result.summary,/翻转卡片/);
  assert(!result.result.summary.includes('已经安装'));
  assert(result.result.summary.includes('https://github.com/example/cards'));
  assert.equal(result.result.discovery.candidates.length,1);
  action={type:'source.add',candidateId:result.result.discovery.candidates[0].candidateId,confidence:1};
  const follow=store.create({...scope,requestId:'follow',kind:'chat',sessionId:'default',text:'把第一个加入我的来源'}).task;
  client.pump();
  for(let i=0;i<100 && store.get(follow.taskId,scope.ownerId,scope.deviceId).state!=='succeeded';i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(store.get(follow.taskId,scope.ownerId,scope.deviceId).result.sourceAdded.commit,sha);
  assert.equal(calls,2);
  await client.stop();
});
