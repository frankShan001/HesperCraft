'use strict';
const {scopeKey}=require('../../control-plane/src/studio-store.cjs');
const devices=require('./device-context');
const fail=code=>Object.assign(Error(code),{code});
const blockedCapability=Object.freeze({
  E_SOURCE_TASK:'正式源码基线暂不可核验，请先检查工作室；原工程与历史已保留。',
  E_DEVICE_OFFLINE:'手机暂未连接，请打开长庚开物，恢复连接后发送消息继续；原工程已保留。',
  E_APP_IDENTITY:'应用签名身份需先核对，请检查工作室签名配置；原工程已保留。',
  E_SIGNING_VERIFY:'签名校验未通过，请先核对签名与构建产物；原工程已保留。'
});
// Each execution owns one native process. A completed model turn is not a
// completed installation. Locks survive until process termination is confirmed.
class StudioScheduler{
  constructor({store,runnerFactory,onEvent,toolHandler,capacity=1,recover=true}){
    if(!Number.isInteger(capacity)||capacity<1||capacity>8)throw fail('E_STUDIO_CAPACITY');
    Object.assign(this,{store,runnerFactory,onEvent,toolHandler,capacity});this.active=new Map();this.parallel=new Map();this.scopes=new Map();this.coordinators=new Map();this.coordinatorQueue=new Map();this.held=new Set();this.closed=false;this.pumping=false;
    if(recover)this.store.recover();
    const state=this.store.read();for(const [key,scope]of Object.entries(state.principals||{})){if(scopeKey(scope)!==key)throw fail('E_STUDIO_STORAGE');this.scopes.set(key,scope);}
    for(const [key,c]of Object.entries(state.coordinators||{}))if(c.state==='quarantined'){this.coordinators.set(key,'quarantined');this.held.add(key);}
  }
  configure(scope,sessionId,parallel){if(typeof parallel!=='boolean')throw fail('E_STUDIO_INPUT');const key=scopeKey(scope)+':'+sessionId;this.store.transaction(s=>{s.executionModes||={};s.executionModes[key]=parallel;return null;});this.parallel.set(key,parallel);this.tick();}
  isParallel(scope,sessionId){return this.store.read().executionModes?.[scopeKey(scope)+':'+sessionId]===true;}
  coordinate(scope,sessionId,open){const key=scopeKey(scope)+':'+sessionId;if(this.coordinators.has(key)){if(this.coordinators.get(key)!=='running')throw fail('E_STUDIO_EXIT_UNKNOWN');open();return;}this.held.add(key);this.store.transaction(s=>{s.coordinators||={};s.coordinators[key]={sessionId,scope:scopeKey(scope),state:'queued'};return null;});this.coordinatorQueue.set(key,open);this.tick();}
  releaseCoordinator(scope,sessionId,confirmed){const key=scopeKey(scope)+':'+sessionId;this.store.transaction(s=>{s.coordinators||={};if(confirmed)delete s.coordinators[key];else if(s.coordinators[key])s.coordinators[key].state='quarantined';return null;});if(confirmed){this.coordinators.delete(key);this.held.delete(key);this.coordinatorQueue.delete(key);}else this.coordinators.set(key,'quarantined');this.tick();}
  cancelCoordinator(scope,sessionId){const key=scopeKey(scope)+':'+sessionId;this.coordinatorQueue.delete(key);if(!this.coordinators.has(key)){this.held.delete(key);this.store.transaction(s=>{if(s.coordinators)delete s.coordinators[key];return null;});}}
  submit(scope,args){if(this.closed)throw fail('E_STUDIO_CLOSED');const e=this.store.enqueue(scope,args);this.scopes.set(e.scope,{ownerId:scope.ownerId,deviceId:scope.deviceId});this.emit(e,{type:'execution',status:e.state});this.tick();return this.project(e);}
  submitGroup(scope,args){if(this.closed)throw fail('E_STUDIO_CLOSED');const executions=this.store.enqueueMany(scope,args);for(const e of executions){this.scopes.set(e.scope,{ownerId:scope.ownerId,deviceId:scope.deviceId});this.emit(e,{type:'execution',status:e.state});}this.tick();return executions.map(e=>this.project(e));}
  project(e){const keys=['executionId','sessionId','projectId','workspaceId','contextId','toolId','requestId','groupId','dependencies','state','createdAt','startedAt','finishedAt','code','originDeviceId'];return Object.fromEntries(keys.filter(k=>e[k]!==undefined).map(k=>[k,e[k]]));}
  emit(e,value){this.onEvent?.({ownerId:this.scopes.get(e.scope)?.ownerId,deviceId:this.scopes.get(e.scope)?.deviceId,sessionId:e.sessionId},{...value,executionId:e.executionId,projectId:e.projectId,workspaceId:e.workspaceId,contextId:e.contextId,originDeviceId:e.originDeviceId,requestId:e.requestId});}
  tick(){if(this.closed||this.pumping)return;this.pumping=true;queueMicrotask(()=>{try{this.drain();}catch(error){this.lastError=error.code||'E_STUDIO_SCHEDULE';if(error.code==='E_STUDIO_BUSY')setTimeout(()=>this.tick(),100).unref?.();}finally{this.pumping=false;}});}
  drain(){
    if(this.closed||this.cancelling)return;
    const current=this.store.read();
    for(const [id,slot]of this.active)if(slot.closing&&current.executions.find(e=>e.executionId===id)?.code==='E_STUDIO_RECONCILED')this.active.delete(id);
    for(const [key,state]of this.coordinators)if(state==='quarantined'&&!current.coordinators?.[key]){this.coordinators.delete(key);this.held.delete(key);}
    this.reportedReconciliations||=new Set();for(const e of current.executions)if(e.code==='E_STUDIO_RECONCILED'&&!this.reportedReconciliations.has(e.executionId)){
      this.reportedReconciliations.add(e.executionId);if(this.scopes.has(e.scope))this.emit(e,{type:'execution',status:e.state,code:e.code});
    }
    const occupied=()=>this.active.size+this.coordinators.size+this.store.read().executions.filter(e=>e.state==='quarantined'&&!this.active.has(e.executionId)).length;
    for(const [key,open]of this.coordinatorQueue){
      if(occupied()>=this.capacity)break;
      // A foreground coordinator waits for its project's current writer to stop.
      if([...this.active.values()].some(a=>a.execution.scope+':'+a.execution.sessionId===key))continue;
      this.coordinatorQueue.delete(key);this.coordinators.set(key,'running');this.store.transaction(s=>{s.coordinators[key].state='starting';return null;});try{open();}catch{this.coordinators.set(key,'quarantined');this.store.transaction(s=>{s.coordinators[key].state='quarantined';return null;});}
    }
    for(const scope of this.scopes.values())for(const e of this.store.executions(scope)){
      if(occupied()>=this.capacity)return;
      if(e.state!=='queued')continue;
      const key=e.scope+':'+e.sessionId;
      if(this.held.has(key))continue;
      if(!this.isParallel(scope,e.sessionId)&&[...this.active.values()].some(a=>a.execution.scope===e.scope&&a.execution.sessionId===e.sessionId))continue;
      const claimed=this.store.claim(scope,e.executionId);if(!claimed){const changed=this.store.executions(scope,e.sessionId).find(x=>x.executionId===e.executionId);if(changed?.state==='failed')this.emit(changed,{type:'execution',status:'failed',code:changed.code});continue;}
      const slot={scope,execution:claimed,runner:null,closing:false,permissions:new Map()};this.active.set(e.executionId,slot);
      this.emit(claimed,{type:'execution',status:'starting'});
      try{
        const context=this.store.read().contexts.find(c=>c.contextId===e.contextId);
        slot.runner=this.runnerFactory({ownerId:scope.ownerId,deviceId:scope.deviceId,sessionId:e.sessionId,permissionMode:e.permissionMode,selection:e.selection,
          resumeRequired:context.established,studio:{projectId:e.projectId,workspaceId:e.workspaceId,contextId:e.contextId,executionId:e.executionId,fence:claimed.fence}},event=>{void this.event(slot,event).catch(error=>this.end(slot,'failed',error.code||'E_STUDIO_EXECUTION'));});
      }catch(error){void this.end(slot,'failed',error.code||'E_STUDIO_EXECUTION',true);}
    }
  }
  async event(slot,event){
    const e=slot.execution;if(slot.closing||this.active.get(e.executionId)!==slot)return;
    this.store.assertExecution(slot.scope,e.executionId,e.fence);
    if(event.type==='ready'){
      this.store.established(slot.scope,e.contextId);this.store.transition(slot.scope,e.executionId,e.fence,'running');
      const project=this.store.get(slot.scope,e.projectId);
      const assignment='工作室已将本条请求按工程拆分。你本次只负责工程 '+JSON.stringify(project.name)+'，其他目标由各自的独立执行器处理。即使原请求提到多个工程，也只在 /work/project 完成属于当前工程的部分；无需寻找、列出或访问其他工程，不要要求将其他工程挂载进当前工作区。只汇报当前工程的结果。\n\n本条原始请求：\n'+e.text;
      slot.runner.send({type:'prompt',requestId:e.requestId,text:assignment,...(e.images?.length?{images:e.images}:{}),...(e.reference?{reference:e.reference}:{})});
      this.emit(e,{type:'execution',status:'running'});return;
    }
    if(event.type==='capability'){
      const result=await devices.run(e.originDeviceId,async()=>{
        this.store.assertExecution(slot.scope,e.executionId,e.fence);
        if(!this.toolHandler)throw fail('E_FACTORY_UNAVAILABLE');
        return this.toolHandler(event,{...slot.scope,sessionId:e.sessionId,studio:{projectId:e.projectId,workspaceId:e.workspaceId,contextId:e.contextId,executionId:e.executionId,fence:e.fence}},v=>this.emit(e,v));
      }).catch(error=>{
        const code=/^E_[A-Z0-9_]{1,64}$/.test(error.code||'')?error.code:'E_STUDIO_TOOL',message=blockedCapability[code];
        return {ok:false,code,...(message&&['harmony_project_prepare','harmony_project_install'].includes(event.name)?{retryable:false,message,next:'停止本轮，不要重新构建或反复调用工具；等待用户恢复连接或配置后发起新请求。'}:{})};
      });
      if(!slot.closing){
        this.store.assertExecution(slot.scope,e.executionId,e.fence);slot.runner.send({type:'toolResult',id:event.id,result});
        if(result.ok===false&&result.retryable===false){this.emit(e,{type:'message',text:result.message});await this.end(slot,'failed',result.code);}
      }return;
    }
    if(event.type==='permission'){
      if(e.permissionMode==='auto'){const option=event.options?.find(o=>o.kind==='allow_once');slot.runner.send({type:'permission',permissionId:event.permissionId,optionId:option?.optionId??null});return;}
      slot.permissions.set(String(event.permissionId),{options:new Map((event.options||[]).map(o=>[o.optionId,o.kind])),toolCallId:event.toolCallId});this.store.transition(slot.scope,e.executionId,e.fence,'waiting_permission');
    }
    if(event.type==='complete')return this.end(slot,event.stopReason==='cancelled'?'cancelled':'completed');
    if(event.type==='failure'||event.type==='connectionClosed')return this.end(slot,'failed',event.code);
    if(event.type==='message'){
      const text=String(event.text||'').slice(0,128*1024);
      for(let start=0;start<text.length;){let end=Math.min(start+1800,text.length);if(/[\uD800-\uDBFF]/.test(text[end-1]||''))end--;this.emit(e,{type:'message',text:text.slice(start,end)});start=end;}return;
    }
    if(event.type==='activity'){if(slot.activitySent)return;slot.activitySent=true;}
    if(['permission','tool','plan','activity','delivery'].includes(event.type))this.emit(e,event);
  }
  async end(slot,state,code,neverStarted=false){
    if(slot.closing)return;slot.closing=true;const e=slot.execution;let exited=neverStarted||!slot.runner;
    if(slot.runner){try{exited=typeof slot.runner.closeAndWait==='function'?await slot.runner.closeAndWait():false;if(!exited)slot.runner.close();}catch{exited=false;}}
    const result=this.store.finish(slot.scope,e.executionId,e.fence,state,{exited,code});
    if(exited)this.active.delete(e.executionId);this.emit(e,{type:'execution',status:result.state,code:result.code});this.tick();
  }
  async cancel(scope,{sessionId,executionId,projectId}={}){
    const owned=this.store.executions(scope,sessionId);
    if(executionId&&!owned.some(e=>e.executionId===executionId)||projectId&&!this.store.list(scope).some(p=>p.projectId===projectId))throw fail('E_STUDIO_EXECUTION');
    this.cancelling=(this.cancelling||0)+1;
    try{const targets=this.store.executions(scope,sessionId).filter(e=>(!executionId||e.executionId===executionId)&&(!projectId||e.projectId===projectId));
      for(const e of targets.filter(e=>e.state==='queued')){const v=this.store.cancelQueued(scope,e.executionId);this.emit(v,{type:'execution',status:'cancelled'});}
      for(const e of targets.filter(e=>e.state!=='queued')){const slot=this.active.get(e.executionId);if(slot&&!slot.closing){this.store.transition(scope,e.executionId,e.fence,'stopping');slot.runner?.send({type:'cancel'});await this.end(slot,'cancelled');}}
    }finally{this.cancelling--;this.tick();}return {stopping:false};
  }
  permission(scope,{executionId,permissionId,optionId}){
    const slot=this.active.get(executionId);if(!slot||slot.execution.scope!==scopeKey(scope)||!slot.permissions.has(String(permissionId))||slot.closing)throw fail('E_AGENT_PERMISSION');
    const pending=slot.permissions.get(String(permissionId));if(optionId!==null&&!pending.options.has(optionId))throw fail('E_AGENT_PERMISSION');
    this.store.assertExecution(scope,executionId,slot.execution.fence);slot.runner.send({type:'permission',permissionId,optionId});slot.permissions.delete(String(permissionId));
    this.store.transition(scope,executionId,slot.execution.fence,'running');this.emit(slot.execution,{type:'permissionResolved',permissionId,toolCallId:pending.toolCallId,selectedOptionId:optionId,selectedOptionKind:pending.options.get(optionId)||'cancelled'});return {resolved:true};
  }
  busy(scope,sessionId){return this.store.executions(scope,sessionId).some(e=>['queued','starting','running','waiting_permission','stopping','quarantined'].includes(e.state));}
  async close(){this.closed=true;await Promise.all([...this.active.values()].map(slot=>this.end(slot,'interrupted','E_STUDIO_SHUTDOWN')));}
}
module.exports={StudioScheduler};
