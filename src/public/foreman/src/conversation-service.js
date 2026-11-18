'use strict';
const devices=require('./device-context');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {StringDecoder}=require('node:string_decoder');
const fail=code=>Object.assign(new Error(code),{code});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
function failureMessage(code){
  const messages={E_AI_UNAUTHORIZED:'AI 工具授权不可用，请到环境设置的 AI 工具页恢复授权，再回到本对话继续。',
    E_AGENT_PROTOCOL_UNSUPPORTED:'所选工具尚未接通原生会话，请选择已验证的 CodeBuddy。已有消息和工作区保留。',
    E_AGENT_SESSION_BUSY:'这段原生会话仍在工作室运行，请稍后重新连接，不要重复启动另一份。',
    E_AGENT_RESUME_UNSUPPORTED:'所选工具不能恢复此原生会话。工作区保留，请先在工作室核对工具的恢复能力。',
    E_STUDIO_MIGRATION_REQUIRED:'此历史会话含旧工作目录，请先在工作室核对工程归属并完成迁移。原源码和原生会话保留。',
    E_STUDIO_EXIT_UNKNOWN:'执行环境退出状态尚未确认。工程保持锁定，请先在工作室核对并恢复。',
    E_AI_PROFILE_CHANGED:'所选工具或账号配置已变化，请重新选择可用配置后继续，原工作区保留。',
    E_AGENT_TIMEOUT:'AI 会话接入超时，工作区保留，请检查工作室和 AI 服务连接后继续。'};
  return messages[code]||'AI 本轮执行未完成，已保留消息、工具过程和工作区。可以在此对话继续说明如何处理。';
}
function publicText(value,limit=6000) {
  return String(value??'').replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,'[私密内容已隐藏]')
    .replace(/\bBearer\s+\S+/gi,'Bearer [已隐藏]')
    .replace(/((?:access[_-]?token|refresh[_-]?token|api[_-]?key|secret|password|authorization)["']?\s*[:=]\s*)["']?[^\s,;"'}]+/gi,'$1[已隐藏]')
    .replace(/\b(?:sk-proj-|github_pat_|gh[pousr]_)[A-Za-z0-9_-]+/g,'[已隐藏]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g,'$1[已隐藏]@')
    .replace(/([?&](?:token|key|secret|password)=)[^&#\s]+/gi,'$1[已隐藏]').slice(0,limit);
}
function toolText(value) {
  if(Array.isArray(value))return value.map(toolText).join('\n');
  if(value&&typeof value==='object')return value.type==='text'&&typeof value.text==='string'?value.text:JSON.stringify(value);
  const text=String(value??'');
  try{const parsed=JSON.parse(text);if(parsed?.type==='text'&&typeof parsed.text==='string')return parsed.text;}catch{}
  return text;
}
function compactToolText(value) {
  const text=publicText(value,128*1024);
  return text.length<=2300?text:text.slice(0,700)+'\n…中间输出已省略，保留末尾诊断…\n'+text.slice(-1550);
}
function factoryToolLabel(input,depth=0) {
  if(depth>3)return '';
  if(typeof input==='string') {if(input.length>8192)return '';try{return factoryToolLabel(JSON.parse(input),depth+1);}catch{return '';}}
  if(Array.isArray(input))return [...new Set(input.slice(0,8).map(v=>factoryToolLabel(v,depth+1)).filter(Boolean))].join('、');
  if(!input||typeof input!=='object')return '';
  const labels={factory_applications:'查询应用与版本',harmony_project_prepare:'准备鸿蒙工程',harmony_project_install:'签名并交付应用',harmony_project_build:'构建当前工程',studio_checkpoint:'保存工程检查点',studio_project_create:'创建独立工程',studio_project_list:'查询会话工程',studio_project_run:'安排工程执行',studio_project_update_source:'更新工程源码版本'};
  for(const name of [input.name,input.tool,input.toolName,input.tool_name]) {
    if(typeof name==='string'&&Object.hasOwn(labels,name.split('__').at(-1)))return labels[name.split('__').at(-1)];
  }
  return factoryToolLabel(input.function||input.input||input.tool_calls||input.calls,depth+1);
}
const genericToolTitle=title=>!title||['DeferExecuteTool','调用节点工具','调用工作室工具','工具操作'].includes(title);
class HelperSession {
  constructor(input,onEvent,{command,spawnProcess=spawn}={}) {
    this.strictTermination=!!input.studio||input.studioCoordinator===true;this.terminationConfirmed=false;
    if(!command){const {readExecutorConfig}=require('../../control-plane/src/executor.cjs');command=readExecutorConfig('/etc/harmony-node/control-executor.json');}
    this.child=spawnProcess(command[0],command.slice(1),{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.ready=false;this.closed=false;this.buffer='';const decoder=new StringDecoder('utf8');
    this.child.stdout.on('data',b=>{
      this.buffer+=typeof b==='string'?b:decoder.write(b);
      if(Buffer.byteLength(this.buffer)>2*1024*1024)return this.fail(onEvent,'E_AGENT_FRAME');
      while(this.buffer.includes('\n')) {
        const at=this.buffer.indexOf('\n'),line=this.buffer.slice(0,at);this.buffer=this.buffer.slice(at+1);
        let value;try{value=JSON.parse(line);}catch{return this.fail(onEvent,'E_AGENT_PROTOCOL');}
        if(value.type==='ready')this.ready=true;
        if(value.type==='closed')this.terminationConfirmed=value.terminated===true;
        if(value.ok===false)value={type:'failure',code:value.error?.code||'E_AGENT_FAILED'};
        onEvent(value);
      }
    });
    this.child.stderr?.resume();
    this.child.stdin.on('error',()=>this.fail(onEvent,'E_AGENT_CONNECTION'));
    this.child.on('error',()=>this.fail(onEvent,'E_AGENT_EXECUTABLE'));
    this.child.on('close',()=>this.fail(onEvent,'E_AGENT_CONNECTION'));
    this.send({...input,op:'agent.open'});
  }
  fail(onEvent,code){if(this.closed)return;this.closed=true;this.child.kill('SIGTERM');onEvent({type:'connectionClosed',code});}
  send(value){if(this.closed)throw fail('E_AGENT_CONNECTION');this.child.stdin.write(JSON.stringify(value)+'\n');}
  close(){if(this.closed)return;try{this.send({type:'close'});}catch{}this.closed=true;this.child.stdin.end();this.child.kill('SIGTERM');}
  closeAndWait(){
    if(this.child.exitCode!==null||this.child.signalCode!==null){this.close();return Promise.resolve(!this.strictTermination||this.terminationConfirmed);}
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.child.removeListener('close',done);resolve(false);},this.strictTermination?30000:15000);
      const done=()=>{clearTimeout(timer);resolve(!this.strictTermination||this.terminationConfirmed);};this.child.once('close',done);this.close();
    });
  }
}

class ConversationService {
  constructor({directory,sessions,store,provider,attachments,availability,runnerFactory,command,toolHandler,getReference,idleMs=120000}={}) {
    this.directory=path.join(directory,'conversations');this.sessions=sessions;this.store=store;this.provider=provider;this.attachments=attachments;
    this.runnerFactory=runnerFactory||((input,onEvent)=>new HelperSession(input,onEvent,{command}));this.records=new Map();
    this.toolHandler=toolHandler;
    this.getReference=getReference;
    this.idleMs=idleMs;
    this.availability=availability;
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
    const s=fs.lstatSync(this.directory);if(!s.isDirectory()||s.isSymbolicLink())throw fail('E_CONVERSATION_STORAGE');
  }
  get(scope,sessionId) {
    if(!id(sessionId)||!id(scope.ownerId)||!id(scope.deviceId))throw fail('E_CONVERSATION_INPUT');
    if(sessionId==='default')this.sessions.ensureDefault(scope.ownerId,scope.deviceId);
    const session=this.sessions.scoped(scope.ownerId,scope.deviceId,sessionId);
    const key=crypto.createHash('sha256').update(JSON.stringify([scope.ownerId,scope.deviceId,sessionId])).digest('hex');
    let r=this.records.get(key);
    if(!r){
      const file=path.join(this.directory,key+'.jsonl');let events=[];
      if(fs.existsSync(file)){
        const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>64*1024*1024)throw fail('E_CONVERSATION_STORAGE');
        const raw=fs.readFileSync(file,'utf8');if(raw&&!raw.endsWith('\n'))throw fail('E_CONVERSATION_STORAGE');
        try{events=raw.trim()?raw.trim().split('\n').map(line=>JSON.parse(line)):[];}catch{throw fail('E_CONVERSATION_STORAGE');}
        if(events.some((e,i)=>e.seq!==i+1||typeof e.type!=='string'))throw fail('E_CONVERSATION_STORAGE');
      }
      r={...scope,sessionId,key,file,events,queue:[],runner:null,active:null,opening:false,permissions:new Map()};this.records.set(key,r);
      const unfinished=new Set();for(const e of events){if(e.type==='user')unfinished.add(e.requestId);if(['complete','failure','interrupted'].includes(e.type))unfinished.delete(e.requestId);}
      for(const requestId of unfinished)this.append(r,{type:'interrupted',requestId,text:'工作室会话已重启，工作区保留。发送消息可继续核对与处理。'});
      if(events.length===0)this.importHistory(r);
    }
    r.session=session;return r;
  }
  append(r,event) {
    // A deleted session can never be revived by late agent output.
    if(this.sessions.isDeleted(r.ownerId,r.deviceId,r.sessionId)){r.runner?.close();return null;}
    const origin=r.events.findLast(e=>e.type==='user'&&e.requestId===event.requestId);
    const value={...(origin?.originDeviceId?{originDeviceId:origin.originDeviceId,clientRequestId:origin.clientRequestId}:{}),...event,seq:r.events.length+1,at:new Date().toISOString()};
    const line=JSON.stringify(value)+'\n';if(Buffer.byteLength(line)>14000)throw fail('E_CONVERSATION_EVENT');
    const fd=fs.openSync(r.file,fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_CREAT|(fs.constants.O_NOFOLLOW||0),0o600);
    try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size+Buffer.byteLength(line)>64*1024*1024)throw fail('E_CONVERSATION_STORAGE');fs.writeFileSync(fd,line);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    r.events.push(value);return value;
  }
  importHistory(r) {
    if(!this.store)return;
    for(const t of this.store.list(r.ownerId,r.deviceId).filter(t=>t.kind==='chat'&&t.sessionId===r.sessionId)){
      this.append(r,{type:'user',requestId:t.requestId,text:publicText(t.text,4000),historical:true});
      if(t.result?.summary)this.appendMessage(r,t.requestId,publicText(t.result.summary),{historical:true});
      for(const op of t.result?.operations||[]){let child;try{child=this.store.get(op.taskId,r.ownerId,r.deviceId);}catch{continue;}
        this.append(r,{type:'tool',requestId:t.requestId,toolCallId:'history-'+child.taskId,title:'历史应用操作',status:child.state,
          text:publicText([child.text,child.stage,child.error?.code,child.result?.summary].filter(Boolean).join('\n')),appId:child.appId,historical:true});}
      this.append(r,{type:'complete',requestId:t.requestId,historical:true});
    }
  }
  appendMessage(r,requestId,text,extra={}) {
    for(let start=0;start<text.length;){let end=Math.min(start+1800,text.length);if(/[\uD800-\uDBFF]/.test(text[end-1]||''))end--;
      this.append(r,{...extra,type:'message',requestId,text:text.slice(start,end)});start=end;}
  }
  event(r,value) {
    if(this.sessions.isDeleted(r.ownerId,r.deviceId,r.sessionId)){r.runner?.close();return;}
    const requestId=value.requestId||r.active;
    if(value.type==='failure'&&r.opening&&!r.active){
      for(const pending of r.queue)this.append(r,{type:'failure',requestId:pending.requestId,code:publicText(value.code,60),text:failureMessage(value.code)});
      r.queue=[];r.opening=false;const runner=r.runner;r.runner=null;if(this.studio)this.closeCoordinator(r,runner);else runner?.close();return;
    }
    if(value.type==='delivery'){this.append(r,{type:'delivery',requestId,operationId:value.operationId,text:publicText(value.text),appId:value.appId});return;}
    if(value.type==='capability'){
      const runner=r.runner;
      const physical=r.activeDeviceId||r.deviceId;
      Promise.resolve().then(()=>devices.run(physical,()=>{if(!this.toolHandler)throw fail('E_FACTORY_UNAVAILABLE');return this.toolHandler(value,{ownerId:r.ownerId,deviceId:r.deviceId,sessionId:r.sessionId,key:r.key,selection:r.session.selection},event=>this.event(r,{...event,requestId:r.active}));}))
        .then(result=>{if(r.runner===runner){
          runner.send({type:'toolResult',id:value.id,result});
          // A coordinator holds the session's execution slot until its native
          // turn ends. After durable admission, yield that turn rather than
          // letting the model poll work which cannot start while it is running.
          // Native cancellation ends only this prompt; it does not cancel jobs.
          if(this.studio&&value.name==='studio_project_run'&&result?.ok===true&&result.executions?.some(e=>e.state==='queued')&&r.active){
            r.handoffRequestId=r.active;
            this.append(r,{type:'activity',requestId:r.active,text:'制作要求已交给独立工程，正在启动执行。后续结果会继续显示在此会话。'});
            runner.send({type:'cancel'});
          }
        }},error=>{if(r.runner===runner)runner.send({type:'toolResult',id:value.id,result:{ok:false,code:error.code||'E_FACTORY_OPERATION',diagnostic:publicText(error.diagnostic||error.message,3000)}});});
      return;
    }
    if(value.type==='ready'){r.opening=false;this.sessions.noteNativeSession?.(r.ownerId,r.deviceId,r.sessionId,value.toolId,this.studio?'coordinator':'legacy');this.append(r,{type:'activity',toolId:publicText(value.toolId,60),text:'已接入 '+publicText(value.toolId,60)+' 原生会话，工作区持续保存。'});this.pump(r);return;}
    if(value.type==='connectionClosed'){
      const runner=r.runner;r.runner=null;r.opening=false;if(this.studio)this.closeCoordinator(r,runner);
      for(const pending of [r.active,...r.queue.map(q=>q.requestId)].filter(Boolean))this.append(r,{type:'failure',requestId:pending,code:value.code||'E_AGENT_CONNECTION',text:'AI 连接已结束，已有消息和工作区保留，可继续发送。'});
      r.active=null;r.queue=[];r.permissions.clear();return;
    }
    if(value.type==='permission'){
      const options=(value.options||[]).filter(x=>id(x.optionId)&&typeof x.name==='string').slice(0,8).map(x=>({optionId:x.optionId,name:publicText(x.name,100),kind:publicText(x.kind,40)}));
      if((this.sessions.scoped(r.ownerId,r.deviceId,r.sessionId).permissionMode||'ask')!=='ask') {
        const selected=options.find(o=>o.kind==='allow_once');
        r.runner?.send({type:'permission',permissionId:String(value.permissionId),optionId:selected?.optionId??null});
        this.append(r,{type:'activity',requestId,text:selected?'已按权限模式自动允许：'+publicText(value.title,200):'工作室未提供单次授权选项，本次操作已取消。'});return;
      }
      const permissionId=String(value.permissionId),toolCallId=publicText(value.toolCallId,150)||undefined;
      r.permissions.set(permissionId,{requestId,options,toolCallId});
      this.append(r,{type:'permission',requestId,permissionId,toolCallId,title:publicText(value.title,500),options});return;
    }
    if(value.type==='message'){
      const text=publicText(value.text,128*1024);
      this.appendMessage(r,requestId,text);
      return;
    }
    if(value.type==='tool'){
      let title=publicText(value.title,200);const parts=[];
      if(genericToolTitle(title)) {
        const previous=r.events.findLast(e=>e.type==='tool'&&e.requestId===requestId&&e.toolCallId===value.toolCallId);
        title=factoryToolLabel(value.rawInput)||(!genericToolTitle(previous?.title)?previous.title:'调用工作室工具');
      } else title=factoryToolLabel({name:title})||title;
      if(value.rawInput)parts.push(toolText(value.rawInput));
      for(const c of value.content||[]){if(c.type==='content'&&c.content?.type==='text')parts.push(toolText(c.content.text));else if(c.type==='diff')parts.push((c.path||'')+'\n'+(c.newText||''));}
      if(value.rawOutput)parts.push(toolText(value.rawOutput));
      this.append(r,{type:'tool',requestId,toolCallId:publicText(value.toolCallId,150),title,status:publicText(value.status,50),kind:publicText(value.kind,50),text:compactToolText([...new Set(parts)].join('\n'))});return;
    }
    if(value.type==='plan'){this.append(r,{type:'plan',requestId,text:publicText((value.entries||[]).map(e=>(e.status||'pending')+' · '+e.content).join('\n'),2300)});return;}
    if(value.type==='activity'){
      if(r.events.at(-1)?.type==='activity'&&r.events.at(-1)?.requestId===requestId)return;
      this.append(r,{type:'activity',requestId,text:'AI 正在分析与执行'});return;
    }
    if(['started','complete','failure'].includes(value.type)){
      const handoff=value.type==='complete'&&r.handoffRequestId===requestId;
      this.append(r,{type:value.type,requestId,stopReason:handoff?'end_turn':publicText(value.stopReason,50),code:publicText(value.code,60),...(value.type==='failure'?{text:failureMessage(value.code)}:{})});
      if(r.handoffRequestId===requestId&&['complete','failure'].includes(value.type))r.handoffRequestId=null;
      if(['complete','failure'].includes(value.type)){r.active=null;for(const [k,p] of r.permissions)if(p.requestId===requestId)r.permissions.delete(k);this.pump(r);this.releaseIdle(r);}
    }
  }
  closeCoordinator(r,runner){
    if(!runner)return;
    r.changingMode=true;
    void Promise.resolve().then(()=>runner.closeAndWait()).catch(()=>false).then(ended=>{r.changingMode=false;this.studio.scheduler.releaseCoordinator(r,r.sessionId,ended);
      if(!ended)this.append(r,{type:'failure',code:'E_STUDIO_EXIT_UNKNOWN',text:'执行环境退出状态尚未确认，请先在工作室核对。'});});
  }
  releaseIdle(r){
    if(this.studio&&!r.opening&&!r.active&&!r.queue.length&&r.runner){
      const runner=r.runner;r.runner=null;this.closeCoordinator(r,runner);return;
    }
    clearTimeout(r.idleTimer);if(!this.idleMs||r.opening||r.active||r.queue.length||!r.runner)return;
    const runner=r.runner;r.idleTimer=setTimeout(()=>{if(r.runner===runner&&!r.active&&!r.queue.length){runner.close();r.runner=null;}},this.idleMs);r.idleTimer.unref?.();
  }
  pump(r){if(r.opening||!r.runner||r.active||!r.queue.length)return;clearTimeout(r.idleTimer);const q=r.queue.shift();r.active=q.requestId;r.activeDeviceId=q.originDeviceId||r.deviceId;const {originDeviceId,clientRequestId,...prompt}=q;r.runner.send({type:'prompt',...prompt});}
  async handle(request) {
    const {ownerId,deviceId,op}=request,a={...request.args},r=this.get({ownerId,deviceId},a.sessionId);
    if(op==='conversation.studio'){
      if(!this.studio)throw fail('E_STUDIO_UNAVAILABLE');
      return {sessionId:r.sessionId,...await this.studio.handle(request)};
    }
    if(op==='conversation.configure') {
      if(Object.keys(a).some(k=>!['sessionId','permissionMode'].includes(k))||!['ask','auto','full'].includes(a.permissionMode))throw fail('E_CONVERSATION_INPUT');
      const previous=this.sessions.scoped(ownerId,deviceId,r.sessionId).permissionMode||'ask';
      const changesScope=(previous==='full')!==(a.permissionMode==='full');
      if(r.changingMode||changesScope&&(r.active||r.opening||r.queue.length||this.studio?.busy({ownerId,deviceId},r.sessionId)))throw fail('E_AGENT_MODE_BUSY');
      if(changesScope&&r.runner){
        clearTimeout(r.idleTimer);r.changingMode=true;const runner=r.runner;
        try{const ended=runner.closeAndWait?await runner.closeAndWait():(runner.close(),true);r.runner=null;if(!ended)throw fail('E_AGENT_MODE_BUSY');}
        finally{r.changingMode=false;}
      }
      r.session=this.sessions.setPermissionMode(ownerId,deviceId,r.sessionId,a.permissionMode);
      if(a.permissionMode!=='ask')for(const [permissionId,pending]of r.permissions){
        const selected=pending.options.find(o=>o.kind==='allow_once');r.runner?.send({type:'permission',permissionId,optionId:selected?.optionId??null});
        r.permissions.delete(permissionId);this.append(r,{type:'permissionResolved',requestId:pending.requestId,permissionId,toolCallId:pending.toolCallId,
          selectedOptionId:selected?.optionId??null,selectedOptionName:selected?.name,selectedOptionKind:selected?.kind||'cancelled'});
      }
      this.append(r,{type:'configuration',permissionMode:a.permissionMode});
      return {sessionId:r.sessionId,permissionMode:a.permissionMode};
    }
    if(op==='conversation.history') {
      if(Object.keys(a).some(k=>!['sessionId','beforeSeq','limit'].includes(k)))throw fail('E_CONVERSATION_INPUT');
      const before=a.beforeSeq??r.events.length+1,limit=a.limit??50;
      if(!Number.isSafeInteger(before)||before<1||before>r.events.length+1||!Number.isInteger(limit)||limit<1||limit>100)throw fail('E_CONVERSATION_CURSOR');
      const items=[];let bytes=1024;
      // Outstanding authorizations need their complete event context. Replay
      // forward in bounded pages instead of skipping them with a tail snapshot.
      const replay=before===r.events.length+1&&r.permissions.size>0;
      const candidates=replay?r.events:r.events.slice(0,before-1).reverse();
      for(const e of candidates){const n=Buffer.byteLength(JSON.stringify(e));if(items.length&&(items.length>=limit||bytes+n>15000))break;
        const {clientRequestId,...value}=e;
        if(e.requestId)value.requestId=(e.originDeviceId||deviceId)===(devices.current()||deviceId)?clientRequestId||e.requestId:'shared-'+crypto.createHash('sha256').update(e.requestId+'\0'+(e.originDeviceId||deviceId)).digest('hex').slice(0,40);
        if(replay)items.push(value);else items.unshift(value);bytes+=n;
      }
      const session=this.sessions.scoped(ownerId,deviceId,r.sessionId),availability=await this.availability?.one(session);
      return {sessionId:r.sessionId,snapshot:true,firstSeq:items[0]?.seq??before,nextSeq:items.at(-1)?.seq??before-1,
        hasEarlier:(items[0]?.seq??before)>1,hasMore:replay&&(items.at(-1)?.seq??0)<r.events.length,events:items,availability,sessionSeq:session.seq||0,boundToolId:session.boundToolId||'',
        permissionMode:session.permissionMode||'ask',running:before===r.events.length+1&&(!!r.active||r.opening||r.queue.length>0||!!this.studio?.busy({ownerId,deviceId},r.sessionId))};
    }
    if(op==='conversation.events'){
      if(Object.keys(a).some(k=>!['sessionId','afterSeq','limit'].includes(k))||!Number.isSafeInteger(a.afterSeq??0)||(a.afterSeq??0)<0||(a.afterSeq??0)>r.events.length)throw fail('E_CONVERSATION_CURSOR');
      const items=[];let bytes=512;const limit=a.limit??30;if(!Number.isInteger(limit)||limit<1||limit>50)throw fail('E_CONVERSATION_INPUT');
      for(const e of r.events.slice(a.afterSeq??0)){const n=Buffer.byteLength(JSON.stringify(e));if(items.length&&(items.length>=limit||bytes+n>15000))break;const {clientRequestId,...value}=e;
        if(e.requestId)value.requestId=(e.originDeviceId||deviceId)===(devices.current()||deviceId)?clientRequestId||e.requestId:'shared-'+crypto.createHash('sha256').update(e.requestId+'\0'+(e.originDeviceId||deviceId)).digest('hex').slice(0,40);
        items.push(value);bytes+=n;}
      const session=this.sessions.scoped(ownerId,deviceId,r.sessionId);
      const availability=await this.availability?.one(session);
      return {sessionId:r.sessionId,availability,sessionSeq:session.seq||0,boundToolId:session.boundToolId||'',...(session.selection?{selection:{toolId:session.selection.toolId,model:session.selection.model,profileId:session.selection.profileId}}:{}),toolBindingUnknown:session.toolBindingUnknown===true,permissionMode:session.permissionMode||'ask',events:items,nextSeq:items.at(-1)?.seq??a.afterSeq??0,hasMore:r.events.length>(items.at(-1)?.seq??a.afterSeq??0),running:!!r.active||r.opening||r.queue.length>0||!!this.studio?.busy({ownerId,deviceId},r.sessionId)};
    }
    if(op==='conversation.send'){
      const clientRequestId=a.requestId,originDeviceId=devices.current()||deviceId;if(originDeviceId!==deviceId)a.requestId=devices.requestId(a.requestId);
      if(r.changingMode)throw fail('E_AGENT_MODE_BUSY');
      if(Object.keys(a).some(k=>!['sessionId','requestId','text','attachments','appId','projectIds'].includes(k))||!id(a.requestId)||typeof a.text!=='string'||!a.text.trim()||a.text.length>12000||a.projectIds!==undefined&&(!Array.isArray(a.projectIds)||!a.projectIds.length||a.projectIds.length>4||!a.projectIds.every(id)||new Set(a.projectIds).size!==a.projectIds.length))throw fail('E_CONVERSATION_INPUT');
      const previous=r.events.find(e=>e.type==='user'&&e.requestId===a.requestId);
      const images=a.attachments||[];if(!Array.isArray(images)||images.length>3)throw fail('E_CONVERSATION_INPUT');
      const fingerprint=crypto.createHash('sha256').update(JSON.stringify([a.text,images,a.appId||null,...(a.projectIds?[a.projectIds]:[])])).digest('hex');
      if(previous){if(previous.fingerprint!==fingerprint)throw fail('E_CONVERSATION_CONFLICT');return {accepted:true,requestId:clientRequestId,sessionId:r.sessionId};}
      if(r.session.archived)throw fail('E_SESSION_ARCHIVED');
      if(r.queue.length>=10)throw fail('E_CONVERSATION_BUSY');
      let selection=r.session.selection;
      if(!selection&&typeof this.provider?.capabilities==='function')selection=(await this.provider.capabilities()).defaultSelection;
      // Capabilities may take time; recheck deletion, archival and duplicate admission.
      const session=this.sessions.scoped(ownerId,deviceId,r.sessionId);if(session.archived)throw fail('E_SESSION_ARCHIVED');
      // Discovery can wait on I/O; an explicit selection saved meanwhile wins
      // over an earlier node default before the first message is accepted.
      if(session.selection)selection=session.selection;
      if(r.changingMode)throw fail('E_AGENT_MODE_BUSY');
      if(r.events.some(e=>e.type==='user'&&e.requestId===a.requestId))return this.handle(request);
      if(r.queue.length>=10)throw fail('E_CONVERSATION_BUSY');
      const permissionMode=session.permissionMode||'ask';
      this.sessions.assertTool?.(session,selection?.toolId);
      const availability=await this.availability?.one({...session,selection},{force:true});
      if(availability&&!availability.canSend)throw Object.assign(fail('E_SESSION_CLI_UNAVAILABLE'),{availability});
      // The read-only check awaits a privileged helper. Recheck scope and admission.
      const current=this.sessions.scoped(ownerId,deviceId,r.sessionId);
      if(current.archived)throw fail('E_SESSION_ARCHIVED');
      if(JSON.stringify(current.selection)!==JSON.stringify(session.selection))throw fail('E_AI_PROFILE_CHANGED');
      if(r.events.some(e=>e.type==='user'&&e.requestId===a.requestId))return this.handle(request);
      const signature=JSON.stringify([selection||null,permissionMode==='full']);
      if(r.runner&&r.selectionSignature!==signature){
        if(r.active||r.queue.length||r.opening)throw fail('E_AGENT_MODEL_BUSY');
        r.changingMode=true;const runner=r.runner;
        try{const ended=runner.closeAndWait?await runner.closeAndWait():(runner.close(),true);r.runner=null;if(!ended)throw fail('E_AGENT_MODEL_BUSY');}
        finally{r.changingMode=false;}
      }
      const imagePaths=images.length?this.attachments.images(request,images):[];
      const reference=a.appId&&this.getReference?this.getReference(a.appId):undefined;
      const projectScope={ownerId,deviceId,sessionId:r.sessionId,selection};
      const targets=a.projectIds?.map(projectId=>({projectId,text:a.text}));
      if(targets){if(!this.studio)throw fail('E_STUDIO_UNAVAILABLE');this.studio.validate(projectScope,{targets});}
      if(this.sessions.bindSelection&&selection)r.session=this.sessions.bindSelection(ownerId,deviceId,r.sessionId,selection);
      this.append(r,{type:'user',requestId:a.requestId,text:a.text,fingerprint,originDeviceId,clientRequestId});
      if(this.sessions.noteMessage)this.sessions.noteMessage(ownerId,deviceId,r.sessionId,a.text);
      else this.sessions.touch(ownerId,deviceId,r.sessionId);
      if(targets){
        try{this.studio.run(projectScope,{targets},a.requestId,{images:imagePaths,reference});}
        catch(error){this.append(r,{type:'failure',requestId:a.requestId,code:error.code||'E_STUDIO_ADMISSION',text:'工程执行未受理，原消息已保留。核对工作室状态后，可重新发送。'});}
        return {accepted:true,requestId:clientRequestId,sessionId:r.sessionId};
      }
      r.queue.push({requestId:a.requestId,originDeviceId,clientRequestId,text:a.text,...(imagePaths.length?{images:imagePaths}:{}),...(reference?{reference}:{})});
      if(!r.runner){
        r.opening=true;
        r.selectionSignature=signature;
        const history=[];let historyBytes=2;
        for(const e of r.events.filter(e=>this.studio||e.historical).slice().reverse()){
          const item={type:e.type,text:publicText(e.text,1800),appId:e.appId,projectId:e.projectId};const bytes=Buffer.byteLength(JSON.stringify(item))+1;
          if(historyBytes+bytes>95000)break;history.unshift(item);historyBytes+=bytes;
        }
        const open=()=>{
          try{r.runner=this.runnerFactory({ownerId,deviceId,sessionId:r.sessionId,permissionMode,resumeRequired:current.nativeSessionEstablished===true,...(this.studio?{studioCoordinator:true}:{}),...(selection?{selection}:{}),...(history.length?{history:publicText(JSON.stringify(history),100000)}:{})},value=>{try{this.event(r,value);}catch{r.runner?.close();r.runner=null;r.active=null;r.opening=false;}});}
          catch(e){r.opening=false;r.queue=[];this.append(r,{type:'failure',requestId:a.requestId,code:e.code||'E_AGENT_CONNECTION'});if(this.studio)this.studio.scheduler.releaseCoordinator(r,r.sessionId,true);}
          this.pump(r);
        };
        if(this.studio)this.studio.scheduler.coordinate(r,r.sessionId,open);else open();
      }
      this.pump(r);return {accepted:true,requestId:clientRequestId,sessionId:r.sessionId};
    }
    if(op==='conversation.stop'){
      r.handoffRequestId=null;
      if(Object.keys(a).some(k=>k!=='sessionId'))throw fail('E_CONVERSATION_INPUT');
      for(const q of r.queue)this.append(r,{type:'complete',requestId:q.requestId,stopReason:'cancelled'});r.queue=[];
      if(this.studio&&!r.runner){this.studio.scheduler.cancelCoordinator({ownerId,deviceId},r.sessionId);r.opening=false;}
      if(this.studio)await this.studio.scheduler.cancel({ownerId,deviceId},{sessionId:r.sessionId});
      if(r.active)r.runner?.send({type:'cancel'});return {sessionId:r.sessionId,stopping:!!r.active};
    }
    if(op==='conversation.permission'){
      if(Object.keys(a).some(k=>!['sessionId','permissionId','optionId'].includes(k)))throw fail('E_CONVERSATION_INPUT');
      const pending=r.permissions.get(a.permissionId);
      if(!pending&&this.studio)return this.studio.permission({ownerId,deviceId,sessionId:r.sessionId},a);
      if(!pending||!r.runner||a.optionId!==null&&!pending.options.some(o=>o.optionId===a.optionId))throw fail('E_AGENT_PERMISSION');
      r.runner.send({type:'permission',permissionId:a.permissionId,optionId:a.optionId});r.permissions.delete(a.permissionId);
      const selected=pending.options.find(o=>o.optionId===a.optionId);
      this.append(r,{type:'permissionResolved',requestId:pending.requestId,permissionId:a.permissionId,toolCallId:pending.toolCallId,
        selectedOptionId:a.optionId,selectedOptionName:selected?.name,selectedOptionKind:selected?.kind||'cancelled'});return {sessionId:r.sessionId};
    }
    throw fail('E_CONVERSATION_OPERATION');
  }
  assertSelectionChange(scope,sessionId){
    const r=[...this.records.values()].find(r=>r.ownerId===scope.ownerId&&r.deviceId===scope.deviceId&&r.sessionId===sessionId);
    if(r&&(r.active||r.opening||r.queue.length||r.changingMode)||this.studio?.busy(scope,sessionId))throw fail('E_AGENT_MODEL_BUSY');
  }
  closeSession(scope,sessionId){for(const r of this.records.values())if(r.ownerId===scope.ownerId&&r.deviceId===scope.deviceId&&r.sessionId===sessionId){
    if(this.studio)void this.studio.scheduler.cancel(scope,{sessionId}).catch(()=>{});
    if(this.studio){this.studio.scheduler.cancelCoordinator(scope,sessionId);const runner=r.runner;if(runner)void runner.closeAndWait().then(ended=>this.studio.scheduler.releaseCoordinator(scope,sessionId,ended));}
    clearTimeout(r.idleTimer);
    for(const requestId of [r.active,...r.queue.map(q=>q.requestId)].filter(Boolean))this.append(r,{type:'interrupted',requestId,text:'会话已关闭，已有消息和工作区保留。恢复对话后可以继续。'});
    r.runner?.close();r.runner=null;r.active=null;r.queue=[];r.permissions.clear();
  }}
  async close(){const waits=[];for(const r of this.records.values()){clearTimeout(r.idleTimer);const runner=r.runner;r.runner=null;
    if(runner&&this.studio)waits.push(Promise.resolve().then(()=>runner.closeAndWait()).catch(()=>false).then(confirmed=>this.studio.scheduler.releaseCoordinator(r,r.sessionId,confirmed)));else runner?.close();}
    await Promise.allSettled(waits);await this.studio?.close();}
}
module.exports={ConversationService,HelperSession,publicText,compactToolText,factoryToolLabel};
