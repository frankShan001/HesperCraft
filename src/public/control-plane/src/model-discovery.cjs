'use strict';
const dns=require('node:dns/promises');
const https=require('node:https');
const net=require('node:net');
const MODEL=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const fail=(code,next)=>Object.assign(Error(code),{code,next,status:400});
// Keep only explicit provider declarations. A model ID or a generic
// `supported: true` flag says nothing about its modalities or context limits.
function normalizeModel(item,id=item?.id,protocol){
  if(!item||typeof item!=='object'||typeof id!=='string'||!MODEL.test(id))return null;
  const result={id,name:String(item.display_name||item.displayName||item.name||id).slice(0,128),multimodal:null};
  const info=item.model_info||{},limits=item.limits||{},arch=item.architecture||{},caps=item.capabilities||{};
  const integer=(...values)=>{for(const value of values){const n=typeof value==='string'&&/^\d{1,10}$/.test(value)?Number(value):value;if(Number.isSafeInteger(n)&&n>0&&n<=1e10)return n;}};
  for(const [key,values] of Object.entries({
    contextWindow:[item.contextWindow,item.context_window,item.context_length,item.top_provider?.context_length,info.context_window,limits.context,protocol==='anthropic'?item.max_input_tokens:undefined],
    maxInputTokens:[item.maxInputTokens,item.max_input_tokens,item.inputTokenLimit,info.max_input_tokens,limits.input],
    maxOutputTokens:[item.maxOutputTokens,item.max_output_tokens,item.outputTokenLimit,item.max_completion_tokens,item.top_provider?.max_completion_tokens,info.max_output_tokens,limits.output,protocol==='anthropic'?item.max_tokens:undefined],
    providerTokenLimit:[item.providerTokenLimit,item.max_tokens,info.max_tokens]
  })){const n=integer(...values);if(n!==undefined)result[key]=n;}
  const modalities=value=>Array.isArray(value)?[...new Set(value.filter(x=>typeof x==='string').map(x=>x.toLowerCase()).filter(x=>['text','image','audio','video','file'].includes(x)))].slice(0,5):null;
  let inputs=modalities(item.inputModalities||item.input_modalities||arch.input_modalities),outputs=modalities(item.outputModalities||item.output_modalities||arch.output_modalities);
  if(typeof arch.modality==='string'&&arch.modality.length<100&&arch.modality.split('->').length===2){const parts=arch.modality.split('->');inputs??=modalities(parts[0].split('+'));outputs??=modalities(parts[1].split('+'));}
  if(inputs?.length)result.inputModalities=inputs;if(outputs?.length)result.outputModalities=outputs;
  const declared={};const bool=(...values)=>values.find(x=>typeof x==='boolean');
  for(const [key,values] of Object.entries({vision:[caps.vision,caps.image_input?.supported,item.supports_vision,info.supports_vision],audio:[caps.audio,item.supports_audio,info.supports_audio_input,info.supports_audio_output],video:[caps.video,item.supports_video],tools:[caps.tools,caps.tool_use?.supported,item.supports_tools,item.supports_function_calling,info.supports_function_calling],reasoning:[caps.reasoning,caps.thinking?.supported,item.supports_reasoning,item.thinking]})){const value=bool(...values);if(value!==undefined)declared[key]=value;}
  // Listed input modalities are a stronger explicit declaration than a name.
  for(const [key,modality] of [['vision','image'],['audio','audio'],['video','video']]){if(inputs?.includes(modality)||outputs?.includes(modality))declared[key]=true;else if(inputs?.length&&outputs?.length&&declared[key]===undefined)declared[key]=false;}
  if(Array.isArray(item.supported_parameters)&&item.supported_parameters.includes('tools'))declared.tools=true;
  const explicit=bool(item.multimodal,item.supports_multimodal,caps.multimodal);
  if(explicit!==undefined)result.multimodal=explicit;
  else if(['vision','audio','video'].some(k=>declared[k]===true))result.multimodal=true;
  else if(inputs?.length&&outputs?.length)result.multimodal=false;
  if(Object.keys(declared).length)result.capabilities=declared;
  return result;
}
function enrichModel(model){
  const catalog=require('./model-reference-data.json'),reference=catalog.models.find(m=>m.ids.includes(model.id.toLowerCase()));
  if(!reference)return model;const fields=[];
  if(model.multimodal!==null&&model.multimodal!==reference.multimodal)return model;
  for(const key of ['inputModalities','outputModalities'])if(model[key]&&JSON.stringify([...model[key]].sort())!==JSON.stringify([...reference[key]].sort()))return model;
  for(const key of ['inputModalities','outputModalities'])if(!model[key]){model[key]=reference[key];fields.push(key);}
  if(model.multimodal===null){model.multimodal=reference.multimodal;fields.push('multimodal');}
  if(fields.length)model.reference={url:reference.source,checkedAt:catalog.checkedAt,fields,scope:'base_model'};
  return model;
}
function publicAddress(address){
  if(net.isIP(address)===4){const [a,b]=address.split('.').map(Number);return a>0&&a<224&&a!==10&&a!==127&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0));}
  // Only global-unicast IPv6; excludes mapped IPv4, local, multicast and loopback.
  return net.isIP(address)===6&&/^[23][0-9a-f]{3}:/i.test(address)&&!/^2001:db8:/i.test(address);
}
async function requestJson(url,headers,{deadline=Date.now()+20000,lookup=dns.lookup,request=https.request}={}){
  const host=url.hostname.replace(/^\[|\]$/g,'');let timer;
  const resolve=net.isIP(host)?Promise.resolve([{address:host,family:net.isIP(host)}]):lookup(host,{all:true,verbatim:true});
  let addresses;try{addresses=await Promise.race([resolve,new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('E_MODEL_DISCOVERY_TIMEOUT','扫描超时，请检查本环境到模型服务的网络连接。')),Math.max(1,Math.min(4000,deadline-Date.now())));})]);}finally{clearTimeout(timer);}
  if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw fail('E_MODEL_DISCOVERY_ADDRESS','扫描只访问公网 HTTPS 模型接口，不访问本机、内网或链路本地地址。');
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'GET',headers,signal:AbortSignal.timeout(Math.max(1,deadline-Date.now())),lookup:(_name,options,done)=>options?.all?done(null,addresses):done(null,addresses[0].address,addresses[0].family)},res=>{
      if(res.statusCode!==200){res.resume();const status=res.statusCode;return reject(fail(status===401||status===403?'E_MODEL_DISCOVERY_AUTH':status===429?'E_MODEL_DISCOVERY_LIMIT':'E_MODEL_DISCOVERY_HTTP',status===401||status===403?'模型目录鉴权未通过，请检查 API Key 和目录读取权限。':status===429?'模型服务限制了请求频率，请稍后扫描。':`模型目录返回 HTTP ${status}；可检查地址或手动填写模型 ID。`));}
      const blocks=[];let size=0;res.on('data',block=>{size+=block.length;if(size>1024*1024){res.destroy();reject(fail('E_MODEL_DISCOVERY_SIZE','模型目录响应过大，请手动填写需要的模型 ID。'));}else blocks.push(block);});
      res.on('error',()=>reject(fail('E_MODEL_DISCOVERY_NETWORK','模型目录连接中断，请重试。')));
      res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(blocks).toString('utf8')));}catch{reject(fail('E_MODEL_DISCOVERY_FORMAT','服务没有返回可识别的模型目录，可手动填写模型 ID。'));}});
    });
    req.on('error',e=>reject(fail(e.name==='AbortError'?'E_MODEL_DISCOVERY_TIMEOUT':'E_MODEL_DISCOVERY_NETWORK',e.name==='AbortError'?'扫描超时，请检查本环境的网络连接。':'无法连接模型目录，请检查 HTTPS 地址和本环境网络。')));req.end();
  });
}
async function discoverModels(input,{fetchJson=requestJson}={}){
  const {protocol,apiKey}=input;
  if(typeof apiKey!=='string'||!apiKey.trim()||Buffer.byteLength(apiKey)>8192||/[\r\n\0]/.test(apiKey))throw fail('E_CREDENTIALS_REQUIRED','请先填写 API Key；编辑已有服务时可使用已保存的 Key。');
  let url,headers={accept:'application/json'};
  if(protocol==='openai_compatible'){
    try{url=new URL(input.baseUrl);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.href.length>500)throw Error();url.pathname=url.pathname.replace(/\/$/,'')+'/models';}catch{throw fail('E_MODEL_ENDPOINT','请输入模型服务的 HTTPS Base URL，例如 https://api.example.com/v1。');}
    headers.authorization='Bearer '+apiKey;
  }else if(protocol==='openai'){url=new URL('https://api.openai.com/v1/models');headers.authorization='Bearer '+apiKey;}
  else if(protocol==='anthropic'){url=new URL('https://api.anthropic.com/v1/models?limit=100');headers.authorization='Bearer '+apiKey;headers['anthropic-version']='2026-10-21';}
  else if(protocol==='gemini'){url=new URL('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200');headers['x-goog-api-key']=apiKey;}
  else throw fail('E_MODEL_PROTOCOL','请选择支持的模型接口类型。');
  const found=new Map(),seen=new Set(),deadline=Date.now()+20000;let truncated=false;
  for(let page=0;page<4;page++){
    if(seen.has(url.href))throw fail('E_MODEL_DISCOVERY_FORMAT','模型目录分页信息异常，请手动填写模型 ID。');seen.add(url.href);
    const data=await fetchJson(url,headers,{deadline}),items=protocol==='gemini'?data.models:data.data;
    if(!Array.isArray(items))throw fail('E_MODEL_DISCOVERY_FORMAT','服务没有返回标准模型目录，可手动填写模型 ID。');
    for(const item of items){if(protocol==='gemini'&&Array.isArray(item.supportedGenerationMethods)&&!item.supportedGenerationMethods.includes('generateContent'))continue;
      const id=protocol==='gemini'?String(item.name||'').replace(/^models\//,''):item.id;if(typeof id!=='string'||!MODEL.test(id))continue;
      found.set(id,normalizeModel(item,id,protocol));if(found.size>=500){truncated=true;break;}
    }
    const token=protocol==='gemini'?data.nextPageToken:protocol==='anthropic'&&data.has_more?data.last_id:null;
    if(!token||truncated)break;if(typeof token!=='string'||token.length>2048)throw fail('E_MODEL_DISCOVERY_FORMAT','模型目录分页信息异常。');
    if(page===3){truncated=true;break;}url.searchParams.set(protocol==='gemini'?'pageToken':'after_id',token);
  }
  if(!found.size)throw fail('E_MODEL_DISCOVERY_EMPTY','未识别到可选的对话模型 ID，可查看服务商文档或手动填写。');
  return {models:[...found.values()],truncated,inferencePerformed:false};
}
module.exports={discoverModels,requestJson,publicAddress,normalizeModel,enrichModel};
