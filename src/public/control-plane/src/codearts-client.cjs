'use strict';
// CodeArts native HTTP/SSE transport, normalized to the conversation event contract.
const {EventEmitter}=require('node:events');
const {spawnSync}=require('node:child_process');
const crypto=require('node:crypto');
const fail=code=>Object.assign(Error(code),{code});
class CodeArtsClient extends EventEmitter{
 constructor(child,{container,password,model,provider='huaweicloud-maas',permissionMode='ask',fetchImpl=fetch,resolveOrigin,diagnostic=()=>{}}={}){
  super();this.child=child;this.model=model;this.provider=provider;this.fetch=fetchImpl;this.headers={authorization:'Basic '+Buffer.from('hespercraft:'+password).toString('base64'),'content-type':'application/json'};this.controller=new AbortController();this.closed=false;this.permissions=new Map();this.roles=new Map();this.texts=new Map();this.tools=new Map();this.partTypes=new Map();
  this.diagnostic=diagnostic;this.permissionMode=permissionMode;this.resolveOrigin=resolveOrigin||(()=>{const value=spawnSync('/usr/bin/podman',['port',container,'4096/tcp'],{encoding:'utf8',timeout:2000}).stdout?.trim();return /^127\.0\.0\.1:\d+$/.test(value||'')?'http://'+value:null;});
  child.stdout.resume();child.stderr.resume();child.on('error',()=>this.close('E_AGENT_EXECUTABLE'));child.on('close',()=>this.close('E_AGENT_CONNECTION'));
 }
 async start(){if(this.origin)return;for(let i=0;i<80&&!this.closed;i++){const origin=await this.resolveOrigin();if(origin){this.origin=origin;try{await this.http('/global/health');this.events=this.consume().catch(error=>{if(this.closed)return;this.diagnostic({stage:'events',code:error.code||error.name,cause:error.cause?.code,message:String(error.message).slice(0,300)});this.close('E_AGENT_CONNECTION');});return;}catch{this.origin=null;}}await new Promise(r=>setTimeout(r,250));}throw fail('E_AGENT_TIMEOUT');}
 async http(route,body,options={}){
  if(this.closed)throw fail('E_AGENT_CONNECTION');let response;try{response=await this.fetch(this.origin+route+(route.includes('?')?'&':'?')+'directory=/work',{method:body===undefined?'GET':'POST',headers:this.headers,...(body===undefined?{}:{body:JSON.stringify(body)}),signal:options.signal||AbortSignal.any([this.controller.signal,AbortSignal.timeout(options.timeout||30000)])});}catch(error){this.diagnostic({stage:'request',code:error.code||error.name,cause:error.cause?.code,message:String(error.message).slice(0,300)});throw fail(this.closed?'E_AGENT_CONNECTION':'E_CODEARTS_NETWORK');}
  if(!response.ok)throw fail(response.status===401?'E_AI_UNAUTHORIZED':'E_CODEARTS_API');if(response.status===204)return null;
  if(!response.headers.get('content-type')?.includes('application/json'))throw fail('E_CODEARTS_PROTOCOL');return response.json();
 }
 update(sessionId,update){this.emit('update',{sessionId,update});}
 part(part){
  if(!this.promptActive)return;
  if(part?.id)this.partTypes.set(part.id,part.type);
  if(!part||part.sessionID!==this.sessionId||this.roles.get(part.messageID)!=='assistant')return;
  if(part.type==='text'&&typeof part.text==='string'){const old=this.texts.get(part.id)||'';if(part.text.startsWith(old)){const delta=part.text.slice(old.length);if(delta)this.update(part.sessionID,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:delta}});}this.texts.set(part.id,part.text);}
  else if(part.type==='reasoning')this.update(part.sessionID,{sessionUpdate:'agent_thought_chunk'});
  else if(part.type==='tool'){
   const state=part.state||{},status=({pending:'pending',running:'in_progress',completed:'completed',error:'failed'})[state.status];if(!status)return;
   const stamp=JSON.stringify([state.status,state.input,state.output,state.error]);if(this.tools.get(part.id)===stamp)return;this.tools.set(part.id,stamp);
   this.update(part.sessionID,{sessionUpdate:'tool_call_update',toolCallId:part.callID||part.id,title:state.title||part.tool,kind:/bash|shell/.test(part.tool)?'execute':/edit|write/.test(part.tool)?'edit':/read|glob|grep/.test(part.tool)?'read':'other',status,rawInput:state.input,rawOutput:state.output||state.error});
  }
 }
 event(event){
  if(event?.payload)event=event.payload;const p=event?.properties||{};
  if(event.type==='message.updated'&&p.info){this.roles.set(p.info.id,p.info.role);if(this.turn&&p.info.role==='assistant'&&p.info.parentID===this.turn.messageId)this.turn.busy=true;if(this.roles.size>2000)this.roles.delete(this.roles.keys().next().value);}
  else if(event.type==='message.part.updated')this.part(p.part);
  else if(event.type==='message.part.delta'&&p.sessionID===this.sessionId&&p.field==='text'&&this.partTypes.get(p.partID)==='text'&&this.roles.get(p.messageID)==='assistant'){const old=this.texts.get(p.partID)||'';this.part({type:'text',id:p.partID,sessionID:p.sessionID,messageID:p.messageID,text:old+p.delta});}
  else if(event.type==='permission.asked'&&p.sessionID===this.sessionId){this.permissions.set(p.id,p);this.emit('permission',{permissionId:p.id,toolCall:{toolCallId:p.tool?.callID,title:p.permission+': '+(p.patterns||[]).join(', ')},options:[{optionId:'once',kind:'allow_once',name:'仅允许一次'},{optionId:'always',kind:'allow_always',name:'本会话允许'},{optionId:'reject',kind:'reject_once',name:'拒绝'}]});}
  else if(event.type==='todo.updated'&&p.sessionID===this.sessionId)this.update(p.sessionID,{sessionUpdate:'plan',entries:(p.todos||[]).map(t=>({content:t.content,status:({pending:'pending',in_progress:'in_progress',completed:'completed',cancelled:'completed'})[t.status]||'pending',priority:t.priority||'medium'}))});
  else if(event.type==='session.status'&&p.sessionID===this.sessionId&&this.turn){if(p.status?.type==='busy')this.turn.busy=true;else if(p.status?.type==='idle'&&this.turn.busy)void this.finish();}
  else if(event.type==='session.idle'&&p.sessionID===this.sessionId&&this.turn?.busy)void this.finish();
  else if(event.type==='session.error'&&p.sessionID===this.sessionId&&this.turn)this.rejectTurn(fail(p.error?.name==='ProviderAuthError'?'E_AI_UNAUTHORIZED':'E_CODEARTS_MODEL'));
 }
 rejectTurn(error){const turn=this.turn;if(!turn)return;this.turn=null;clearTimeout(turn.timer);turn.reject(error);}
 async finish(){const turn=this.turn;if(!turn||turn.finishing)return;turn.finishing=true;try{const messages=await this.http('/session/'+encodeURIComponent(this.sessionId)+'/message?limit=20');if(!Array.isArray(messages))throw fail('E_CODEARTS_PROTOCOL');const relevant=messages.filter(m=>m.info?.role==='assistant'&&m.info.parentID===turn.messageId);const last=relevant.at(-1);if(!last||!last.info.time?.completed){turn.finishing=false;return;}if(last.info.error?.name==='MessageAbortedError'){this.turn=null;clearTimeout(turn.timer);turn.resolve({stopReason:'cancelled'});return;}if(last.info.error)throw fail('E_CODEARTS_MODEL');for(const message of relevant){this.roles.set(message.info.id,'assistant');for(const part of message.parts||[])this.part(part);}this.turn=null;clearTimeout(turn.timer);turn.resolve({stopReason:'end_turn'});}catch(error){this.rejectTurn(error);}}
 async consume(){
  const response=await this.fetch(this.origin+'/event?directory=/work',{headers:this.headers,signal:this.controller.signal});if(!response.ok||!response.headers.get('content-type')?.includes('text/event-stream'))throw fail('E_CODEARTS_PROTOCOL');
  let buffer='';const decoder=new TextDecoder();for await(const chunk of response.body){buffer+=decoder.decode(chunk,{stream:true}).replace(/\r\n/g,'\n');if(Buffer.byteLength(buffer)>2*1024*1024)throw fail('E_AGENT_FRAME');let index;while((index=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,index);buffer=buffer.slice(index+2);const data=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(data){let value;try{value=JSON.parse(data);}catch{throw fail('E_CODEARTS_PROTOCOL');}this.event(value);}}}
  if(!this.closed)throw fail('E_AGENT_CONNECTION');
 }
 async request(method,params){
  if(method==='initialize'){await this.start();await this.http('/permission/bash/mode',{mode:this.permissionMode==='ask'?'always_ask':'always_allow'});return {protocolVersion:1,agentCapabilities:{loadSession:true}};}
  if(method==='session/new'){const value=await this.http('/session',{title:'长庚开物',permission:[{permission:'*',pattern:'*',action:'ask'}]});this.sessionId=value.id;return {sessionId:value.id};}
  if(method==='session/load'){const value=await this.http('/session/'+encodeURIComponent(params.sessionId));if(value.id!==params.sessionId)throw fail('E_AGENT_RESUME_UNSUPPORTED');this.sessionId=value.id;return {};}
  if(method!=='session/prompt')throw fail('E_CODEARTS_PROTOCOL');
  this.texts.clear();this.tools.clear();this.roles.clear();this.partTypes.clear();const id='msg_'+Date.now().toString(16)+crypto.randomBytes(10).toString('hex');this.roles.set(id,'user');
  const parts=params.prompt.map(p=>p.type==='text'?{type:'text',text:p.text}:p.type==='image'?{type:'file',mime:p.mimeType,url:'data:'+p.mimeType+';base64,'+p.data}:null).filter(Boolean);
  this.promptActive=true;try{const completed=new Promise((resolve,reject)=>{this.turn={messageId:id,resolve,reject,busy:false,timer:setTimeout(()=>this.rejectTurn(fail('E_AGENT_TIMEOUT')),20*60*1000)};});completed.catch(()=>{});await this.http('/session/'+encodeURIComponent(this.sessionId)+'/prompt_async',{messageID:id,model:{providerID:this.provider,modelID:this.model},parts});return await completed;}catch(error){this.rejectTurn(error);throw error;}finally{this.promptActive=false;}
 }
 permission(permissionId,optionId){if(!this.permissions.has(permissionId)||![null,'once','always','reject'].includes(optionId))throw fail('E_AGENT_PERMISSION');this.permissions.delete(permissionId);this.http('/permission/'+encodeURIComponent(permissionId)+'/reply',{reply:optionId==='always'?'always':optionId==='once'?'once':'reject'}).catch(()=>this.close('E_AGENT_PERMISSION'));}
 notify(method,params){if(method!=='session/cancel')throw fail('E_CODEARTS_PROTOCOL');this.http('/session/'+encodeURIComponent(params.sessionId)+'/abort',{}).catch(()=>this.close('E_AGENT_CONNECTION'));}
 close(code='E_AGENT_CONNECTION'){if(this.closed)return;this.closed=true;this.rejectTurn(fail(code));this.controller.abort();this.permissions.clear();this.emit('closed',code);}
}
module.exports={CodeArtsClient};
