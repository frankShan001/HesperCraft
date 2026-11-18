'use strict';
const path=require('node:path');
const {StudioStore}=require('../../control-plane/src/studio-store.cjs');
const {StudioScheduler}=require('./studio-scheduler');
const devices=require('./device-context');
const fail=code=>Object.assign(Error(code),{code});
const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
class StudioService{
  constructor({directory,sessions,runnerFactory,onEvent,toolHandler,executor,sourceReader,capacity=1}){
    Object.assign(this,{sessions,executor,sourceReader});this.permissions=new Map();this.store=new StudioStore(path.join(directory,'studio'));
    this.scheduler=new StudioScheduler({store:this.store,runnerFactory,onEvent,toolHandler,capacity});
  }
  session(scope){return this.sessions.scoped(scope.ownerId,scope.deviceId,scope.sessionId);}
  async create(scope,args,requestId){
    this.session(scope);if(Object.keys(args).some(k=>!['name','source'].includes(k)))throw fail('E_STUDIO_INPUT');
    const p=this.store.create(scope,{...args,requestId});
    if(args.source&&!p.source.sourceId){
      if(!this.sourceReader)throw fail('E_STUDIO_SOURCE_UNAVAILABLE');
      await this.sourceReader(scope,p.source,(root,repositoryRoot)=>this.store.importSource(scope,p.projectId,root,p.source));
    }
    return {ok:true,project:this.store.publicProject(this.store.get(scope,p.projectId))};
  }
  run(scope,args,requestId,{images,reference}={}){
    const selection=this.validate(scope,args);
    const session=this.session(scope);
    const submitted=this.scheduler.submitGroup(scope,args.targets.map((target,i)=>({...target,sessionId:scope.sessionId,toolId:selection.toolId,selection,
      permissionMode:session.permissionMode||'ask',images,reference,originDeviceId:devices.current()||scope.deviceId,groupId:requestId,requestId:requestId+'-'+i})));
    return {ok:true,executions:submitted};
  }
  validate(scope,args){
    if(!args||Object.keys(args).some(k=>k!=='targets'))throw fail('E_STUDIO_INPUT');
    const session=this.session(scope);if(session.archived)throw fail('E_SESSION_ARCHIVED');
    if((session.permissionMode||'ask')==='full')throw fail('E_STUDIO_MAINTENANCE_MODE');
    if(!Array.isArray(args.targets)||!args.targets.length||args.targets.length>4||new Set(args.targets.map(t=>t.projectId)).size!==args.targets.length)throw fail('E_STUDIO_TARGET');
    const selection=session.selection||scope.selection;
    if(!selection?.toolId)throw fail('E_AI_NOT_CONFIGURED');
    // Validate the entire group before admitting any member.
    for(const target of args.targets){
      if(Object.keys(target).some(k=>!['projectId','workspaceId','text','dependencies'].includes(k))||!identifier(target.projectId)||typeof target.text!=='string'||!target.text.trim()||target.text.length>12000)throw fail('E_STUDIO_TARGET');
      this.store.workspace(scope,target.projectId,target.workspaceId);
      const project=this.store.get(scope,target.projectId);if(project.source.kind==='imported'&&!project.source.sourceId)throw fail('E_STUDIO_SOURCE_UNAVAILABLE');
    }
    const records=this.store.executions(scope);
    if(records.filter(e=>!['completed','failed','cancelled','interrupted'].includes(e.state)).length+args.targets.length>100)throw fail('E_STUDIO_QUOTA');
    for(const target of args.targets)if(target.dependencies!==undefined&&(!Array.isArray(target.dependencies)||target.dependencies.length>10||!target.dependencies.every(dep=>records.some(e=>e.executionId===dep&&e.sessionId===scope.sessionId))))throw fail('E_STUDIO_DEPENDENCY');
    return selection;
  }
  async capability(call,scope){
    if(scope.studio)throw fail('E_STUDIO_COORDINATOR_ONLY');
    if(call.name==='studio_project_create')return this.create(scope,call.args,call.id);
    if(call.name==='studio_project_list')return this.page(scope,call.args||{});
    if(call.name==='studio_project_run')return this.run(scope,call.args,call.id);
    if(call.name==='studio_project_update_source'){
      this.session(scope);const a=call.args;if(!a||Object.keys(a).some(k=>!['projectId','source'].includes(k))||!this.sourceReader)throw fail('E_STUDIO_INPUT');
      this.store.get(scope,a.projectId);const source=require('../../control-plane/src/studio-store.cjs').sourceRef(a.source);if(source.kind!=='imported')throw fail('E_STUDIO_SOURCE');
      return this.sourceReader(scope,source,root=>({ok:true,project:this.store.updateSource(scope,a.projectId,source,root,call.id)}));
    }
    throw fail('E_STUDIO_TOOL');
  }
  async handle(req){
    const a=req.args||{},scope={ownerId:req.ownerId,deviceId:req.deviceId,sessionId:a.sessionId};this.session(scope);
    if(a.action==='list')return this.page(scope,a);
    if(a.action==='create')return this.create(scope,{name:a.name,...(a.source?{source:a.source}:{})},req.requestId);
    if(a.action==='configure'){this.scheduler.configure(scope,a.sessionId,a.parallel);return {parallel:a.parallel,capacity:this.scheduler.capacity};}
    if(a.action==='run')return this.run(scope,{targets:a.targets},req.requestId);
    if(a.action==='stop')return this.scheduler.cancel(scope,{sessionId:a.sessionId,executionId:a.executionId,projectId:a.projectId});
    if(a.action==='permission')return this.permission(scope,a);
    throw fail('E_STUDIO_OPERATION');
  }
  page(scope,args){
    this.scheduler.tick();
    const cursor=args.cursor===undefined?0:Number(args.cursor);if(!Number.isSafeInteger(cursor)||cursor<0)throw fail('E_STUDIO_INPUT');
    const projects=this.store.list(scope),limit=20;
    const executions=this.store.executions(scope,scope.sessionId),terminal=e=>['completed','failed','cancelled','interrupted'].includes(e.state);
    return {ok:true,projects:projects.slice(cursor,cursor+limit),cursor,nextCursor:cursor+limit<projects.length?String(cursor+limit):'',
      executions:[...executions.filter(e=>!terminal(e)).slice(0,16),...executions.filter(terminal).slice(-4)].map(e=>this.scheduler.project(e)),capacity:this.scheduler.capacity,parallel:this.scheduler.isParallel(scope,scope.sessionId)};
  }
  projectEvent(scope,event){
    const {publicText,compactToolText,factoryToolLabel}=require('./conversation-service');
    const p=this.store.get(scope,event.projectId);const value={...event,projectName:p.name,appId:p.appId||undefined};
    if(event.type==='message')value.text=publicText(event.text,1800);
    if(event.type==='tool'){value.title=factoryToolLabel(event.rawInput)||factoryToolLabel({name:event.title})||publicText(event.title,150)||'调用工作室工具';
      value.text=compactToolText([event.rawInput,...(event.content||[]).map(c=>c.content?.text||c.newText||''),event.rawOutput].filter(Boolean).map(v=>typeof v==='string'?v:JSON.stringify(v)).join('\n'));
      delete value.rawInput;delete value.rawOutput;delete value.content;delete value.locations;}
    if(event.type==='plan'){value.text=publicText((event.entries||[]).map(e=>e.content).join('\n'),2300);delete value.entries;}
    if(event.type==='activity')value.text='AI 正在分析与执行';
    if(event.type==='permission'){value.title=publicText(event.title,500);value.options=(event.options||[]).slice(0,8).map(o=>({optionId:o.optionId,name:publicText(o.name,100),kind:o.kind}));}
    if(event.type==='permission'){
      const key=event.executionId+'-'+require('node:crypto').createHash('sha256').update(String(event.permissionId)).digest('hex').slice(0,12);
      this.permissions.set(key,{scopeKey:require('../../control-plane/src/studio-store.cjs').scopeKey(scope),sessionId:scope.sessionId,executionId:event.executionId,permissionId:event.permissionId});value.permissionId=key;
    }
    if(event.type==='permissionResolved')for(const [key,p]of this.permissions)if(p.executionId===event.executionId&&p.permissionId===event.permissionId){value.permissionId=key;this.permissions.delete(key);break;}
    return value;
  }
  completedGroup(scope,event){
    if(event.type!=='execution'||!['completed','failed','cancelled','interrupted'].includes(event.status))return null;
    return this.store.transaction(s=>{const e=s.executions.find(e=>e.executionId===event.executionId);if(!e?.groupId)return null;
      const group=s.executions.filter(x=>x.scope===e.scope&&x.sessionId===e.sessionId&&x.groupId===e.groupId);
      if(group.some(x=>!['completed','failed','cancelled','interrupted'].includes(x.state))||group.some(x=>x.groupReported))return null;
      for(const x of group)x.groupReported=true;
      return {type:'complete',requestId:e.groupId,stopReason:group.every(x=>x.state==='completed')?'end_turn':'partial',text:'工程执行已结束；安装结果以独立交付回执为准。'};
    });
  }
  permission(scope,args){
    const pending=this.permissions.get(args.permissionId);
    if(!pending||pending.scopeKey!==require('../../control-plane/src/studio-store.cjs').scopeKey(scope)||pending.sessionId!==scope.sessionId)throw fail('E_AGENT_PERMISSION');
    const result=this.scheduler.permission(scope,{executionId:pending.executionId,permissionId:pending.permissionId,optionId:args.optionId});this.permissions.delete(args.permissionId);return result;
  }
  busy(scope,sessionId){return this.scheduler.busy(scope,sessionId);}
  close(){return this.scheduler.close();}
}
module.exports={StudioService};
