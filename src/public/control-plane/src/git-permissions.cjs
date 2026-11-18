'use strict';
const crypto=require('node:crypto');
const origins={github:'https://api.github.com',gitcode:'https://api.gitcode.com/api/v5',gitee:'https://gitee.com/api/v5'};

function grantedScopes(response,token){
 const raw=response.headers?.get?.('x-oauth-scopes');
 if(raw===null||raw===undefined)return {known:false,source:'unavailable',scopes:[],truncated:false};
 const parts=raw.trim()?raw.trim().split(/[\s,]+/):[];
 const valid=raw.length<=8192&&parts.length<=128&&parts.every(s=>/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,79}$/.test(s)&&s!==token&&!/^(?:gh[pousr]_|github_pat_|glpat-)/.test(s));
 return valid?{known:true,source:'x-oauth-scopes',scopes:[...new Set(parts)].sort(),truncated:false}:{known:false,source:'unavailable',scopes:[],truncated:true};
}
function report(platform,scopeInfo,checks,{revision=crypto.randomUUID(),now=Date.now()}={}){
 const known=platform==='github'&&scopeInfo.known,has=s=>scopeInfo.scopes.includes(s);
 const declared=s=>known?(has(s)?'declared':'not_granted'):'unknown';
 const publicAccess=known?(has('repo')||has('public_repo')?'declared':'not_granted'):'unknown';
 return {version:1,revision,checkedAt:new Date(now).toISOString(),phase:checks.repositories.status==='unchecked'?'identity':'complete',
  scopes:scopeInfo,checks,authenticationInvalid:checks.identity.status==='invalid'||checks.identity.status==='mismatch',
  capabilities:{publicRepository:publicAccess,privateRepository:declared('repo'),createPublicRepository:publicAccess,createPrivateRepository:declared('repo'),sourcePush:publicAccess,issuePr:publicAccess,workflow:declared('workflow'),deleteRepository:declared('delete_repo')}};
}
function initialReport(platform,scopeInfo,now){return report(platform,scopeInfo,{identity:{status:'verified'},repositories:{status:'unchecked'}},{now});}
async function readJson(response){
 let text='';const max=1024*1024;
 if(response.body?.getReader){const reader=response.body.getReader(),decoder=new TextDecoder();let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw Error('E_GIT_RESPONSE');text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{await reader.cancel().catch(()=>{});}}
 else{text=typeof response.text==='function'?await response.text():JSON.stringify(await response.json());if(Buffer.byteLength(text)>max)throw Error('E_GIT_RESPONSE');}
 return JSON.parse(text.replace(/("id"\s*:\s*)(\d{16,})(?=\s*[,}])/g,'$1"$2"'));
}
async function inspectPermissions({platform,token,remoteUserId,revision,fetchImpl=fetch,now=Date.now()}){
 const signal=AbortSignal.timeout(8000);
 async function read(endpoint,identity){
  try{
   const response=await fetchImpl(origins[platform]+endpoint,{headers:{authorization:'Bearer '+token,accept:'application/json','user-agent':'HesperCraft'},redirect:'error',signal});
   if(!response.ok){await response.body?.cancel?.().catch(()=>{});const limited=response.status===429||response.status===403&&response.headers?.get?.('x-ratelimit-remaining')==='0';return {check:{status:limited?'unknown':response.status===401?'invalid':response.status===403?'denied':'unknown',code:limited?'E_GIT_RATE_LIMIT':response.status===401?'E_GIT_TOKEN_REJECTED':response.status===403?'E_GIT_PERMISSION_DENIED':'E_GIT_REMOTE'}};}
   const value=await readJson(response);
   if(identity){if(String(value?.id)!==String(remoteUserId)||typeof value.login!=='string')return {check:{status:'mismatch',code:'E_GIT_IDENTITY_CHANGED'}};return {check:{status:'verified'},scopeInfo:grantedScopes(response,token)};}
   if(!Array.isArray(value))return {check:{status:'unknown',code:'E_GIT_RESPONSE'}};
   return {check:{status:'verified'}};
  }catch{return {check:{status:'unknown',code:'E_GIT_CHECK_UNAVAILABLE'}};}
 }
 const [identity,repositories]=await Promise.all([read('/user',true),read('/user/repos?per_page=1&page=1',false)]);
 return report(platform,identity.scopeInfo||{known:false,source:'unavailable',scopes:[],truncated:false},{identity:identity.check,repositories:repositories.check},{revision,now});
}
module.exports={grantedScopes,initialReport,inspectPermissions};
