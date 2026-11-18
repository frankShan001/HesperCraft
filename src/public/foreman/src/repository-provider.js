'use strict';
const fail=(code)=>Object.assign(new Error('代码托管平台操作未完成。'),{code});
const full=v=>typeof v==='string'&&v.length<=256&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v);
class RepositoryProvider {
  constructor({resolveCredential,fetchImpl=globalThis.fetch}={}){this.resolveCredential=resolveCredential;this.fetch=fetchImpl;}
  async request(ctx,method,endpoint,body,capability='read',statusOnly=false) {
    if(typeof this.resolveCredential!=='function'||!['github','gitcode','gitee'].includes(ctx.platform))throw fail('E_REPOSITORY_UNAVAILABLE');
    const c=await this.resolveCredential({...ctx,capability});if(!c||c.platform!==ctx.platform||c.accountId!==ctx.accountId||typeof c.token!=='string'||!c.token||/[\r\n]/.test(c.token))throw fail('E_REPOSITORY_AUTH');
    const host={github:'https://api.github.com',gitcode:'https://api.gitcode.com/api/v5',gitee:'https://gitee.com/api/v5'}[ctx.platform];
    let response;try{response=await this.fetch(host+endpoint,{method,headers:{'Authorization':'Bearer '+c.token,'Accept':'application/json','User-Agent':'HesperCraft',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});}catch{throw fail('E_REPOSITORY_NETWORK');}
    if(statusOnly && (response.ok || method==='GET' && response.status===404)) return response.status;
    if(!response.ok)throw fail(response.status===401?'E_REPOSITORY_AUTH':response.status===403?'E_REPOSITORY_FORBIDDEN':response.status===404?'E_REPOSITORY_NOT_FOUND':response.status===409||response.status===422?'E_REPOSITORY_CONFLICT':'E_REPOSITORY_REMOTE');
    try{const text=await response.text();if(Buffer.byteLength(text)>4*1024*1024)throw Error();return JSON.parse(text.replace(/("id"\s*:\s*)(\d{16,})(?=\s*[,}])/g,'$1"$2"'));}catch{throw fail('E_REPOSITORY_REMOTE');}
  }
  repo(raw){if(!raw||(!Number.isSafeInteger(raw.id)&&typeof raw.id!=='string')||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(String(raw.id))||!full(raw.full_name)||![true,false,0,1].includes(raw.private)||typeof raw.default_branch==='string'&&raw.default_branch.length>200)throw fail('E_REPOSITORY_REMOTE');return {id:String(raw.id),fullName:raw.full_name,private:raw.private===true||raw.private===1,defaultBranch:typeof raw.default_branch==='string'?raw.default_branch:'main',permissions:raw.permissions&&typeof raw.permissions==='object'?{admin:raw.permissions.admin===true,push:raw.permissions.push===true}:undefined};}
  async list(ctx,page=1){if(!Number.isSafeInteger(page)||page<1||page>10000)throw fail('E_REPOSITORY_INPUT');let r=await this.request(ctx,'GET','/user/repos?per_page=20&page='+page);if(!Array.isArray(r)||r.length>20)throw fail('E_REPOSITORY_REMOTE');return {items:r.map(x=>this.repo(x)),hasMore:r.length===20,nextPage:page+1};}
  async identity(ctx){const credential=await this.credential(ctx,'read'),r=await this.request(ctx,'GET','/user');if(!r||(!Number.isSafeInteger(r.id)&&typeof r.id!=='string')||String(r.id)!==String(credential.remoteUserId)||typeof r.login!=='string'||!/^[A-Za-z0-9_.-]+$/.test(r.login))throw fail('E_REPOSITORY_IDENTITY');return {id:String(r.id),login:r.login};}
  async get(ctx,name){if(!full(name))throw fail('E_REPOSITORY_INPUT');let r=this.repo(await this.request(ctx,'GET','/repos/'+name.split('/').map(encodeURIComponent).join('/')));if(ctx.repositoryId&&r.id!==String(ctx.repositoryId))throw fail('E_REPOSITORY_IDENTITY');return r;}
  async resolve(ctx,name,ref){if(typeof ref!=='string'||ref.length>200||!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)||ref.includes('..')||ref.includes('//'))throw fail('E_REPOSITORY_INPUT');const repository=await this.get(ctx,name);const result=await this.request(ctx,'GET','/repos/'+name.split('/').map(encodeURIComponent).join('/')+'/commits/'+encodeURIComponent(ref));if(!/^[a-f0-9]{40,64}$/.test(result?.sha||''))throw fail('E_REPOSITORY_REMOTE');return {repository,commit:result.sha};}
  async star(ctx,name,enabled) {
    if (!full(name) || name.split('/').some(part=>part==='.' || part==='..') ||
        enabled!==undefined && typeof enabled!=='boolean') throw fail('E_REPOSITORY_INPUT');
    if (ctx.platform!=='github') {
      await this.credential(ctx,'read');
      return {web:true};
    }
    const repo=await this.get(ctx,name);
    const endpoint='/user/starred/'+repo.fullName.split('/').map(encodeURIComponent).join('/');
    if (enabled!==undefined) await this.request(ctx,enabled?'PUT':'DELETE',endpoint,undefined,'write',true);
    const status=await this.request(ctx,'GET',endpoint,undefined,'read',true);
    const starred=status!==404;
    if (enabled!==undefined && enabled!==starred) throw fail('E_REPOSITORY_READBACK');
    return {starred};
  }
  async create(ctx,name,privateValue){if(!/^[A-Za-z0-9_.-]{1,100}$/.test(name)||typeof privateValue!=='boolean')throw fail('E_REPOSITORY_INPUT');return this.repo(await this.request(ctx,'POST','/user/repos',{name,private:privateValue,auto_init:false},'create'));}
  async setVisibility(ctx,repo,privateValue){return this.repo(await this.request(ctx,'PATCH','/repos/'+repo.fullName.split('/').map(encodeURIComponent).join('/'),{name:repo.fullName.split('/')[1],private:privateValue},'admin'));}
  async credential(ctx,capability){const c=await this.resolveCredential({...ctx,capability});if(!c||c.platform!==ctx.platform||c.accountId!==ctx.accountId||typeof c.token!=='string'||!c.token||/[\r\n]/.test(c.token))throw fail('E_REPOSITORY_AUTH');return c;}
}
module.exports={RepositoryProvider};
