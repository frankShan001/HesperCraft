'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {ConversationService}=require('../src/conversation-service'),{StudioService}=require('../src/studio-service');
const flush=()=>new Promise(r=>setTimeout(r,20));
function fixture(t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'studio-conversation-')),selection={toolId:'codebuddy',model:'model',profileId:'profile'},session={sessionId:'chat',selection,permissionMode:'ask'},runners=[];
 const sessions={scoped:(o,d,s)=>{assert.equal(o,'owner');assert.equal(d,'canonical');assert.equal(s,'chat');return session;},isDeleted:()=>false,touch:()=>{}};
 const runnerFactory=(input,event)=>{const r={input,event,commands:[],send:v=>r.commands.push(v),close(){},closeAndWait:async()=>true};runners.push(r);queueMicrotask(()=>event({type:'ready',toolId:'codebuddy'}));return r;};
 const conversation=new ConversationService({directory,sessions,runnerFactory});
 const studio=new StudioService({directory,sessions,runnerFactory,capacity:2,onEvent:(scope,e)=>{const record=conversation.get(scope,'chat');conversation.append(record,studio.projectEvent(scope,e));const done=studio.completedGroup(scope,e);if(done)conversation.append(record,done);}});conversation.studio=studio;
 t.after(async()=>{await conversation.close();fs.rmSync(directory,{recursive:true,force:true});});
 const req=(op,args)=>({ownerId:'owner',deviceId:'canonical',op,requestId:'rpc-'+Math.random().toString(16).slice(2),args:{sessionId:'chat',...args}});
 return {studio,conversation,runners,req,session};
}
test('targeted two-app conversation messages persist one user request and independently scoped results',async t=>{
 const f=fixture(t),a=await f.conversation.handle(f.req('conversation.studio',{action:'create',name:'Timer'})),b=await f.conversation.handle(f.req('conversation.studio',{action:'create',name:'Ledger'}));
 const ids=[a.project.projectId,b.project.projectId];await f.conversation.handle(f.req('conversation.send',{requestId:'one',text:'Add a dark theme',projectIds:ids}));await flush();assert.equal(f.runners.length,1);
 assert(f.runners[0].input.studio);f.runners[0].event({type:'message',text:'Timer modified'});f.runners[0].event({type:'complete'});await flush();assert.equal(f.runners.length,2);
 f.runners[1].event({type:'message',text:'Ledger modified'});f.runners[1].event({type:'complete'});await flush();
 const page=await f.conversation.handle(f.req('conversation.events',{}));assert.equal(page.events.filter(e=>e.type==='user').length,1);assert.equal(page.events.filter(e=>e.type==='message').length,2);assert(page.events.find(e=>e.text==='Timer modified').projectId);assert(page.events.some(e=>e.type==='complete'&&e.requestId==='one'));assert.equal(page.running,false);
 await f.conversation.handle(f.req('conversation.send',{requestId:'one',text:'Add a dark theme',projectIds:ids}));await flush();assert.equal(f.runners.length,2);
});
test('project actions reject unknown scopes and full maintenance mode before recording a user request',async t=>{
 const f=fixture(t);await assert.rejects(f.conversation.handle(f.req('conversation.send',{requestId:'bad',text:'Edit',projectIds:['prj-unknown']})),{code:'E_STUDIO_PROJECT'});
 const p=await f.studio.create({ownerId:'owner',deviceId:'canonical',sessionId:'chat'},{name:'App'},'create');f.session.permissionMode='full';
 await assert.rejects(f.conversation.handle(f.req('conversation.send',{requestId:'full',text:'Edit',projectIds:[p.project.projectId]})),{code:'E_STUDIO_MAINTENANCE_MODE'});
 const page=await f.conversation.handle(f.req('conversation.events',{}));assert.equal(page.events.filter(e=>e.type==='user').length,0);
});
test('coordinator and project workers share the same capacity and coordinator capabilities cannot execute in a worker',async t=>{
 const f=fixture(t),scope={ownerId:'owner',deviceId:'canonical',sessionId:'chat'};
 await assert.rejects(f.studio.capability({name:'studio_project_create',args:{name:'Other'},id:'x'},{...scope,studio:{projectId:'foreign'}}),{code:'E_STUDIO_COORDINATOR_ONLY'});
 await f.conversation.handle(f.req('conversation.send',{requestId:'chat',text:'Discuss two apps'}));await flush();assert.equal(f.runners[0].input.studioCoordinator,true);
 const p=await f.studio.create(scope,{name:'App'},'p');f.studio.run(scope,{targets:[{projectId:p.project.projectId,text:'Build'}]},'build');await flush();assert.equal(f.runners.length,1);
 f.runners[0].event({type:'complete'});await flush();assert.equal(f.runners.length,2);assert(f.runners[1].input.studio);
});

test('admitting work yields the coordinator native prompt and starts the worker after confirmed exit',async t=>{
 const f=fixture(t),scope={ownerId:'owner',deviceId:'canonical',sessionId:'chat'};
 f.conversation.toolHandler=(call,s)=>f.studio.capability(call,s);
 await f.conversation.handle(f.req('conversation.send',{requestId:'create',text:'Create my app'}));await flush();
 const coordinator=f.runners[0],p=await f.studio.create(scope,{name:'App'},'new-app');
 coordinator.event({type:'capability',id:'admit',name:'studio_project_run',args:{targets:[{projectId:p.project.projectId,text:'Build the requested app'}]}});await flush();
 assert.equal(f.runners.length,1,'worker cannot start before coordinator exits');
 assert.equal(coordinator.commands.at(-1).type,'cancel');
 assert.equal(coordinator.commands.at(-2).result.executions[0].state,'queued');
 coordinator.event({type:'complete',stopReason:'cancelled'});await flush();
 assert.equal(f.runners.length,2);assert(f.runners[1].input.studio);
 assert.equal(f.studio.store.executions(scope)[0].state,'running');
 const page=await f.conversation.handle(f.req('conversation.events',{}));
 assert.equal(page.events.find(e=>e.type==='complete'&&e.requestId==='create').stopReason,'end_turn');
 assert.equal(page.running,true,'queued delivery continues after the coordinator yields');
});
