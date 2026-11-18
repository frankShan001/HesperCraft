'use strict';
const {installedExternalSource}=require('./source-provenance');
const {projectedAppId}=require('./tasks');
const {publicOperations}=require('./assistant-actions');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const fail = (code, message) => Object.assign(new Error(message), { code });
const validSelection=s=>s&&/^[A-Za-z0-9_-]{1,48}$/.test(s.profileId||'')&&/^[A-Za-z0-9_-]{1,48}$/.test(s.toolId||'')&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(s.model||'')&&/^[a-f0-9]{64}$/.test(s.snapshotSha256||'');
const publicFile = value => typeof value === 'string' &&
  /^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json|entry\/src\/main\/resources\/rawfile\/launcher_design\.json)$/.test(value);
function page(args) {
  const afterSeq = args.afterSeq === undefined ? 0 : args.afterSeq;
  const limit = args.limit === undefined ? 12 : args.limit;
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20)
    throw fail('E_WORKSPACE_PAGE', '分页参数无效。');
  return { afterSeq, limit };
}
function boundedItems(all,limit,view) {
  const items=[]; let bytes=512;
  for (const value of all.slice(0,limit)) {
    const item=view(value),size=Buffer.byteLength(JSON.stringify(item),'utf8');
    if (items.length && bytes+size>18000) break;
    if (size>17000) throw fail('E_WORKSPACE_PAGE','记录内容超出分页限制。');
    items.push(item);bytes+=size;
  }
  return items;
}
function textPage(taskId,source,args) {
  const bytes=Buffer.from(source,'utf8'),offset=args.offset===undefined?0:args.offset,limit=args.limit===undefined?4096:args.limit;
  if (!Number.isSafeInteger(offset)||offset<0||offset>bytes.length||!Number.isSafeInteger(limit)||limit<4||limit>8192||
    (offset<bytes.length&&(bytes[offset]&0xc0)===0x80)) throw fail('E_WORKSPACE_PAGE','文本分页参数无效。');
  let end=Math.min(bytes.length,offset+limit);
  const align=()=>{while(end>offset&&end<bytes.length&&(bytes[end]&0xc0)===0x80)end--;};
  align();
  let result;
  for(;;){
    result={taskId,content:bytes.subarray(offset,end).toString('utf8'),nextOffset:end,hasMore:end<bytes.length};
    if(Buffer.byteLength(JSON.stringify(result),'utf8')<=16000) return result;
    end=offset+Math.floor((end-offset)/2);align();
    if(end<=offset) throw fail('E_WORKSPACE_PAGE','文本分页内容无效。');
  }
}
function text(value, length = 256) {
  if (typeof value !== 'string') return '';
  const preview=redact(value).slice(0,length);
  return /[\uD800-\uDBFF]$/.test(preview)?preview.slice(0,-1):preview;
}
function redact(value) {
  return value.replace(/(?:bearer\s+\S+|(?:token|api[_-]?key|secret|password)\s*[:=]\s*\S+)/ig,'[已隐藏]')
    .split(/(https?:\/\/[^\s<>"']+)/g).map((part,index)=>index%2 ?
      part.replace(/^(https?:\/\/)[^/@]+@/,'$1[已隐藏]@') :
      part.replace(/(?:[A-Za-z]:[\\/][^\s<>"']+|\/(?:home|root|Users|opt|var)\/[^\s<>"']+)/g,'[本机路径]')).join('');
}
function taskView(task, detail = false, store = null) {
  const devices=require('./device-context'),physical=devices.current()||task.deviceId,own=(task.originDeviceId||task.deviceId)===physical;
  const appId=projectedAppId(task);
  const out = { taskId:task.taskId, originDeviceId:task.originDeviceId||task.deviceId, requestId:own?(task.clientRequestId||task.requestId):'shared-'+crypto.createHash('sha256').update(task.taskId).digest('hex').slice(0,40), kind:task.kind,
    state:task.state, stage:task.stage, seq:task.seq, createdAt:task.createdAt, updatedAt:task.updatedAt,
    ...(Number.isSafeInteger(task.events?.[0]?.seq) && task.events[0].seq>0 ? {createdSeq:task.events[0].seq} : {}),
    deliveryResumable:own&&store?.isResumable(task)===true,canImprove:store?.canImprove(task)===true,requestAvailable:true,
    title:text(task.text,120), ...(appId ? {appId} : {}),
    ...(task.kind==='chat' && task.sessionId ? {sessionId:task.sessionId} : {}) };
  const actions=publicOperations(task,store,(value,max)=>text(value,max)); if (actions.length) out.operations=actions;
  const resultIdentity=task.result && typeof task.result.bundleName==='string' ? task.result : null;
  const artifactIdentity=task.artifact && typeof task.artifact.bundleName==='string' ? task.artifact : null;
  const conflict=resultIdentity&&artifactIdentity&&
    (resultIdentity.bundleName!==artifactIdentity.bundleName||resultIdentity.versionCode!==artifactIdentity.versionCode||
      resultIdentity.versionName!==artifactIdentity.versionName);
  const identity=conflict?null:resultIdentity||artifactIdentity;
  if (identity && typeof identity.bundleName === 'string' && /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(identity.bundleName) &&
      Number.isSafeInteger(identity.versionCode) && identity.versionCode > 0) {
    out.bundleName = identity.bundleName; out.versionCode = identity.versionCode;
    if (typeof identity.versionName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(identity.versionName)) out.versionName = identity.versionName;
  }
  if (out.appId&&out.bundleName&&out.versionCode&&out.versionName) {
    const sourceRef=installedExternalSource(task,{appId:out.appId,bundleName:out.bundleName,
      versionCode:out.versionCode,versionName:out.versionName});
    if(sourceRef) {out.origin='external';out.sourceRef=sourceRef;}
  }
  if (task.error && /^E_[A-Z0-9_]{1,60}$/.test(task.error.code || '')) out.errorCode = task.error.code;
  if (task.state==='succeeded' && task.result?.cleanupPending===true && task.result?.cleanupCode==='E_EXTERNAL_CLEANUP') {
    out.cleanupPending=true; out.cleanupCode='E_EXTERNAL_CLEANUP';
  }
  if (detail) {
    out.request = text(task.text,1200);
    if (typeof task.result?.summary === 'string') {
      out.summary = text(task.result.summary,1200);
      out.summaryTruncated = redact(task.result.summary).length>out.summary.length;
      out.replyAvailable = true;
    }
    if (Array.isArray(task.artifact?.sourceFiles)) out.files = task.artifact.sourceFiles.map(item=>item?.path).filter(value=>publicFile(value)&&value.length<=128).slice(0,32);
  }
  return out;
}
function eventView(event) {
  const out={seq:event.seq,state:event.state,stage:event.stage,at:event.at};
  const detail=event.detail;
  if (detail && typeof detail === 'object') {
    const safe={};
    for (const key of ['fileCount','attempt','artifactBytes']) if (Number.isSafeInteger(detail[key]) && detail[key] >= 0) safe[key]=detail[key];
    if (typeof detail.errorCode === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(detail.errorCode)) safe.errorCode=detail.errorCode;
    if (Array.isArray(detail.files)) safe.files=detail.files.filter(value=>publicFile(value)&&value.length<=128).slice(0,8);
    if (detail.changes && typeof detail.changes==='object') {
      const changes={};
      for (const kind of ['added','modified','removed']) if (Array.isArray(detail.changes[kind]))
        changes[kind]=detail.changes[kind].filter(value=>publicFile(value)&&value.length<=128).slice(0,8);
      if (Object.keys(changes).length) safe.changes=changes;
    }
    if (Object.keys(safe).length) out.detail=safe;
  }
  return out;
}

const defaultTitles=new Set(['新对话','新会话','默认会话','空白']);
function titleMode(session){return session.titleMode==='manual'?'manual':session.titleMode==='auto'?'auto':defaultTitles.has(session.title)?'auto':'manual';}
function generatedTitle(value){
 const clean=String(value||'').replace(/-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]* )?PRIVATE KEY-----/gi,' ')
  .replace(/\bBearer\s+[^\s"']+/gi,' ').replace(/(["'](?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|secret|password)["']\s*:\s*)(["'])(?:\\.|(?!\2)[\s\S])*?\2/gi,' ') .replace(/\b(?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;&]+/gi,' ')
  .replace(/https?:\/\/[^\s]+/gi,' ').replace(/[`*_#>\[\]{}]/g,' ').replace(/\s+/g,' ').trim();
 return Array.from(clean).slice(0,24).join('').trim();
}
class SessionService {
  constructor({ directory, store, appRegistry = null, cancelRunning = null }) {
    if (!directory || !store) throw fail('E_SESSION_CONFIG','会话存储未配置。');
    this.directory=path.resolve(directory); this.store=store; this.appRegistry=appRegistry; this.cancelRunning=cancelRunning; this.file=path.join(this.directory,'sessions.json');
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
    try {
      this.data=fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file,'utf8')) : {version:1,seq:0,sessions:[]};
      if(this.data.sessions?.some(s=>s.permissionMode!==undefined&&!['ask','auto','full'].includes(s.permissionMode))||
        this.data.permissionDefaults!==undefined&&(!Array.isArray(this.data.permissionDefaults)||this.data.permissionDefaults.some(s=>
          !s||!id(s.ownerId)||!id(s.deviceId)||!['ask','auto','full'].includes(s.permissionMode))))throw 0;
      if (this.data.version!==1 || !Number.isSafeInteger(this.data.seq) || !Array.isArray(this.data.sessions) ||
          this.data.sessions.some(s=>!id(s.sessionId)||!id(s.ownerId)||!id(s.deviceId)||!Number.isSafeInteger(s.seq)||
            s.boundToolId!==undefined&&!/^[A-Za-z0-9_-]{1,48}$/.test(s.boundToolId)||
            s.hasMessages!==undefined&&typeof s.hasMessages!=='boolean'||s.toolBindingUnknown!==undefined&&typeof s.toolBindingUnknown!=='boolean') ||
          (this.data.deletedSessions!==undefined && (!Array.isArray(this.data.deletedSessions)||this.data.deletedSessions.some(s=>
            !s||!id(s.sessionId)||!id(s.ownerId)||!id(s.deviceId))))) throw 0;
    } catch { throw fail('E_SESSION_CORRUPT','会话记录无效，请检查本机存储。'); }
    if (this.data.sessions.some(s=>Object.hasOwn(s,'appId'))) {
      const next=structuredClone(this.data);
      for (const session of next.sessions) delete session.appId;
      this.save(next);
    }
    // Old conversations keep the last CLI that actually opened a native session.
    // Never infer their identity from today's node default.
    const migrated=structuredClone(this.data);let changed=false;
    for(const s of migrated.sessions){
      if(s.boundToolId&&s.nativeSessionEstablished!==undefined)continue;
      const tasks=this.store.list(s.ownerId,s.deviceId).filter(t=>t.kind==='chat'&&(t.sessionId||'default')===s.sessionId);
      let used=tasks.length>0,tool,established=false;
      const key=crypto.createHash('sha256').update(JSON.stringify([s.ownerId,s.deviceId,s.sessionId])).digest('hex');
      const file=path.join(this.directory,'conversations',key+'.jsonl');
      if(fs.existsSync(file)){
        const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>64*1024*1024)throw fail('E_SESSION_CORRUPT','会话记录不可读取。');
        const events=fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
        used ||= events.some(e=>e.type==='user');
        for(const e of events){const match=/^已接入 ([A-Za-z0-9_-]+) 原生会话/.exec(e.text||'');if(match){tool=match[1];established=true;}}
      }
      if(!used)continue;
      tool ||= s.selection?.toolId||tasks.findLast(t=>t.selection?.toolId)?.selection.toolId;
      s.hasMessages=true;s.nativeSessionEstablished=established;if(!s.boundToolId&&tool)s.boundToolId=tool;else if(!s.boundToolId)s.toolBindingUnknown=true;changed=true;
    }
    if(changed)this.save(migrated);
  }
  save(next) {
    const tmp=path.join(this.directory,'.sessions-'+crypto.randomBytes(12).toString('hex')+'.tmp');
    try {
      const fd=fs.openSync(tmp,'wx',0o600);
      try { fs.writeFileSync(fd,JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      for (let attempt=0;;attempt++) {
        try { fs.renameSync(tmp,this.file); break; }
        catch (error) {
          if (process.platform!=='win32'||attempt>=4 || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*2**attempt);
        }
      }
      try { const dir=fs.openSync(this.directory,'r'); try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); } } catch {}
      this.data=next;
    } catch { try { fs.unlinkSync(tmp); } catch {} throw fail('E_SESSION_WRITE','无法保存会话记录，请检查本机存储。'); }
  }
  scoped(ownerId,deviceId,sessionId) {
    const found=this.data.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
    if (!found) throw fail('E_SESSION_NOT_FOUND','会话不存在或无权访问。');
    return found;
  }
  assertTool(session,toolId) {
    if(session.toolBindingUnknown)throw fail('E_SESSION_TOOL_UNKNOWN','历史会话的 AI 工具无法确认，请保留记录并新建会话。');
    if(session.boundToolId&&session.boundToolId!==toolId)throw fail('E_SESSION_TOOL_BOUND','此会话已绑定原 AI 工具。使用其他工具请新建会话，原记录不会迁移。');
  }
  noteNativeSession(ownerId,deviceId,sessionId,toolId,role='legacy'){
    if(!['legacy','coordinator'].includes(role))throw fail('E_SESSION_CONTEXT');
    const s=this.scoped(ownerId,deviceId,sessionId);this.assertTool(s,toolId);if(s.nativeSessionEstablished&&s.nativeContextRole===role)return;
    const next=structuredClone(this.data),item=next.sessions.find(x=>x.ownerId===ownerId&&x.deviceId===deviceId&&x.sessionId===sessionId);
    item.nativeSessionEstablished=true;item.nativeContextRole=role;item.seq=++next.seq;this.save(next);
  }
  bindSelection(ownerId,deviceId,sessionId,selection) {
    const session=this.scoped(ownerId,deviceId,sessionId);this.assertTool(session,selection?.toolId);
    if(!selection?.toolId)throw fail('E_AI_NOT_CONFIGURED','请先选择此会话的 AI 工具与模型。');
    if(session.boundToolId&&session.hasMessages&&JSON.stringify(session.selection)===JSON.stringify(selection))return session;
    const next=structuredClone(this.data),item=next.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
    item.boundToolId=selection.toolId;item.hasMessages=true;item.selection={...selection};this.save(next);return item;
  }
  defaultPermissionMode(ownerId,deviceId) {
    return (this.data.permissionDefaults||[]).find(s=>s.ownerId===ownerId&&s.deviceId===deviceId)?.permissionMode||'ask';
  }
  setPermissionMode(ownerId,deviceId,sessionId,permissionMode) {
    if(!['ask','auto','full'].includes(permissionMode))throw fail('E_AGENT_PERMISSION_MODE','权限模式无效。');
    const session=this.scoped(ownerId,deviceId,sessionId);
    if(session.archived)throw fail('E_SESSION_ARCHIVED','请先恢复会话。');
    const next=structuredClone(this.data),item=next.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
    item.permissionMode=permissionMode;item.updatedAt=new Date().toISOString();item.seq=++next.seq;
    next.permissionDefaults ||= [];
    const previous=next.permissionDefaults.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId);
    if(previous)previous.permissionMode=permissionMode;else next.permissionDefaults.push({ownerId,deviceId,permissionMode});
    this.save(next);return this.scoped(ownerId,deviceId,sessionId);
  }
  isDeleted(ownerId,deviceId,sessionId) {
    return (this.data.deletedSessions||[]).some(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
  }
  isHiddenTask(task) {
    return task?.kind==='chat' && this.isDeleted(task.ownerId,task.deviceId,task.sessionId||'default');
  }
  taskProjection(task,detail=false) {
    const parent=this.store.list(task.ownerId,task.deviceId).find(candidate=>candidate.kind==='chat' &&
      Array.isArray(candidate.result?.operations) && candidate.result.operations.some(operation=>operation?.taskId===task.taskId));
    return {...taskView(task,detail,this.store),trigger:parent?'assistant':'manual',
      ...(parent && !this.isHiddenTask(parent) ? {parentTaskId:parent.taskId} : {})};
  }
  ensureDefault(ownerId,deviceId) {
    if (!id(ownerId)||!id(deviceId)) throw fail('E_SESSION_SCOPE','会话身份无效。');
    if (this.isDeleted(ownerId,deviceId,'default')) throw fail('E_SESSION_NOT_FOUND','会话已删除，请新建会话。');
    const existing=this.data.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId==='default');
    if (existing) return existing.sessionId;
    this.create(ownerId,deviceId,'default','默认会话');
    return 'default';
  }
  create(ownerId,deviceId,sessionId,title,requestId) {
    if (this.isDeleted(ownerId,deviceId,sessionId) || this.data.sessions.some(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId))
      throw fail('E_SESSION_NOT_FOUND','会话标识不可用，请新建会话。');
    const next=structuredClone(this.data);
    const now=new Date().toISOString();
    const session={sessionId,ownerId,deviceId,title,archived:false,permissionMode:this.defaultPermissionMode(ownerId,deviceId),createdAt:now,updatedAt:now,seq:++next.seq,
      titleMode:defaultTitles.has(title)?'auto':'manual',...(requestId?{creationRequestId:requestId,creationRequestIds:[requestId]}:{})};
    next.sessions.push(session);this.save(next);return session;
  }
  resolveChat(request) {
    const {ownerId,deviceId}=request;
    if (!id(ownerId)||!id(deviceId)) throw fail('E_SESSION_SCOPE','会话身份无效。');
    let sessionId=request.sessionId || 'default';
    if (sessionId==='default') this.ensureDefault(ownerId,deviceId);
    const session=this.scoped(ownerId,deviceId,sessionId);
    if (session.archived) throw fail('E_SESSION_ARCHIVED','会话已归档，请恢复或新建会话。');
    const appId=request.appId;
    if(appId && this.appRegistry) this.appRegistry.get(appId,{ownerId,deviceId});
    return {sessionId,appId,selection:session.selection};
  }
  touch(ownerId,deviceId,sessionId) {
    this.scoped(ownerId,deviceId,sessionId);
    const next=structuredClone(this.data), item=next.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
    item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
  }
  noteMessage(ownerId,deviceId,sessionId,value) {
    const current=this.scoped(ownerId,deviceId,sessionId),next=structuredClone(this.data);
    const item=next.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
    item.hasMessages=true;if(item.selection?.toolId&&!item.boundToolId)item.boundToolId=item.selection.toolId;
    if(titleMode(current)==='auto'&&defaultTitles.has(current.title)){item.title=generatedTitle(value)||'新对话';item.titleMode='auto';}
    item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
  }
  refreshAutoTitle(ownerId,deviceId,sessionId,{preserveActivity=false}={}) {
    const session=this.scoped(ownerId,deviceId,sessionId);
    if(titleMode(session)!=='auto'||!defaultTitles.has(session.title)) return null;
    const tasks=this.store.list(ownerId,deviceId).filter(t=>t.kind==='chat'&&t.sessionId===sessionId)
      .sort((a,b)=>(a.events?.[0]?.seq||a.seq)-(b.events?.[0]?.seq||b.seq));
    if(!tasks.some(t=>t.state==='succeeded'))return null;
    const title=generatedTitle(tasks[0]?.text);if(!title)return null;
    const next=structuredClone(this.data),item=next.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===sessionId);
    item.title=title;item.titleMode='auto';if(!preserveActivity)item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
    return this.publicSession(item);
  }
  context(ownerId,deviceId,sessionId,currentTaskId,appId,maxLength=9000) {
    const budget=Number.isSafeInteger(maxLength)?Math.max(512,Math.min(9000,maxLength)):9000;
    const tasks=this.store.list(ownerId,deviceId).filter(t=>t.sessionId===sessionId&&t.taskId!==currentTaskId&&
      t.kind==='chat'&&t.state==='succeeded'&&typeof t.result?.summary==='string').slice(-6);
    if (!tasks.length) return '';
    const header='以下是同一会话的最近讨论，仅作上下文。当前需求以最后一条为准。';
    const turns=[];let length=header.length;
    for (const task of tasks.reverse()) {
      const turn='用户'+(task.appId?'（本条引用应用 '+task.appId+'）':'')+'：'+text(task.text,600)+'\n助手：'+text(task.result.summary,900);
      if(length+1+turn.length>budget) break;
      turns.unshift(turn);length+=1+turn.length;
    }
    return header+'\n'+turns.join('\n');
  }
  handle(req) {
    if (!req||!id(req.ownerId)||!id(req.deviceId)||!id(req.requestId)||typeof req.op!=='string'||
        !req.args||typeof req.args!=='object'||Array.isArray(req.args)) throw fail('E_REQUEST_FORMAT','工作台请求格式无效。');
    const {ownerId,deviceId,op,args}=req,devices=require('./device-context');
    const requestId=op==='sessions.new'&&devices.current()&&devices.current()!==deviceId?devices.requestId(req.requestId):req.requestId;
    if (op==='sessions.new') {
      if(args.selection!==undefined&&!validSelection(args.selection))throw fail('E_REQUEST_FORMAT','执行配置无效。');
      const prior=this.data.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&(s.creationRequestId===requestId||(s.creationRequestIds||[]).includes(requestId)));
      if (prior) return {session:this.publicSession(prior)};
      if ((this.data.deletedSessions||[]).some(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&(s.creationRequestIds||[]).includes(requestId))) throw fail('E_SESSION_NOT_FOUND','该请求的会话已删除。');
      const title=args.title===undefined?'新会话':args.title;
      if (typeof title!=='string'||!title.trim()||Array.from(title.trim()).length>24) throw fail('E_SESSION_TITLE','会话名称需为 1–24 个字符。');
      if (args.appId!==undefined) throw fail('E_REQUEST_FORMAT','会话不能绑定应用。');
      if(args.excludeSessionIds!==undefined&&(!Array.isArray(args.excludeSessionIds)||args.excludeSessionIds.length>64||args.excludeSessionIds.some(v=>!id(v))||new Set(args.excludeSessionIds).size!==args.excludeSessionIds.length))throw fail('E_REQUEST_FORMAT','草稿会话排除列表无效。');
      const excluded=new Set(args.excludeSessionIds||[]),auto=defaultTitles.has(title.trim());
      const used=new Set(this.store.list(ownerId,deviceId).filter(t=>t.kind==='chat').map(t=>t.sessionId||'default'));
      const reusable=auto&&this.data.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&!s.archived&&!s.pinned&&!s.boundToolId&&!s.hasMessages&&(!s.selection||s.selection.toolId===args.selection?.toolId)&&(s.permissionMode||'ask')===this.defaultPermissionMode(ownerId,deviceId)&&titleMode(s)==='auto'&&defaultTitles.has(s.title)&&!used.has(s.sessionId)&&!excluded.has(s.sessionId));
      if(reusable){const next=structuredClone(this.data),item=next.sessions.find(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===reusable.sessionId);
        item.creationRequestIds ||= item.creationRequestId?[item.creationRequestId]:[];
        if(item.creationRequestIds.length>=128)throw fail('E_SESSION_REQUEST_LIMIT','空会话请求过多，请稍后使用已有会话。');
        item.creationRequestIds.push(requestId);if(args.selection)item.selection={...args.selection};this.save(next);return {session:this.publicSession(item)};}
      if(auto&&this.data.sessions.filter(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&titleMode(s)==='auto'&&defaultTitles.has(s.title)&&!used.has(s.sessionId)).length>=64)throw fail('E_SESSION_EMPTY_LIMIT','空会话已达上限，请先检查并清理不需要的草稿会话。');
      const session=this.create(ownerId,deviceId,crypto.randomUUID(),title.trim(),requestId);
      if(args.selection){const next=structuredClone(this.data),item=next.sessions.find(s=>s.sessionId===session.sessionId);item.selection={...args.selection};this.save(next);return {session:this.publicSession(item)};}
      return {session:this.publicSession(session)};
    }
    if (op==='sessions.list') {
      const {limit}=page({limit:args.limit});
      if(args.toolId!==undefined&&!/^[A-Za-z0-9_-]{1,48}$/.test(args.toolId))throw fail('E_REQUEST_FORMAT','AI 工具筛选无效。');
      if ((args.beforeCursor!==undefined&&(!Number.isSafeInteger(args.beforeCursor)||args.beforeCursor<1)) ||
          (args.query!==undefined&&(typeof args.query!=='string'||args.query.length>100)) ||
          (args.archived!==undefined&&typeof args.archived!=='boolean') ||
          (args.pinned!==undefined&&typeof args.pinned!=='boolean') || args.afterSeq!==undefined)
        throw fail('E_REQUEST_FORMAT','会话查询参数无效。');
      const query=(args.query||'').trim().toLocaleLowerCase(), matching=new Set();
      if (query) for (const task of this.store.list(ownerId,deviceId)) {
        if (task.kind!=='chat'||!task.sessionId) continue;
        if (task.text.toLocaleLowerCase().includes(query) ||
            (typeof task.result?.summary==='string' && task.result.summary.toLocaleLowerCase().includes(query))) matching.add(task.sessionId);
      }
      const all=this.data.sessions.filter(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&
        (!args.toolId||(s.boundToolId||s.selection?.toolId)===args.toolId)&&
        (args.beforeCursor===undefined||s.seq<args.beforeCursor)&&
        (args.archived===undefined ? !s.archived : s.archived===args.archived)&&
        (args.pinned===undefined || (s.pinned===true)===args.pinned) &&
        (!query||s.title.toLocaleLowerCase().includes(query)||matching.has(s.sessionId)))
        .sort((a,b)=>b.seq-a.seq);
      const items=all.slice(0,limit).map(s=>this.publicSession(s));
      return {items,nextCursor:items.at(-1)?.seq||0,hasMore:all.length>limit};
    }
    if (['sessions.get','sessions.rename','sessions.archive','sessions.history','sessions.pin','sessions.delete','sessions.configure'].includes(op)) {
      if (!id(args.sessionId)) throw fail('E_REQUEST_FORMAT','会话标识无效。');
      const session=this.scoped(ownerId,deviceId,args.sessionId);
      if (op==='sessions.configure') {
        if(session.archived)throw fail('E_SESSION_ARCHIVED','请先恢复会话。');
        const selection=args.selection;
        if (!validSelection(selection)) throw fail('E_REQUEST_FORMAT','执行配置无效。');
        this.assertTool(session,selection.toolId);
        const next=structuredClone(this.data),item=next.sessions.find(s=>s.sessionId===session.sessionId&&s.ownerId===ownerId&&s.deviceId===deviceId);
        item.selection={toolId:selection.toolId,model:selection.model,profileId:selection.profileId,snapshotSha256:selection.snapshotSha256};item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
        return {session:this.publicSession(item)};
      }
      if (op==='sessions.delete') {
        const next=structuredClone(this.data);
        next.sessions=next.sessions.filter(s=>!(s.sessionId===session.sessionId&&s.ownerId===ownerId&&s.deviceId===deviceId));
        next.deletedSessions ||= [];
        if (!next.deletedSessions.some(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.sessionId===session.sessionId))
          next.deletedSessions.push({ownerId,deviceId,sessionId:session.sessionId,creationRequestIds:[...new Set([...(session.creationRequestIds||[]),...(session.creationRequestId?[session.creationRequestId]:[])])]});
        this.save(next); return {deleted:true,sessionId:session.sessionId};
      }
      if (op==='sessions.history') {
        const beforeCursor=args.beforeCursor,limit=args.limit===undefined?20:args.limit;
        if (Object.keys(args).some(key=>!['sessionId','beforeCursor','limit'].includes(key)) ||
            (beforeCursor!==undefined&&(!Number.isSafeInteger(beforeCursor)||beforeCursor<1)) ||
            !Number.isSafeInteger(limit)||limit<1||limit>20) throw fail('E_WORKSPACE_PAGE','历史分页参数无效。');
        const creationSeq=t=>t.events[0].seq;
        const all=this.store.list(ownerId,deviceId).filter(t=>t.kind==='chat'&&t.sessionId===session.sessionId&&
          (beforeCursor===undefined||creationSeq(t)<beforeCursor)).sort((a,b)=>creationSeq(b)-creationSeq(a));
        const items=boundedItems(all,limit,t=>({taskId:t.taskId,requestId:t.requestId,seq:creationSeq(t),serverSeq:t.seq,
          state:t.state,stage:t.stage,createdAt:t.createdAt,updatedAt:t.updatedAt,
          ...(id(t.appId)?{appId:t.appId}:{}),
          ...(typeof t.error?.code==='string'&&/^E_[A-Z0-9_]{1,60}$/.test(t.error.code)?{errorCode:t.error.code}:{}),
          user:{role:'user',...(t.attachments?.length?{attachments:t.attachments}:{}),content:text(t.text,600),contentTruncated:redact(t.text).length>text(t.text,600).length,requestAvailable:true},
          ...(publicOperations(t,this.store,(value,max)=>text(value,max)).length?
            {operations:publicOperations(t,this.store,(value,max)=>text(value,max))}:{}),
          ...(typeof t.result?.summary==='string'?{assistant:{role:'assistant',preview:text(t.result.summary,600),
            summaryTruncated:redact(t.result.summary).length>text(t.result.summary,600).length,replyAvailable:true}}:{})}));
        return {sessionId:session.sessionId,historyItems:items,nextCursor:items.at(-1)?.seq||0,hasMore:all.length>items.length};
      }
      if (op==='sessions.rename') {
        if (typeof args.title!=='string'||!args.title.trim()||Array.from(args.title.trim()).length>24) throw fail('E_SESSION_TITLE','会话名称需为 1–24 个字符。');
        const next=structuredClone(this.data),item=next.sessions.find(s=>s.sessionId===session.sessionId&&s.ownerId===ownerId&&s.deviceId===deviceId);
        item.title=args.title.trim();item.titleMode='manual';item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
      } else if (op==='sessions.pin') {
        if (typeof args.pinned!=='boolean') throw fail('E_REQUEST_FORMAT','置顶参数无效。');
        if (args.pinned && !session.pinned && this.data.sessions.filter(s=>s.ownerId===ownerId&&s.deviceId===deviceId&&s.pinned===true).length>=10)
          throw fail('E_SESSION_PIN_LIMIT','最多置顶 10 个会话。');
        const next=structuredClone(this.data),item=next.sessions.find(s=>s.sessionId===session.sessionId&&s.ownerId===ownerId&&s.deviceId===deviceId);
        item.pinned=args.pinned;item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
      } else if (op==='sessions.archive') {
        if (typeof args.archived!=='boolean') throw fail('E_REQUEST_FORMAT','归档参数无效。');
        const next=structuredClone(this.data),item=next.sessions.find(s=>s.sessionId===session.sessionId&&s.ownerId===ownerId&&s.deviceId===deviceId);
        item.archived=args.archived;item.updatedAt=new Date().toISOString();item.seq=++next.seq;this.save(next);
      }
      return {session:this.publicSession(this.scoped(ownerId,deviceId,args.sessionId))};
    }
    if (op==='tasks.list') {
      const {afterSeq,limit}=page(args);
      const descending=args.order==='desc';
      if ((args.order!==undefined && !['asc','desc'].includes(args.order)) ||
          (args.beforeSeq!==undefined && (!descending || !Number.isSafeInteger(args.beforeSeq) || args.beforeSeq<1)) ||
          (descending && args.afterSeq!==undefined)) throw fail('E_WORKSPACE_PAGE','分页参数无效。');
      if ((args.sessionId!==undefined&&!id(args.sessionId))||(args.appId!==undefined&&!id(args.appId))||
          (args.state!==undefined&&typeof args.state!=='string') || (args.query!==undefined&&
          (typeof args.query!=='string'||args.query.length>100))) throw fail('E_REQUEST_FORMAT','任务筛选条件无效。');
      const all=this.store.list(ownerId,deviceId,descending?0:afterSeq).filter(t=>(!descending || args.beforeSeq===undefined || t.events[0].seq<args.beforeSeq) && !this.isHiddenTask(t)&&(!args.sessionId||(t.kind==='chat'&&t.sessionId===args.sessionId))&&
        (!args.appId||projectedAppId(t)===args.appId)&&(!args.state||t.state===args.state)&&
        (!args.query||`${t.text} ${t.result?.summary||''}`.toLocaleLowerCase().includes(args.query.toLocaleLowerCase()))).sort((a,b)=>descending?b.events[0].seq-a.events[0].seq:a.seq-b.seq);
      const items=boundedItems(all,limit,t=>this.taskProjection(t));
      const nextCursor=descending ? (items.length ? all[items.length-1].events[0].seq : (args.beforeSeq??0)) : (items.at(-1)?.seq||afterSeq);
      return {items,nextCursor,hasMore:all.length>items.length};
    }
    if (['tasks.get','tasks.timeline','tasks.cancel','tasks.reply','tasks.request','tasks.resume'].includes(op)) {
      if (!id(args.taskId)) throw fail('E_REQUEST_FORMAT','任务标识无效。');
      const task=this.store.get(args.taskId,ownerId,deviceId);
      if (this.isHiddenTask(task)) throw fail('E_TASK_NOT_FOUND','记录不存在或无权访问。');
      if (op==='tasks.resume') return {task:this.taskProjection(this.store.requestResume(task.taskId,ownerId,deviceId),true)};
      if (op==='tasks.cancel') {
        if (task.state==='running') {
          if (typeof this.cancelRunning!=='function' || !this.cancelRunning(task))
            throw fail('E_CANCEL_RUNNING','任务已进入交付或无法安全停止。');
          return {task:this.taskProjection(this.store.get(task.taskId,ownerId,deviceId),true),cancelRequested:true};
        }
        return {task:this.taskProjection(this.store.cancelQueued(task.taskId,ownerId,deviceId),true),cancelRequested:false};
      }
      if (op==='tasks.get') return {task:this.taskProjection(task,true)};
      if (op==='tasks.request') return textPage(task.taskId,redact(task.text),args);
      if (op==='tasks.reply') {
        const reply=typeof task.result?.summary==='string'?redact(task.result.summary):'';
        return textPage(task.taskId,reply,args);
      }
      const {afterSeq,limit:pageLimit}=page(args);
      const limit=args.order==='desc' && args.limit===undefined ? 20 : pageLimit;
      const descending=args.order==='desc';
      if ((args.order!==undefined && !['asc','desc'].includes(args.order)) ||
          (args.beforeSeq!==undefined && (!descending || !Number.isSafeInteger(args.beforeSeq) || args.beforeSeq<1)) ||
          (descending && args.afterSeq!==undefined)) throw fail('E_WORKSPACE_PAGE','分页参数无效。');
      const all=descending ? task.events.filter(e=>args.beforeSeq===undefined || e.seq<args.beforeSeq).sort((a,b)=>b.seq-a.seq) :
        task.events.filter(e=>e.seq>afterSeq);
      const items=boundedItems(all,limit,eventView);
      const counts={total:task.events.length,byStage:{}};
      for (const event of task.events) if (typeof event.stage==='string' && /^[a-z_]{1,32}$/.test(event.stage) &&
        (Object.hasOwn(counts.byStage,event.stage)||Object.keys(counts.byStage).length<64))
        counts.byStage[event.stage]=(counts.byStage[event.stage]||0)+1;
      return {items,nextCursor:items.at(-1)?.seq||(descending?(args.beforeSeq??0):afterSeq),hasMore:all.length>items.length,counts};
    }
    throw fail('E_WORKSPACE_OP','工作台操作暂不可用。');
  }
  publicSession(s) {
    return {sessionId:s.sessionId,title:text(s.title,80),titleMode:titleMode(s),permissionMode:s.permissionMode||'ask',archived:s.archived,pinned:s.pinned===true,createdAt:s.createdAt,updatedAt:s.updatedAt,seq:s.seq,boundToolId:s.boundToolId||'',hasMessages:s.hasMessages===true,toolBindingUnknown:s.toolBindingUnknown===true,...(s.selection?{selection:{toolId:s.selection.toolId,model:s.selection.model,profileId:s.selection.profileId}}:{})};
  }
}
module.exports={SessionService};
