import test from 'node:test';
import assert from 'node:assert/strict';
import {AgentConversation,agentMessage,agentToolTitle,agentDisplayItems,agentPermissionPending,agentPermissionResult} from '../entry/src/main/ets/model/AgentConversation.ts';

test('permission and execution share one card through approval, completion and cache restore',()=>{
 const m=new AgentConversation(),options=[{optionId:'yes',name:'Allow once',kind:'allow_once'}];
 m.apply({sessionId:'s',nextSeq:2,running:true,events:[
  {seq:1,type:'tool',requestId:'r',toolCallId:'write',title:'Write',status:'pending',at:''},
  {seq:2,type:'permission',requestId:'r',toolCallId:'write',permissionId:'p',title:'Write',options,at:''}]});
 let cards=agentDisplayItems(m.session('s').items);assert.equal(cards.length,1);assert(agentPermissionPending(cards[0].permissions[0]));
 m.apply({sessionId:'s',nextSeq:3,running:true,events:[{seq:3,type:'permissionResolved',requestId:'r',permissionId:'p',selectedOptionId:'yes',at:''}]});
 cards=agentDisplayItems(m.session('s').items);assert.equal(cards.length,1);assert.equal(cards[0].status,'pending');
 assert.equal(agentPermissionResult(cards[0].permissions[0]),'已允许本次操作');assert(!agentPermissionPending(cards[0].permissions[0]));
 m.apply({sessionId:'s',nextSeq:4,running:true,events:[{seq:4,type:'tool',requestId:'r',toolCallId:'write',status:'completed',at:''}]});
 const restored=new AgentConversation();assert(restored.restore(m.serialize()));cards=agentDisplayItems(restored.session('s').items);
 assert.equal(cards.length,1);assert.equal(cards[0].status,'completed');assert.equal(cards[0].permissions.length,1);
 assert.equal(restored.session('s').items.length,2,'raw permission remains in the cache');
});

test('permission arriving before its tool stays actionable and merges when the tool arrives',()=>{
 const m=new AgentConversation(),options=[{optionId:'no',name:'Reject',kind:'reject_once'}];
 m.apply({sessionId:'s',nextSeq:1,running:true,events:[{seq:1,type:'permission',requestId:'r',toolCallId:'call',permissionId:'p',title:'Write',options,at:''}]});
 assert.equal(agentDisplayItems(m.session('s').items).length,1);
 m.apply({sessionId:'s',nextSeq:3,running:true,events:[{seq:2,type:'tool',requestId:'r',toolCallId:'call',title:'Write',status:'pending',at:''},
  {seq:3,type:'permissionResolved',requestId:'r',permissionId:'p',selectedOptionId:null,at:''}]});
 const cards=agentDisplayItems(m.session('s').items);assert.equal(cards.length,1);assert.equal(cards[0].permissions.length,1);
 assert.equal(agentPermissionResult(cards[0].permissions[0]),'已取消本次授权');assert.notEqual(cards[0].status,'completed');
});

test('identical tool names and reused call or permission IDs stay scoped to the exact turn',()=>{
 const m=new AgentConversation(),options=[{optionId:'no',name:'Reject',kind:'reject_once'}];
 m.apply({sessionId:'s',nextSeq:6,running:true,events:[
  {seq:1,type:'tool',requestId:'a',toolCallId:'same',title:'DeferExecuteTool',status:'completed',at:''},
  {seq:2,type:'permission',requestId:'a',toolCallId:'same',permissionId:'p',title:'DeferExecuteTool',status:'ended',at:''},
  {seq:3,type:'tool',requestId:'b',toolCallId:'same',title:'DeferExecuteTool',status:'pending',at:''},
  {seq:4,type:'tool',requestId:'b',toolCallId:'other',title:'DeferExecuteTool',status:'pending',at:''},
  {seq:5,type:'permission',requestId:'b',toolCallId:'other',permissionId:'p',title:'DeferExecuteTool',options,at:''},
  {seq:6,type:'permissionResolved',requestId:'b',permissionId:'p',selectedOptionId:'no',at:''}]});
 const cards=agentDisplayItems(m.session('s').items);assert.equal(cards.length,3);assert.equal(new Set(cards.map(c=>c.id)).size,3);
 assert.equal(cards[0].permissions[0].status,'ended');assert.equal(cards[1].permissions.length,0);
 assert.equal(agentPermissionResult(cards[2].permissions[0]),'已拒绝本次操作');
});

test('legacy history merges only a unique adjacent tool and collapses ambiguous processed permissions',()=>{
 const base={requestId:'r',text:'',title:'DeferExecuteTool',revision:1,at:'2026-11-14T03:00:00Z',permissionId:'',options:[]};
 const tool={...base,id:'tool-one',type:'tool',status:'completed'},permission={...base,id:'event-2',type:'permission',permissionId:'p',status:'resolved'};
 let cards=agentDisplayItems([tool,permission]);assert.equal(cards.length,1);assert.equal(cards[0].permissions.length,1);assert.equal(agentPermissionResult(cards[0].permissions[0]),'授权已处理');
 assert.equal(tool.permissions,undefined,'projection never rewrites raw history');
 cards=agentDisplayItems([tool,{...tool,id:'tool-two'},permission]);assert.equal(cards.length,3);
 assert.equal(cards[2].type,'permissionHistory');assert.equal(cards[0].permissions.length,0);assert.equal(cards[1].permissions.length,0);
 cards=agentDisplayItems([tool,{...permission,requestId:'other'}]);assert.equal(cards[1].type,'permissionHistory');
});

test('studio tool names use structured call identifiers and survive output-only updates and cache restore',()=>{
 const model=new AgentConversation();
 model.apply({sessionId:'s',nextSeq:2,events:[
  {seq:1,type:'tool',toolCallId:'install',title:'mcp__personal-factory__harmony_project_install',text:JSON.stringify({arguments:{directory:'app'}}),at:''},
  {seq:2,type:'tool',toolCallId:'install',title:'DeferExecuteTool',status:'completed',text:JSON.stringify({ok:true,status:'waiting_download'}),at:''}]});
 assert.equal(model.session('s').items[0].toolLabel,'签名并交付应用');
 const restored=new AgentConversation();assert(restored.restore(model.serialize()));assert.equal(restored.session('s').items[0].toolLabel,'签名并交付应用');
 assert.equal(agentToolTitle('DeferExecuteTool','ordinary output mentioning harmony_project_install'),'调用工作室工具');
 assert.equal(agentToolTitle('DeferExecuteTool',JSON.stringify({ok:true,summary:'harmony_project_install'})),'调用工作室工具');
 assert.equal(agentToolTitle('harmony_project_prepare'),'准备鸿蒙工程');
 assert.equal(agentToolTitle('mcp__personal-factory__factory_applications'),'查询应用与版本');
 assert.equal(agentToolTitle('DeferExecuteTool','{broken'),'调用工作室工具');
 assert.equal(agentToolTitle('读取工程文件'),'读取工程文件');
});
test('native messages coalesce incremental text, reconcile optimistic input and restore without a task',()=>{
  const model=new AgentConversation();model.bindScope('node-one');model.optimistic({sessionId:'s',requestId:'u',text:'HTML'});
  assert(model.apply({sessionId:'s',nextSeq:4,running:false,events:[
    {seq:1,type:'user',requestId:'u',text:'HTML',at:''},{seq:2,type:'message',requestId:'u',text:'你好',at:''},
    {seq:3,type:'message',requestId:'u',text:'世界',at:''},{seq:4,type:'complete',requestId:'u',at:''}]}));
  assert.equal(model.session('s').items.length,2);assert.equal(model.pending.length,0);
  const message=agentMessage(model.session('s').items[1]);assert.equal(message.text,'你好世界');assert.equal(message.taskId,undefined);
  const restored=new AgentConversation();assert(restored.restore(model.serialize()));assert.equal(restored.session('s').cursor,4);
  restored.bindScope('node-two');assert.equal(restored.session('s').items.length,0);
});
test('permission replies replace choices, stale events are ignored and unsaved sends can be removed',()=>{
  const model=new AgentConversation();model.optimistic({sessionId:'s',requestId:'unsaved',text:'no'});model.cancelUnsent('unsaved');assert.equal(model.pending.length,0);assert.equal(model.session('s').items.length,0);
  model.apply({sessionId:'s',nextSeq:2,events:[{seq:1,type:'permission',permissionId:'p',at:'',options:[{optionId:'o',name:'一次',kind:'allow_once'}]},{seq:2,type:'permissionResolved',permissionId:'p',at:''}]});
  assert.equal(model.session('s').items[0].status,'resolved');assert.equal(model.session('s').items[0].options.length,0);
  assert(model.apply({sessionId:'s',nextSeq:2,events:[]}));assert.equal(model.session('s').items.length,1);
});

test('stopping a turn removes stale permission choices, including after restoring a cached session',()=>{
  const model=new AgentConversation();
  model.apply({sessionId:'s',nextSeq:1,running:true,events:[{seq:1,type:'permission',requestId:'r',permissionId:'p',at:'',options:[{optionId:'o',name:'yes',kind:'allow_once'}]}]});
  const restored=new AgentConversation();assert(restored.restore(model.serialize()));
  restored.apply({sessionId:'s',nextSeq:1,running:false,hasMore:false,events:[]});
  assert.equal(restored.session('s').items[0].status,'ended');assert.deepEqual(restored.session('s').items[0].options,[]);
  model.apply({sessionId:'s',nextSeq:2,running:false,events:[{seq:2,type:'complete',requestId:'r',at:'',stopReason:'cancelled'}]});
  assert.equal(model.session('s').items[0].status,'ended');assert.deepEqual(model.session('s').items[0].options,[]);
});

 test('blocked admissions keep exact text, images and id across restart until explicit resume',()=>{
 const m=new AgentConversation(),p={sessionId:'s',requestId:'same',text:'keep draft',attachments:[{id:'img',mimeType:'image/jpeg',bytes:12,sha256:'a'.repeat(64)}]};
 m.optimistic(p);m.block('same');assert.equal(m.pending[0].blocked,true);assert.equal(m.session('s').running,false);
 const restored=new AgentConversation();assert(restored.restore(m.serialize()));assert.equal(restored.pending[0].text,p.text);assert.deepEqual(restored.pending[0].attachments,p.attachments);
 restored.resume('same');assert.equal(restored.pending[0].blocked,false);assert.equal(restored.pending[0].requestId,'same');restored.accepted('same');assert.equal(restored.pending.length,0);
 });


test('bounded native snapshots keep an exact earlier cursor and historical authorization is read-only',()=>{
 const m=new AgentConversation();
 const events=Array.from({length:300},(_,i)=>({seq:i+1,type:'user',at:'',requestId:'r'+i,text:'message '+i}));
 assert(m.snapshot({sessionId:'s',firstSeq:1,nextSeq:300,snapshot:true,events,running:false}));
 const restored=new AgentConversation();assert(restored.restore(m.serialize()));
 assert.equal(restored.session('s').items.length,240);assert.equal(restored.session('s').firstSeq,61);assert.equal(restored.session('s').cursor,300);
 const earlier={sessionId:'s',snapshot:true,firstSeq:1,nextSeq:2,events:[
  {seq:1,type:'user',at:'',requestId:'old',text:'older message'},
  {seq:2,type:'permission',at:'',requestId:'old',permissionId:'grant',options:[{optionId:'yes',kind:'allow_once',name:'Allow'}]}]};
 const view=m.historyItems(earlier);assert.equal(view[0].text,'older message');assert.equal(view[1].status,'ended');assert.deepEqual(view[1].options,[]);
 assert.equal(m.session('s').cursor,300);
 m.optimistic({sessionId:'s',requestId:'pending',text:'unsent'});
 assert(m.snapshot({sessionId:'s',firstSeq:300,nextSeq:300,events:[events.at(-1)],running:false}));
 assert(m.session('s').items.some(x=>x.requestId==='pending'));assert(m.pending.some(x=>x.requestId==='pending'));
});

test('multi-session native caches remain restorable while preserving pending intent',()=>{
 const m=new AgentConversation();m.bindScope('test');
 for(let s=0;s<13;s++)assert(m.apply({sessionId:'s'+s,nextSeq:240,running:false,events:Array.from({length:240},(_,i)=>({seq:i+1,type:'user',at:'',requestId:'r'+i,text:'x'.repeat(1500)}))}));
 m.optimistic({sessionId:'s0',requestId:'pending',text:'keep this'});
 const raw=m.serialize();assert(raw.length<=3*1024*1024);
 const restored=new AgentConversation();assert(restored.restore(raw));assert.equal(restored.pending[0].text,'keep this');
 assert.equal(restored.session('s12').cursor,240);
});


test('oversized legacy caches migrate into bounded windows without losing unsent intent',()=>{
 const sessions=Array.from({length:13},(_,n)=>({sessionId:'s'+n,cursor:300,running:false,items:Array.from({length:240},(_,i)=>({id:'m'+i,type:'message',requestId:'r'+i,text:'x'.repeat(1500),title:'',status:'completed',revision:1,at:'',permissionId:'',options:[]}))}));
 const raw=JSON.stringify({version:1,scope:'a',sessions,pending:[{sessionId:'s0',requestId:'unsent',text:'keep'}]});
 assert(raw.length>4*1024*1024);
 const restored=new AgentConversation();assert(restored.restore(raw));assert(restored.serialize().length<=3*1024*1024);
 assert.equal(restored.session('s0').cursor,300);assert.equal(restored.session('s0').needsLatest,true);assert.equal(restored.pending[0].text,'keep');
});
