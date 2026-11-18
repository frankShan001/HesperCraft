'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {writePrivate,readPrivate}=require('./store.cjs');
const {discoverModels,normalizeModel,enrichModel}=require('./model-discovery.cjs');
const {protocolTools:COMPATIBILITY,capabilities:toolCapabilities}=require('./tool-capabilities.cjs');
const MODEL=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
function error(code,next,status=400){return Object.assign(Error(code),{code,next,status});}
function prepared(result,p){if(result?.active!==false||result.ready!==false||result.profileId!==p.id||result.toolId!==p.toolId||result.model!==p.model||result.credentialsRef!==p.credentialsRef||result.endpoint!==p.endpoint||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(result.version||'')||!/^[0-9a-f]{64}$/.test(result.snapshotSha256||''))throw error('E_EXECUTOR_OUTPUT','执行器未确认此模型配置，请刷新核对。',502);}
function validate(v,old){
  if(!v||Object.keys(v).some(k=>!['name','protocol','baseUrl','models','apiKey','revision'].includes(k))||typeof v.name!=='string'||!v.name.trim()||Array.from(v.name.trim()).length>48||/[\r\n\0]/.test(v.name)||!Object.hasOwn(COMPATIBILITY,v.protocol)||!Array.isArray(v.models)||!v.models.length||v.models.length>32||v.models.some(m=>typeof m!=='string'||!MODEL.test(m)))throw error('E_MODEL_SERVICE','请填写服务名称、接口类型和模型标识（最多 32 个）。');
  if(old&&v.revision!==old.revision)throw error('E_MODEL_SERVICE_REVISION','配置已变化，请刷新后重试。',409);
  let baseUrl;
  if(v.protocol==='openai_compatible'){
    try{const u=new URL(v.baseUrl);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.href.length>500)throw Error();baseUrl=u.href;}catch{throw error('E_MODEL_ENDPOINT','兼容接口须填写不含账号、查询或片段的 HTTPS Base URL。');}
  }else if(v.baseUrl)throw error('E_MODEL_ENDPOINT','此接口类型使用 CLI 原生服务地址，不支持自定义地址。');
  if(v.apiKey!==undefined&&(typeof v.apiKey!=='string'||!v.apiKey.trim()||Buffer.byteLength(v.apiKey)>8192||/[\r\n\0]/.test(v.apiKey)))throw error('E_SECRET','请填写有效的 API Key。');
  if(!old&&v.apiKey===undefined)throw error('E_CREDENTIALS_REQUIRED','首次添加需要 API Key。');
  return {name:v.name.trim(),protocol:v.protocol,...(baseUrl?{baseUrl}:{}),models:[...new Set(v.models)]};
}
class ModelServices{
  constructor(store,executors={}){this.store=store;this.executors=executors;store.data.modelServices??=[];store.data.modelServiceBindings??={};if(!Array.isArray(store.data.modelServices)||!store.data.modelServiceBindings||typeof store.data.modelServiceBindings!=='object'||Array.isArray(store.data.modelServiceBindings))throw error('E_MODEL_SERVICE_STATE','模型服务状态不可用。',503);
    // Adopt existing API configurations by reference; official logins and CodeArts
    // credentials stay separate. Never merge keys based on their plaintext value.
    let migrated=0;for(const p of store.data.profiles){if(p.id!=='provider-'+p.toolId||!p.credentialsRef||store.data.modelServiceBindings[p.id]||!MODEL.test(p.model))continue;
      const protocol=p.endpoint&&COMPATIBILITY.openai_compatible.includes(p.toolId)?'openai_compatible':({codex:'openai',claude:'anthropic',gemini:'gemini'})[p.toolId];if(!protocol||store.data.modelServices.length>=32)continue;
      const service={id:crypto.randomUUID(),name:'已有 '+p.toolId+' 模型服务',protocol,models:[p.model],credentialsRef:p.credentialsRef,...(p.endpoint?{baseUrl:p.endpoint}:{}),revision:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
      store.data.modelServices.push(service);store.data.modelServiceBindings[p.id]=service.id;migrated++;
    }if(migrated){store.audit('model_service.adopted',{count:migrated});store.save();}
  }
  get(id){const service=this.store.data.modelServices.find(s=>s.id===id);if(!service)throw error('E_NOT_FOUND','模型服务不存在。',404);return service;}
  list(){return {services:this.store.data.modelServices.map(({credentialsRef,...s})=>({...s,keyConfigured:true,compatibleTools:COMPATIBILITY[s.protocol],references:this.store.data.profiles.filter(p=>this.store.data.modelServiceBindings[p.id]===s.id).map(p=>({profileId:p.id,toolId:p.toolId,model:p.model,active:this.store.data.activeProfile?.id===p.id,factory:toolCapabilities(p.toolId).factory}))})),bindings:{...this.store.data.modelServiceBindings}};}
  async save(id,input){
    const old=id?this.get(id):null,fields=validate(input,old),data=this.store.data;
    if(!old&&data.modelServices.length>=32)throw error('E_MODEL_SERVICE_LIMIT','最多保存 32 个模型服务。',429);
    const related=old?data.profiles.filter(p=>data.modelServiceBindings[p.id]===id):[];
    if(related.some(p=>!COMPATIBILITY[fields.protocol].includes(p.toolId))||related.some(p=>p.id===data.activeProfile?.id&&!fields.models.includes(data.activeProfile.model)))throw error('E_MODEL_SERVICE_IN_USE','请保留当前使用的接口类型和模型；需要时先切换当前模型。',409);
    // New key revisions preserve credentials used by in-flight calls and old snapshots.
    const ref=input.apiKey!==undefined?'ms-'+crypto.randomBytes(16).toString('hex'):old.credentialsRef;
    if(input.apiKey!==undefined)writePrivate(path.join(this.store.dir,'secrets',ref),input.apiKey);
    const service={...fields,id:old?.id||crypto.randomUUID(),credentialsRef:ref,revision:(old?.revision||0)+1,createdAt:old?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
    const changed=related.filter(p=>p.credentialsRef!==ref||p.endpoint!==fields.baseUrl||JSON.stringify(p.models)!==JSON.stringify(fields.models));
    const replacements=changed.map(p=>{const {endpoint,...rest}=p;return {...rest,model:fields.models.includes(p.model)?p.model:fields.models[0],models:fields.models,credentialsRef:ref,...(fields.baseUrl?{endpoint:fields.baseUrl}:{})};});
    let activeResult;
    try{if(changed.length){
      if(typeof this.executors.profilePrepareExecutor!=='function')throw error('E_EXECUTOR_UNAVAILABLE','工作室执行器尚未配置。',503);
      for(const profile of replacements)prepared(await this.executors.profilePrepareExecutor({profile}),profile);
      const candidate=replacements.find(p=>p.id===data.activeProfile?.id),active=candidate?{...candidate,model:data.activeProfile.model}:null;
      if(active){
        if(typeof this.executors.profileExecutor!=='function')throw error('E_EXECUTOR_UNAVAILABLE','工作室执行器尚未配置。',503);
        try{activeResult=await this.executors.profileExecutor({profile:active});
          if(activeResult?.active!==true||activeResult.profileId!==active.id||activeResult.toolId!==active.toolId||activeResult.model!==active.model||activeResult.credentialsRef!==ref||typeof activeResult.ready!=='boolean'||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(activeResult.version||'')||!/^[0-9a-f]{64}$/.test(activeResult.snapshotSha256||''))throw error('E_EXECUTOR_OUTPUT','执行器更新结果待确认。',502);
        }catch(e){if(['E_EXECUTOR_TIMEOUT','E_EXECUTOR_OUTPUT'].includes(e.code)){data.activeProfile=null;this.store.audit('profile.activation_uncertain',{profileId:active.id});this.store.save();}throw e;}
      }
    }}catch(e){
      // Preparing snapshots can succeed for only some tools. Restore their previous
      // heads; historical snapshots continue to reference their original key files.
      for(const profile of changed)try{await this.executors.profilePrepareExecutor({profile});}catch{}
      if(input.apiKey!==undefined&&!['E_EXECUTOR_TIMEOUT','E_EXECUTOR_OUTPUT'].includes(e.code))try{fs.unlinkSync(path.join(this.store.dir,'secrets',ref));}catch{}
      throw e;
    }
    data.modelServices=data.modelServices.filter(s=>s.id!==service.id);data.modelServices.push(service);
    for(const p of replacements){data.profiles=data.profiles.map(old=>old.id===p.id?p:old);if(data.activeProfile?.id===p.id)data.activeProfile={...p,model:activeResult.model,version:activeResult.version,snapshotSha256:activeResult.snapshotSha256};}
    this.store.audit('model_service.saved',{serviceId:service.id});this.store.save();
    await this.reconcile(service.id);
    await this.check(service.id);
    return {service:this.list().services.find(s=>s.id===service.id),updatedReferences:replacements.length,ready:activeResult?.ready===true};
  }
  async check(id){const service=this.get(id);try{const result=await this.discover({serviceId:id,revision:service.revision,protocol:service.protocol,...(service.baseUrl?{baseUrl:service.baseUrl}:{})});
    const checkedAt=new Date().toISOString(),models=result.models.map(m=>normalizeModel(m)).filter(Boolean).map(enrichModel);
    if(!models.length)throw error('E_MODEL_DISCOVERY_EMPTY','模型目录没有可识别条目。');
    // Bound persisted metadata independently of discovery pagination. Prioritize
    // enabled IDs; checking the directory never enables or removes a model.
    const selected=new Set(service.models),ordered=[...models.filter(m=>selected.has(m.id)),...models.filter(m=>!selected.has(m.id))];
    service.modelCatalog={models:ordered.slice(0,200),checkedAt,truncated:result.truncated===true||ordered.length>200};
    service.validation={state:'verified',kind:'model_directory',count:models.length,checkedAt};
  }catch(e){service.validation={state:'failed',kind:'model_directory',code:/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_MODEL_DISCOVERY_NETWORK',checkedAt:new Date().toISOString()};}this.store.save();return {validation:service.validation};}
  async reconcile(id=null,toolOnly=null){
    const data=this.store.data,probes=new Map();
    for(const service of id?[this.get(id)]:data.modelServices){
      service.associations??={};
      for(const toolId of COMPATIBILITY[service.protocol]){
        if(toolOnly&&toolOnly!==toolId)continue;
        try{
          if(!probes.has(toolId))probes.set(toolId,typeof this.executors.probeExecutor==='function'?await this.executors.probeExecutor({toolId}):null);
          const probe=probes.get(toolId);if(probe?.status==='absent'){service.associations[toolId]={state:'not_installed'};continue;}
          if(probe?.status!=='installed_not_authorized')throw error('E_TOOL_UNVERIFIED','工具安装尚未确认。');
          if(!toolCapabilities(toolId).profile){service.associations[toolId]={state:'test_available'};continue;}
          if(toolId==='deepseek_harness'&&service.models.includes('default'))throw error('E_MODEL_COMPATIBILITY','DSH 需要明确的模型标识。');
          const previous=data.profiles.find(p=>data.modelServiceBindings[p.id]===service.id&&p.toolId===toolId);
          const profile={id:previous?.id||'model-'+crypto.createHash('sha256').update(service.id+'\0'+toolId).digest('hex').slice(0,32),toolId,model:previous&&service.models.includes(previous.model)?previous.model:service.models[0],models:service.models,credentialsRef:service.credentialsRef,...(service.baseUrl?{endpoint:service.baseUrl}:{})};
          if(!previous&&data.profiles.length>=128)throw error('E_PROFILE_LIMIT','模型配置数量已达上限。');
          const same=previous&&JSON.stringify(previous)===JSON.stringify(profile);
          if(!same){if(typeof this.executors.profilePrepareExecutor!=='function')throw error('E_EXECUTOR_UNAVAILABLE','执行器尚未配置。');prepared(await this.executors.profilePrepareExecutor({profile}),profile);data.profiles=data.profiles.filter(p=>p.id!==profile.id);data.profiles.push(profile);data.modelServiceBindings[profile.id]=service.id;this.store.audit('model_service.auto_linked',{serviceId:service.id,toolId});}
          service.associations[toolId]={state:'linked'};
        }catch(e){service.associations[toolId]={state:'pending',code:/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_MODEL_LINK_PENDING'};}
      }
    }
    if(data.modelServices.length)this.store.save();
  }
  async discover(input){
    if(!input||Object.keys(input).some(k=>!['protocol','baseUrl','apiKey','serviceId','revision'].includes(k)))throw error('E_MODEL_SERVICE','扫描参数不正确。');
    let apiKey=input.apiKey;if(input.serviceId){const s=this.get(input.serviceId);if(input.revision!==s.revision)throw error('E_MODEL_SERVICE_REVISION','服务已更新，请刷新后重试。',409);if(apiKey===undefined){let endpoint;try{endpoint=input.baseUrl?new URL(input.baseUrl).href:undefined;}catch{throw error('E_MODEL_ENDPOINT','请输入有效的 HTTPS Base URL。');}if(input.protocol!==s.protocol||endpoint!==s.baseUrl)throw error('E_CREDENTIALS_REQUIRED','服务地址或接口类型已变化，请填写用于新服务的 API Key。');apiKey=readPrivate(path.join(this.store.dir,'secrets',s.credentialsRef),8193);}}
    try{return await (this.executors.modelDiscoveryExecutor||discoverModels)({...input,apiKey});}catch(e){if(e.status&&e.next)throw e;throw error('E_MODEL_DISCOVERY_NETWORK','无法读取模型目录，请检查服务地址、API Key 和本环境网络。');}
  }
  remove(id){this.get(id);if(Object.values(this.store.data.modelServiceBindings).includes(id))throw error('E_MODEL_SERVICE_IN_USE','此服务已被工具引用，不能删除。',409);this.store.data.modelServices=this.store.data.modelServices.filter(s=>s.id!==id);this.store.audit('model_service.deleted',{serviceId:id});this.store.save();return {deleted:true};}
}
module.exports={ModelServices,COMPATIBILITY};
