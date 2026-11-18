import test from 'node:test';
import assert from 'node:assert/strict';
import {AgentConversation,agentDisplayItems} from '../entry/src/main/ets/model/AgentConversation.ts';
import {studioTargetLabel,studioExecutionActive} from '../entry/src/main/ets/model/StudioProjects.ts';
const a='prj-'+'a'.repeat(24),b='prj-'+'b'.repeat(24);
test('multi-app targets survive restart separately by session and clear on studio switch',()=>{
 const m=new AgentConversation();m.bindScope('studio-one');m.setProjectTargets('s',[a,b]);m.setProjectTargets('other',[b]);m.setProjectTargets('bad',['../other']);assert.deepEqual(m.projectTargets('bad'),[]);
 const restored=new AgentConversation();assert(restored.restore(m.serialize()));assert.deepEqual(restored.projectTargets('s'),[a,b]);assert.deepEqual(restored.projectTargets('other'),[b]);
 restored.bindScope('studio-two');assert.deepEqual(restored.projectTargets('s'),[]);
 assert.equal(studioTargetLabel([{projectId:a,name:'Timer',workspaceId:'wa'}],[a]),'Timer');assert.equal(studioTargetLabel([],[a,b]),'2 个工程');assert(!studioExecutionActive('quarantined'));
});
test('interleaved app results preserve their project labels and one execution card per execution',()=>{
 const m=new AgentConversation();m.apply({sessionId:'s',nextSeq:5,running:true,events:[
  {seq:1,type:'execution',requestId:'one',executionId:'ea',projectId:a,projectName:'Timer',status:'queued',at:''},
  {seq:2,type:'message',requestId:'one',executionId:'ea',projectId:a,projectName:'Timer',text:'Alpha',at:''},
  {seq:3,type:'execution',requestId:'two',executionId:'eb',projectId:b,projectName:'Ledger',status:'running',at:''},
  {seq:4,type:'message',requestId:'two',executionId:'eb',projectId:b,projectName:'Ledger',text:'Beta',at:''},
  {seq:5,type:'execution',requestId:'one',executionId:'ea',projectId:a,projectName:'Timer',status:'completed',at:''}]});
 const items=agentDisplayItems(m.session('s').items);assert.equal(items.filter(i=>i.executionId==='ea'&&i.type==='execution').length,1);assert.equal(items.find(i=>i.text==='Beta').projectName,'Ledger');
 const restored=new AgentConversation();assert(restored.restore(m.serialize()));assert.equal(restored.session('s').items.find(i=>i.text==='Alpha').projectId,a);
});
