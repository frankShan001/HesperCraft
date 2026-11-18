'use strict';
const {requestJson}=require('./discovery');
const fs=require('node:fs/promises'),path=require('node:path');
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
function repositoryKey(raw){try{const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||!['gitcode.com','github.com'].includes(u.hostname))return null;const parts=u.pathname.replace(/\.git\/?$/,'').split('/').filter(Boolean);if(parts.length!==2||parts.some(x=>!/^[A-Za-z0-9_.-]+$/.test(x)))return null;return {key:u.hostname+'/'+parts.join('/'),host:u.hostname,api:(u.hostname==='gitcode.com'?'https://api.gitcode.com/api/v5':'https://api.github.com')+'/repos/'+parts.map(encodeURIComponent).join('/')};}catch{return null;}}
class RepositoryMetrics {
 constructor({directory,fetch=requestJson,now=()=>Date.now()}={}){this.file=path.join(directory,'repository-metrics.json');this.fetch=fetch;this.now=now;this.pending=null;}
 async read(repo,signal){
  const checkedAt=new Date(this.now()).toISOString(),result={stars:null,downloads:null,checkedAt,downloadSource:repo.host==='gitcode.com'?'repository':'release-assets'};
  if(repo.host==='gitcode.com'){
   await Promise.allSettled([
    this.fetch(repo.api+'/stargazers?per_page=1&page=1',{signal,includeHeaders:true}).then(r=>{const total=r.headers?.total_count;if(typeof total==='string'&&/^\d+$/.test(total))result.stars=count(Number(total));}),
    this.fetch(repo.api+'/download_statistics',{signal}).then(r=>{result.downloads=count(r.download_statistics_history_total);})]);
  }else{
   await Promise.allSettled([
    this.fetch(repo.api,{signal}).then(r=>{result.stars=count(r.stargazers_count);}),
    (async()=>{let total=0;for(let page=1;page<=10;page++){const releases=await this.fetch(repo.api+'/releases?per_page=100&page='+page,{signal});if(!Array.isArray(releases))return;for(const release of releases){if(!Array.isArray(release.assets))return;for(const asset of release.assets){if(count(asset.download_count)===null)return;total+=asset.download_count;if(!Number.isSafeInteger(total))return;}}if(releases.length<100){result.downloads=total;return;}}})()]);
  }
  return result;
 }
 async all(entries,{force=false,signal}={}){
  if(this.pending)return this.pending;
  const work=async()=>{
   let saved={version:1,items:{}};try{const st=await fs.lstat(this.file);if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1||st.size>1024*1024)throw Error();const v=JSON.parse(await fs.readFile(this.file,'utf8'));if(v.version===1&&v.items&&typeof v.items==='object')saved=v;}catch{}
   const repos=[...new Map(entries.map(e=>repositoryKey(e.repository)).filter(Boolean).map(r=>[r.key,r])).values()];if(repos.length>200)throw Object.assign(Error(),{code:'E_CATALOG_RANKING_LIMIT'});
   let next=0;const budget=AbortSignal.timeout(18000),active=signal?AbortSignal.any([signal,budget]):budget;
   const worker=async()=>{while(next<repos.length){const repo=repos[next++],old=saved.items[repo.key],age=this.now()-Date.parse(old?.checkedAt||'');if(!force&&old&&age>=0&&age<(!old.stale&&old.stars!==null&&old.downloads!==null?21600000:300000))continue;
    const fresh=await this.read(repo,active);saved.items[repo.key]={...fresh,stars:fresh.stars??count(old?.stars),downloads:fresh.downloads??count(old?.downloads),stale:fresh.stars===null||fresh.downloads===null,...(fresh.stars===null&&old?.stars!==null?{starsCheckedAt:old?.starsCheckedAt||old?.checkedAt}:{}),...(fresh.downloads===null&&old?.downloads!==null?{downloadsCheckedAt:old?.downloadsCheckedAt||old?.checkedAt}:{})};}}
   await Promise.all([worker(),worker(),worker(),worker()]);
   if(signal?.aborted)throw Object.assign(Error(),{code:'E_TASK_CANCELLED'});
   const keys=new Set(repos.map(r=>r.key));saved.items=Object.fromEntries(Object.entries(saved.items).filter(([k])=>keys.has(k)));
   await fs.mkdir(path.dirname(this.file),{recursive:true,mode:0o700});const tmp=this.file+'.'+require('node:crypto').randomBytes(8).toString('hex');try{await fs.writeFile(tmp,JSON.stringify(saved),{flag:'wx',mode:0o600});await fs.rename(tmp,this.file);}finally{await fs.rm(tmp,{force:true});}
   return entries.map(e=>({...e,repositoryMetrics:saved.items[repositoryKey(e.repository)?.key]||{stars:null,downloads:null}}));
  };this.pending=work();try{return await this.pending;}finally{this.pending=null;}
 }
}
module.exports={RepositoryMetrics,repositoryKey};
