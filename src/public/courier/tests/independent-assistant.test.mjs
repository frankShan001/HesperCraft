import test from 'node:test';
import assert from 'node:assert/strict';
import {Conversation} from '../entry/src/main/ets/model/Conversation.ts';
import {WorkspaceModel} from '../entry/src/main/ets/model/Workspace.ts';
import {ApplicationOutbox} from '../entry/src/main/ets/model/ApplicationOutbox.ts';

const task = (patch={}) => ({version:1,ownerId:'owner',deviceId:'device',requestId:'business-1',
  taskId:'task-app',appId:'app-a',kind:'create',text:'create app',state:'queued',stage:'queued',seq:1,...patch});

test('independent application jobs never insert a message or change the active conversation request',()=>{
  const chat=new Conversation();const active=chat.begin('节点状态','01:40',100,'','','session-a','chat');
  assert.equal(chat.applyTask(task(),'01:41'),true);
  assert.equal(chat.messages.length,2);assert.equal(chat.activeRequestId,active);
  assert.ok(chat.messages.every(m=>m.requestId===active));
});

test('application events only refresh existing message receipts, including after storage restore',()=>{
  const chat=new Conversation();const id=chat.begin('创建应用','01:40',100,'','','session-a','chat');
  chat.applyTask(task({requestId:id,taskId:'task-chat',kind:'chat',sessionId:'session-a',appId:undefined,
    state:'succeeded',stage:'succeeded',summary:'已受理',operations:[{taskId:'task-app',appId:'app-a',kind:'create'}]}),'01:41');
  const restored=new Conversation();restored.restore(chat.serialize());
  restored.applyTask(task({seq:4,state:'failed',stage:'failed',error:{code:'E_APP_SIGNING_NOT_READY'}}),'01:42');
  const receipt=restored.messages.find(m=>m.role==='assistant').operations[0];
  assert.equal(receipt.state,'failed');assert.equal(receipt.errorCode,'E_APP_SIGNING_NOT_READY');
  assert.equal(restored.messages.length,2);
  restored.applyTask(task({seq:2,state:'running',stage:'building'}),'01:43');
  assert.equal(restored.messages.find(m=>m.role==='assistant').operations[0].seq,4);
});

test('deleted conversation remains deleted after a late reply and restart; application jobs continue',()=>{
  const chat=new Conversation();const id=chat.begin('历史','01:40',100,'','','session-a','chat');
  chat.removeSession('session-a');assert.equal(chat.messages.length,0);
  chat.clear();assert.equal(chat.isSessionDeleted('session-a'),true);
  const next=new Conversation();next.restore(chat.serialize());
  assert.equal(next.isSessionDeleted('session-a'),true);
  next.applyTask(task({requestId:id,taskId:'late',kind:'chat',sessionId:'session-a',state:'succeeded',summary:'late'}),'01:41');
  next.applyTask(task({seq:2,state:'succeeded',bundleName:'com.example.a',versionCode:3}),'01:42');
  assert.equal(next.messages.length,0);
});

test('selector and normal application pages, pinned and normal history, have independent response generations',()=>{
  const model=new WorkspaceModel();
  const list=model.request('apps.list',{query:'a'}),selector=model.request('apps.list',{},'mentions');
  const pinned=model.request('sessions.list',{pinned:true}),ordinary=model.request('sessions.list',{pinned:false});
  assert.equal(model.channelFor(selector),'mentions');assert.equal(model.pinnedFor(pinned),true);
  for(const [id,op] of [[list,'apps.list'],[selector,'apps.list'],[pinned,'sessions.list'],[ordinary,'sessions.list']])
    assert.equal(model.accept({version:1,requestId:id,op,ok:true}),true);
  const page=model.request('sessions.list',{pinned:false,beforeCursor:20});
  assert.equal(model.isPage(page),true);
});

test('a standalone application outbox survives lost acknowledgements with the same id and no session identity',()=>{
  const outbox=new ApplicationOutbox();outbox.create('develop-1','app-a','改背景',100);
  const next=new ApplicationOutbox();next.restore(outbox.serialize());
  assert.deepEqual(next.pending,{requestId:'develop-1',appId:'app-a',text:'改背景',createdAt:100});
  assert.throws(()=>next.create('another','app-b','other',101));assert.equal(next.clear('wrong'),false);
  const model=new WorkspaceModel();const id=model.request('apps.develop',{appId:'app-a',text:'改背景'},'application','develop-1');
  assert.equal(id,'develop-1');assert.equal(model.accept({version:1,requestId:id,op:'apps.develop',ok:true}),true);
  assert.equal(next.clear(id),true);
});
