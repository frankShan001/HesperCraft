'use strict';
// Read-only checks. Never installs an AI tool, starts a model or creates a HOME.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const status=(state,label,reason,action='manage_tool',canSend=false)=>({state,label,reason,action,canSend,checkedAt:new Date().toISOString()});
function inspect(c,s,h){
 if(s.toolBindingUnknown)return status('unknown_cli','历史 AI 工具无法确认','原记录保留，请另建会话。','new_session');
 const tool=s.boundToolId||s.selection?.toolId;
 if(tool&&!/^[a-z][a-z0-9_-]{0,47}$/.test(tool))return status('unknown_cli','历史 AI 工具无法确认','原记录保留，请另建会话。','new_session');
 if(!tool)return status('unbound','尚未选择 AI 工具','选择工具后开始交流。','choose_model',true);
 if(!s.selection||s.selection.toolId!==tool)return status('configuration_required','需要选择模型','请在此 AI 工具内重新选择可用模型。','choose_model');
 const p=h.findProfile(s.selection);
 if(!p)return status('configuration_required','模型配置已失效','原会话保持绑定，请恢复账号或选择同一 AI 工具的可用模型。','choose_model');
 if(h.supported&&!h.supported(p))return status('unsupported','原 AI 工具未接通会话','此工具尚不支持在工厂助手中续聊。历史记录保留，请选择可用 AI 工具新建对话。','new_session');
 const executable=h.executable(p);
 if(!executable||!fs.existsSync(executable))return status('not_installed','AI 工具未安装','重新安装原 AI 工具后可核对并恢复此会话。');
 if(!h.runtimeAllowed(p))return status('disabled','AI 工具未启用','请在环境设置检查原 AI 工具的安装和执行验证。');
 try{h.validateRuntime(p);}catch{return status('runtime_invalid','AI 工具安装不可用','工具文件缺失或验证未通过，请修复原 AI 工具安装。');}
 try{if(!h.credentialsMatch(p))return status('configuration_required','账号或模型配置已变化','请恢复账号配置，或选择同一 AI 工具的可用模型。','choose_model');}
 catch{return status('configuration_required','账号或模型配置缺失','请恢复原 AI 工具的账号或模型服务配置。');}
 const last=h.lastStatus(p);
 if(last?.authorized===false)return status('authorization_required','需要恢复授权','原 AI 工具的账号授权已失效，请重新登录或更新凭据。');
 if(s.nativeSessionEstablished){
  const key=crypto.createHash('sha256').update(JSON.stringify([s.ownerId,s.deviceId,s.sessionId])).digest('hex');
  try{
   const root=path.join(c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work'),'conversations');
   const legacy=path.join(root,key);
   const coordinator=path.join(root,crypto.createHash('sha256').update(JSON.stringify([s.ownerId,s.deviceId,s.sessionId,'coordinator'])).digest('hex'));
   // The studio runner uses a separate coordinator workspace and HOME. Older
   // records predate the role field; recognize their existing coordinator tree.
   // Once recorded, a missing coordinator must never fall back to legacy state.
   if(s.nativeContextRole!==undefined&&!['legacy','coordinator'].includes(s.nativeContextRole))throw Error();
   const isCoordinator=s.nativeContextRole==='coordinator'||s.nativeContextRole===undefined&&fs.existsSync(coordinator);
   const base=isCoordinator?coordinator:legacy;
   const directory=fs.lstatSync(base);if(!directory.isDirectory()||directory.isSymbolicLink())throw Error();
   const meta=path.join(base,tool+'.json'),st=fs.lstatSync(meta);
   if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>65536)throw Error();
   const value=JSON.parse(fs.readFileSync(meta,'utf8'));
   if(value.sessionId!==s.sessionId||value.toolId!==tool||!id(value.nativeSessionId))throw Error();
   for(const dir of [path.join(base,'workspace'),tool==='codearts'?path.join(base,'codearts-home'):isCoordinator?path.join(base,'home'):h.home(p)]){
    const d=fs.lstatSync(dir);if(!d.isDirectory()||d.isSymbolicLink())throw Error();
   }
  }catch{return status('context_missing','原生会话无法恢复','原生会话资料或工作区缺失。历史记录保留，请另建会话。','new_session');}
 }
 return status('ready','可继续交流',last?.ready===false?'配置已就绪；上次调用未完成，可重新发送。':'AI 工具与原会话配置已就绪。','none',true);
}
function batch(c,items,h){
 if(!Array.isArray(items)||items.length>20)throw Object.assign(Error('E_HELPER_INPUT'),{code:'E_HELPER_INPUT'});
 return {items:items.map(s=>{
  if(!s||!id(s.ownerId)||!id(s.deviceId)||!id(s.sessionId))throw Object.assign(Error('E_HELPER_INPUT'),{code:'E_HELPER_INPUT'});
  return {sessionId:s.sessionId,availability:inspect(c,s,h)};
 })};
}
module.exports={batch,status};
