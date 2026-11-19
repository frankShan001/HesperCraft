'use strict';
// Read atomic Foreman snapshots directly: the store constructors acquire locks and may write.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const crypto=require('node:crypto');
const {readEvents,projectEvents}=require('../src/conversation-history.cjs');
const {installedExternalSource}=require('../../foreman/src/source-provenance');
const {thumbnailPng,MAX_ICON_BYTES}=require('../../catalog/src/icon-thumbnail');
const fail=code=>Object.assign(new Error(code),{code});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
// Preserve ordinary user content while masking recognizable credential values.
function redactUser(value) {
  return String(value??'')
    .replace(/-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]* )?PRIVATE KEY-----|$)/gi,'[已隐藏私钥]')
    .replace(/(--(?:[A-Za-z0-9_-]*?(?:password|pwd|token|secret|api[_-]?key))\s+)(?:"[^"]*"|'[^']*'|[^\s]+)/gi,'$1[已隐藏]').replace(/\bBearer\s+[^\s"'<> ,;]+/gi,'Bearer [已隐藏]')
    .replace(/(["'](?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|client[_-]?secret|secret|store[_-]?(?:password|pwd)|key[_-]?(?:password|pwd)|password|authorization)["']\s*:\s*)(["'])(?:\\.|(?!\2)[\s\S])*?\2/gi,'$1$2[已隐藏]$2')
    .replace(/\b((?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|client[_-]?secret|secret|store[_-]?(?:password|pwd)|key[_-]?(?:password|pwd)|password|authorization)\s*[:=]\s*)([^\s&;,"'<>]+)/gi,'$1[已隐藏]')
    .replace(/(https?:\/\/)[^/@\s]+@/gi,'$1[已隐藏]@');
}
const redact=v=>redactUser(v).replace(/(?:[A-Za-z]:[\\/][^\s<>"']+|\/(?:home|root|Users|opt|var)\/[^\s<>"']+)/g,'[本机路径]');
function read(file,key,max=32*1024*1024){
  const versions=key==='tasks'?[1,2]:[1];
  let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>max)throw 0;const v=JSON.parse(fs.readFileSync(fd,'utf8'));if(!versions.includes(v.version)||!Array.isArray(v[key]))throw 0;return v;}catch(e){if(e?.code==='ENOENT')return {version:1,[key]:[]};throw fail('E_CONSOLE_DATA');}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function pick(o,keys){const x={};for(const k of keys)if(['string','number','boolean'].includes(typeof o?.[k]))x[k]=typeof o[k]==='string'?redact(o[k]).slice(0,1000):o[k];return x;}
function validIcon(value){
 if(typeof value!=='string'||value.length>5500||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return '';
 const b=Buffer.from(value.slice(22),'base64');return b.length<=4096&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?value:'';
}
function fileIcon(repoRoot,base){
 let fd;try{
  const root=path.resolve(repoRoot),relative=path.relative(root,path.resolve(base));if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))return '';
  let current=root;for(const part of ['',...relative.split(path.sep).filter(Boolean),'AppScope','resources','base','media']){if(part)current=path.join(current,part);const st=fs.lstatSync(current);if(!st.isDirectory()||st.isSymbolicLink())return '';}
  fd=fs.openSync(path.join(current,'app_icon.png'),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>MAX_ICON_BYTES)return '';
  const bytes=fs.readFileSync(fd),small=bytes.length<=4096?bytes:thumbnailPng(bytes);return small?validIcon('data:image/png;base64,'+small.toString('base64')):'';
 }catch{return '';}finally{if(fd!==undefined)fs.closeSync(fd);}
}
const sourceKey=s=>String(s?.repository||'').replace(/\.git\/?$/,'').replace(/\/$/,'')+'\0'+(s?.subPath||'');
function sourceIcon(a,source,taskFile){
 try{
  const hash=crypto.createHash('sha256').update(JSON.stringify([a.ownerId,a.deviceId])).digest('hex');
  const projects=read(path.join(path.dirname(taskFile),'catalog',hash+'.json'),'projects',4*1024*1024).projects;
  const p=projects.find(p=>p.id===source.id&&p.commit===source.commit&&sourceKey(p)===sourceKey(source));
  return p?.presentation?.commit===source.commit&&sourceKey({...p.presentation,subPath:p.subPath})===sourceKey(source)?validIcon(p.presentation.iconDataUri):'';
 }catch{return '';}
}
function successfulVersions(a,tasks){
 return tasks.filter(t=>['create','improve','external_install','workspace_install'].includes(t.kind)&&t.appId===a.appId&&t.ownerId===a.ownerId&&t.deviceId===a.deviceId&&t.state==='succeeded'&&(!t.result?.appId||t.result.appId===a.appId)&&t.result?.bundleName===a.bundleName&&Number.isSafeInteger(t.result?.versionCode)&&t.result.versionCode>0&&typeof t.result.versionName==='string'&&!!t.result.versionName)
  .sort((x,y)=>y.result.versionCode-x.result.versionCode||(y.seq||0)-(x.seq||0));
}
function app(a,tasks,c){
 const out={...pick(a,['appId','ownerId','deviceId','name','bundleName','bundleType','status','createdAt','updatedAt','seq']),bundleType:a.bundleType||'app',installation:{state:'unknown'}};
 const related=successfulVersions(a,tasks),latest=related[0];
 const registered=Number.isSafeInteger(a.installedVersionCode)&&a.installedVersionCode>0&&typeof a.installedVersionName==='string'&&!!a.installedVersionName;
 if(registered){out.versionCode=a.installedVersionCode;out.versionName=redact(a.installedVersionName).slice(0,1000);if(typeof a.lastTaskId==='string')out.lastTaskId=a.lastTaskId;}
 if(latest&&(!registered||latest.result.versionCode>out.versionCode)){out.versionCode=latest.result.versionCode;out.versionName=redact(latest.result.versionName).slice(0,1000);out.lastTaskId=latest.taskId;}
 out.deliveryState=out.versionCode?'delivered':'pending';
 const matching=related.find(t=>t.result.versionCode===out.versionCode&&t.result.versionName===out.versionName);
 const source=matching?installedExternalSource(matching,{appId:a.appId,bundleName:a.bundleName,versionCode:out.versionCode,versionName:out.versionName}):null;
 if(source){out.sourceRef=source;out.origin='external';}
 // Never substitute a working-tree image for a source or an unconfirmed delivery.
 const icon=source?sourceIcon(a,source,taskPath(c)):matching?.kind==='external_install'?'':a.legacy&&typeof a.templateDir==='string'?fileIcon(c.repoRoot,path.resolve(c.repoRoot,a.templateDir)):matching&&id(a.appId)?fileIcon(c.repoRoot,path.join(c.repoRoot,'local/workspaces/apps',a.appId)):'';
 if(icon)out.iconDataUri=icon;
 return out;
}
const session=s=>({...pick(s,['sessionId','ownerId','deviceId','title','archived','pinned','createdAt','updatedAt','seq','boundToolId','hasMessages','toolBindingUnknown']),
  toolId:s.boundToolId||s.selection?.toolId||'',model:s.selection?.model||''});
const task=t=>({...pick(t,['taskId','ownerId','deviceId','appId','sessionId','kind','state','stage','createdAt','updatedAt','seq']),title:redactUser(t.text).slice(0,200),...(t.error?.code?{errorCode:redact(t.error.code).slice(0,80)}:{}),...(typeof t.error?.next==='string'?{errorNext:redactUser(t.error.next).slice(0,1000)}:{})});
function event(e,t){
 const out=pick(e,['seq','state','stage','at']),d=e.detail;
 if(d&&typeof d==='object'){
  const detail={};for(const k of ['fileCount','attempt','artifactBytes'])if(Number.isSafeInteger(d[k])&&d[k]>=0)detail[k]=d[k];
  if(/^E_[A-Z0-9_]{1,60}$/.test(d.errorCode||''))detail.errorCode=d.errorCode;
  if(typeof d.diagnostic==='string')detail.diagnostic=redact(d.diagnostic).slice(-1000);if(d.diagnosticTruncated===true)detail.diagnosticTruncated=true;
  const safeFile=x=>typeof x==='string'&&/^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json)$/.test(x);
  if(Array.isArray(d.files))detail.files=d.files.filter(safeFile).slice(0,8);
  if(d.changes&&typeof d.changes==='object'){const changes={};for(const k of ['added','modified','removed'])if(Array.isArray(d.changes[k]))changes[k]=d.changes[k].filter(safeFile).slice(0,8);if(Object.keys(changes).length)detail.changes=changes;}
  if(Object.keys(detail).length)out.detail=detail;
 }
 if(e.seq===t.seq&&t.error&&['failed','interrupted','waiting_download','waiting_configuration','cancelled'].includes(t.state)){
  const error={};if(/^E_[A-Z0-9_]{1,60}$/.test(t.error.code||''))error.code=t.error.code;
  if(typeof t.error.message==='string')error.message=redact(t.error.message).slice(0,1000);
  if(typeof t.error.next==='string')error.next=redact(t.error.next).slice(0,1000);
  else {const next={E_SANDBOX_COMMAND:'请查看已保存的隔离构建诊断；若历史任务没有输出，请检查隔离构建环境。',E_AGC_REJECTED:'请核对 AGC 项目、账号权限和原申请记录。',E_AGC_CERT_CREATE_REJECTED:'请核对账号证书数量、权限和现有材料；不要重建或删除证书。',E_EXTERNAL_SIGN_UNCERTAIN:'签名结果尚未确认，请先核对原任务及签名材料，不要直接重试或重建身份。'};if(next[error.code])error.next=next[error.code];}
  if(Object.keys(error).length)out.error=error;
 }
 return out;
}
function taskOutputs(t,c){
 if(!id(t.taskId)||typeof t.workspace!=='string'||!path.isAbsolute(t.workspace))return [];
 const base=path.resolve(c.repoRoot,'local/workspaces'),workspace=path.resolve(t.workspace);
 if(path.dirname(workspace)!==base||!path.basename(workspace).startsWith(t.taskId+'-'))return [];
 try{
  let cursor=path.parse(base).root;
  for(const part of path.relative(cursor,path.join(workspace,'.tool-logs')).split(path.sep)){cursor=path.join(cursor,part);const st=fs.lstatSync(cursor);if(!st.isDirectory()||st.isSymbolicLink())return [];}
  if(path.dirname(fs.realpathSync(workspace))!==fs.realpathSync(base))return [];
  const out=[];for(const [kind,name] of [['build','build.log'],['verify-app','verify-app.log'],['verify-profile','verify-profile.log'],['unpack','unpack.log']]){
   let fd;try{fd=fs.openSync(path.join(workspace,'.tool-logs',name),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>512*1024)continue;const text=redact(fs.readFileSync(fd,'utf8')).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');const chars=Array.from(text),content=chars.slice(-1024).join('');out.push({kind,content,truncated:chars.length>1024});}catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
  }return out;
 }catch{return [];}
}
function page(items,a){const page=a.page??1,pageSize=a.pageSize??20;if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw fail('E_CONSOLE_INPUT');const start=(page-1)*pageSize;const selected=items.slice(start,start+pageSize);if(Buffer.byteLength(JSON.stringify(selected))>56000)throw fail('E_CONSOLE_PAGE_SIZE');return {items:selected,total:items.length,page,pageSize,hasMore:start+selected.length<items.length};}
function textChunk(value,a){const raw=redactUser(value),offset=a.offset??0,limit=a.textLimit??8192;if(!Number.isSafeInteger(offset)||offset<0||offset>raw.length||!Number.isSafeInteger(limit)||limit<4||limit>16384)throw fail('E_CONSOLE_INPUT');let end=Math.min(raw.length,offset+limit);if(end<raw.length&&/[\uD800-\uDBFF]/.test(raw[end-1]))end--;return {content:raw.slice(offset,end),nextOffset:end,hasMore:end<raw.length};}
function logRecords(a,deps){const allowed=['harmony-control','harmony-foreman','hm-tunnel'];if(a.service!==undefined&&!allowed.includes(a.service))throw fail('E_CONSOLE_INPUT');const services=a.service?[a.service]:allowed;const run=deps.journal||((args)=>spawnSync('/usr/bin/journalctl',args,{encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024}));const result=run(['--no-pager','--output=json','--lines=500',...services.flatMap(s=>['--unit',s+'.service'])]);if(result.error||result.status!==0)throw fail('E_CONSOLE_LOGS');const levels=['emerg','alert','crit','err','warning','notice','info','debug'];return String(result.stdout||'').split('\n').filter(Boolean).map(line=>{try{const j=JSON.parse(line);const service=String(j._SYSTEMD_UNIT||'').replace(/\.service$/,'');if(!allowed.includes(service))return null;const priority=Number(j.PRIORITY);const timestamp=Number(j.__REALTIME_TIMESTAMP);return {service,level:levels[priority]||'unknown',at:Number.isFinite(timestamp)&&timestamp>0?new Date(timestamp/1000).toISOString():'',message:redact(typeof j.MESSAGE==='string'?j.MESSAGE:'').slice(0,350)};}catch{return null;}}).filter(Boolean).reverse();}
function taskPath(c){
 if(c.foremanTaskFile){if(!path.isAbsolute(c.foremanTaskFile))throw fail('E_CONSOLE_DATA');return c.foremanTaskFile;}
 const envFile='/etc/harmony-node/foreman.env';let content='';
 try {const fd=fs.openSync(envFile,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const st=fs.fstatSync(fd);if(!st.isFile()||st.size>65536||st.uid!==0||(st.mode&0o022))throw fail('E_CONSOLE_DATA');content=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}}catch(e){if(e.code!=='ENOENT')throw fail('E_CONSOLE_DATA');}
 const values={};for(const line of content.split(/\r?\n/)){const m=/^(FACTORY_TASK_DIR|FACTORY_TASKS_DIR)=(.*)$/.exec(line);if(m){if(values[m[1]]!==undefined||!path.isAbsolute(m[2])||/[\x00-\x1f'"\\]/.test(m[2]))throw fail('E_CONSOLE_DATA');values[m[1]]=m[2];}}
 return path.join(values.FACTORY_TASK_DIR||values.FACTORY_TASKS_DIR||path.join(c.repoRoot,'local/jobs'),'tasks.json');
}
function execute(c,a={},deps={}){
 const keys=['kind','page','pageSize','query','state','taskKind','appId','sessionId','id','service','level','from','to','offset','textLimit','field','ownerId','deviceId','archived','toolId','deleted','beforeSeq','eventSeq'];if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!keys.includes(k)))throw fail('E_CONSOLE_INPUT');
 for(const k of ['query','state','taskKind','appId','sessionId','id','service','level','from','to','field','ownerId','deviceId','archived'])if(a[k]!==undefined&&(typeof a[k]!=='string'||a[k].length>200))throw fail('E_CONSOLE_INPUT');
 for(const k of ['id','appId','sessionId','ownerId','deviceId'])if(a[k]!==undefined&&!id(a[k]))throw fail('E_CONSOLE_INPUT');
 if(a.toolId!==undefined&&!/^[A-Za-z0-9_-]{0,48}$/.test(a.toolId))throw fail('E_CONSOLE_INPUT');
 if(a.from&&Number.isNaN(Date.parse(a.from))||a.to&&Number.isNaN(Date.parse(a.to)))throw fail('E_CONSOLE_INPUT');
 const taskFile=taskPath(c);const dir=path.dirname(taskFile);
 if(a.kind==='service-logs'){let rows=logRecords(a,deps);rows=filter(rows,a,['service','level','message']);return page(rows,{...a,pageSize:Math.min(a.pageSize??40,40)});}
 if(a.deleted!==undefined&&a.deleted!=='only'||a.beforeSeq!==undefined&&(!Number.isSafeInteger(a.beforeSeq)||a.beforeSeq<1)||a.eventSeq!==undefined&&(!Number.isSafeInteger(a.eventSeq)||a.eventSeq<1))throw fail('E_CONSOLE_INPUT');
 const tasks=read(taskFile,'tasks').tasks,sessions=read(path.join(dir,'sessions.json'),'sessions'),apps=read(path.join(dir,'applications','apps.json'),'apps').apps;
 const hidden=new Set((sessions.deletedSessions||[]).map(s=>JSON.stringify([s.ownerId,s.deviceId,s.sessionId])));const visible=tasks.filter(t=>t.kind!=='chat'||!hidden.has(JSON.stringify([t.ownerId,t.deviceId,t.sessionId||'default'])));
 const withAvailability=rows=>{const checks=deps.availability?.(rows.filter(s=>!s.deleted))?.items||[];return rows.map(s=>({...session(s),...(s.deleted?{deleted:true,readOnly:true,historyAvailable:s.historyAvailable,availability:{canSend:false,label:'已删除 · 只读',reason:'仅查阅节点上仍保留的历史，不恢复会话或允许继续发送。'}}:{availability:checks.find(v=>v.sessionId===s.sessionId)?.availability})}));};
 const logFor=s=>path.join(dir,'conversations',crypto.createHash('sha256').update(JSON.stringify([s.ownerId,s.deviceId,s.sessionId])).digest('hex')+'.jsonl');
 const deletedRows=()=> (sessions.deletedSessions||[]).map(s=>{const legacy=tasks.filter(t=>t.kind==='chat'&&t.ownerId===s.ownerId&&t.deviceId===s.deviceId&&t.sessionId===s.sessionId),first=readEvents(logFor(s),{metadataOnly:true}).find(e=>e.type==='user'),sample=first?.text||legacy[0]?.text;return {...s,deleted:true,historyAvailable:!!first||legacy.length>0,title:sample?redactUser(sample).replace(/\s+/g,' ').slice(0,64):'已删除会话',createdAt:first?.at||legacy[0]?.createdAt,updatedAt:first?.at||legacy.at(-1)?.updatedAt};});
 const sorted=rows=>rows.sort((x,y)=>(y.seq||0)-(x.seq||0));
 if(a.kind==='guide-delivery'){
   const deliveries=visible.filter(t=>['create','improve','workspace_install'].includes(t.kind)&&t.state==='succeeded');
   return {installed:apps.some(item=>successfulVersions(item,deliveries).length>0)};
 }
 if(a.kind==='summary'){const states={};for(const t of visible)states[t.state]=(states[t.state]||0)+1;return {counts:{applications:apps.length,sessions:sessions.sessions.length,tasks:visible.length,states},recentTasks:sorted(visible.map(task)).slice(0,8)};}
 if(a.kind==='applications')return page(filter(sorted(apps.map(x=>app(x,visible,c))),a,['name','bundleName','appId']),{...a,pageSize:Math.min(a.pageSize??8,8)});
 if(a.kind==='sessions'){const source=a.deleted==='only'?deletedRows():sessions.sessions,rows=source.map(s=>({...session(s),...(s.deleted?{deleted:true}: {})})).sort((x,y)=>Number(y.pinned===true)-Number(x.pinned===true)||(Date.parse(y.updatedAt)||0)-(Date.parse(x.updatedAt)||0)||(y.seq||0)-(x.seq||0));const result=page(filter(rows,a,['title','sessionId']),{...a,pageSize:Math.min(a.pageSize??20,20)});result.items=withAvailability(result.items.map(s=>source.find(x=>x.sessionId===s.sessionId&&x.ownerId===s.ownerId&&x.deviceId===s.deviceId)));return result;}
 if(a.kind==='tasks')return page(filter(sorted(visible.map(task)),a,['title','taskId','kind','state','stage']),a);
 if(a.kind==='application'){const item=unique(apps.filter(x=>x.appId===a.id),a);const seen=new Set(),versions=successfulVersions(item,visible).filter(t=>{if(seen.has(t.result.versionCode))return false;seen.add(t.result.versionCode);return true;}).map(t=>({...pick(t,['taskId','updatedAt','seq']),...pick(t.result,['versionCode','versionName','bundleName'])}));return {item:app(item,visible,c),versions:page(versions,a)};}
 if(a.kind==='session'){
   const item=unique((a.deleted==='only'?deletedRows():sessions.sessions).filter(x=>x.sessionId===a.id),a),log=logFor(item);
   let events=readEvents(log),native=fs.existsSync(log);
   if(item.deleted&&!native){native=true;events=tasks.filter(t=>t.kind==='chat'&&t.sessionId===item.sessionId&&t.ownerId===item.ownerId&&t.deviceId===item.deviceId).sort((x,y)=>(x.seq||0)-(y.seq||0)).flatMap((t,i)=>[{type:'user',seq:i*3+1,at:t.createdAt,requestId:t.requestId,text:t.text},{type:'message',seq:i*3+2,at:t.updatedAt,requestId:t.requestId,text:t.result?.summary||''},{type:'complete',seq:i*3+3}]);}
   if(native){
     const all=projectEvents(events,redactUser);
     if(a.eventSeq!==undefined){const message=all.find(e=>e.seq===a.eventSeq);if(!message)throw fail('E_CONSOLE_NOT_FOUND');return {native:true,seq:message.seq,...textChunk(message.text,a)};}
     const rows=all.filter(e=>a.beforeSeq===undefined||e.seq<a.beforeSeq).reverse(),result=page(rows.map(e=>{const text=textChunk(e.text,{textLimit:1600});return {...e,text:text.content,textTruncated:text.hasMore,textLength:e.text.length};}),{...a,pageSize:Math.min(a.pageSize??8,8)});
     return {item:withAvailability([item])[0],native:true,...result,nextBeforeSeq:result.items.at(-1)?.seq,totalMessages:all.length,displayed:result.items.length};
   }
   const rows=visible.filter(t=>t.kind==='chat'&&t.sessionId===item.sessionId&&t.ownerId===item.ownerId&&t.deviceId===item.deviceId).map(task);return {item:withAvailability([item])[0],...page(sorted(rows),a)};
 }
 if(a.kind==='task'||a.kind==='task-log'){const item=unique(visible.filter(x=>x.taskId===a.id),a);if(a.kind==='task-log'){const result=page((item.events||[]).map(e=>event(e,item)),{...a,pageSize:Math.min(a.pageSize??10,10)});return {...result,outputs:result.page===1?taskOutputs(item,c):[]};}if(a.field!==undefined&&!['request','summary'].includes(a.field))throw fail('E_CONSOLE_INPUT');const content=a.field==='summary'?item.result?.summary:item.text;return {item:task(item),field:a.field||'request',...textChunk(content,a)};}
 throw fail('E_CONSOLE_INPUT');
}
function unique(rows,a){rows=rows.filter(x=>(!a.ownerId||x.ownerId===a.ownerId)&&(!a.deviceId||x.deviceId===a.deviceId));if(!rows.length)throw fail('E_CONSOLE_NOT_FOUND');if(rows.length!==1)throw fail('E_CONSOLE_SCOPE');return rows[0];}
function filter(rows,a,fields){const q=(a.query||'').trim().toLocaleLowerCase();return rows.filter(x=>(!q||fields.some(k=>String(x[k]||'').toLocaleLowerCase().includes(q)))&&(!a.ownerId||x.ownerId===a.ownerId)&&(!a.deviceId||x.deviceId===a.deviceId)&&(!a.toolId||x.toolId===a.toolId)&&(!a.archived||(a.archived==='yes'?x.archived===true:a.archived==='no'?x.archived!==true:false))&&(!a.state||x.state===a.state)&&(!a.taskKind||x.kind===a.taskKind)&&(!a.appId||x.appId===a.appId)&&(!a.sessionId||x.sessionId===a.sessionId)&&(!a.level||x.level===a.level)&&(!a.from||Date.parse(x.at||x.createdAt)>=Date.parse(a.from))&&(!a.to||Date.parse(x.at||x.createdAt)<=Date.parse(a.to)));}
module.exports={execute};
