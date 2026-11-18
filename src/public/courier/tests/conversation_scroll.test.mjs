import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationScroll, ReadingMemory, readingAnchorIndex } from '../entry/src/main/ets/model/ConversationScroll.ts';

test('incoming replies do not move a user reading history',()=>{
  const state=new ConversationScroll();
  state.userMoved();state.incoming();
  assert.equal(state.browsing,true);assert.equal(state.hasNew,true);
  state.settledAtBottom();assert.equal(state.browsing,false);assert.equal(state.hasNew,false);
});

test('reading anchors survive inserted items, round trips and clipped history without jumping to latest',()=>{
  const memory=new ReadingMemory(),p={anchor:'delivery-42',index:7,itemY:-31.5,atLatest:false};
  memory.save('factory-a/session-a',p);memory.expand('factory-a/session-a','tool-7',true);
  const saved=memory.position('factory-a/session-a');
  assert.equal(readingAnchorIndex(saved,['new','delivery-42','later']),1);
  assert.equal(readingAnchorIndex(saved,['remaining','later']),1);
  assert.equal(saved.itemY,-31.5);assert.equal(saved.atLatest,false);
  assert.deepEqual(memory.expandedIds('factory-a/session-a'),['tool-7']);
  assert.equal(memory.position('factory-b/session-a').atLatest,true);
  saved.index=99;assert.equal(memory.position('factory-a/session-a').index,7);
  memory.follow('factory-a/session-a');assert.equal(memory.position('factory-a/session-a').atLatest,true);
  assert.deepEqual(memory.expandedIds('factory-a/session-a'),['tool-7']);
});

test('page offsets remain independent across app, versions and task-log views and reject invalid values',()=>{
  const memory=new ReadingMemory();
  memory.saveOffset('app-a/detail',240);memory.saveOffset('app-a/versions',630);memory.saveOffset('task-a/logs',900);
  assert.equal(memory.offset('app-a/detail'),240);assert.equal(memory.offset('app-a/versions'),630);
  assert.equal(memory.offset('task-a/logs'),900);assert.equal(memory.offset('task-b/logs'),0);
  memory.saveOffset('app-a/detail',NaN);memory.saveOffset('app-a/detail',-8);assert.equal(memory.offset('app-a/detail'),240);
});
