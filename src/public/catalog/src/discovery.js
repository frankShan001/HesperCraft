'use strict';
// Public repository discovery only. No clone, build hook, credential or shell access.
const https = require('node:https');
const dns = require('node:dns/promises');
const {execFile} = require('node:child_process');
const {httpsUrl, subpath} = require('./index');
const API_HOSTS = new Set(['api.github.com', 'api.gitcode.com', 'gitee.com']);
const SEARCH_PROVIDERS = ['github','gitcode','gitee'];
const fail = code => Object.assign(new Error(code), {code});
const text = (s, n) => typeof s === 'string' && s.trim().length > 0 && s.length <= n && !/[\u0000-\u001f\u007f]/.test(s);
const clean = (s, n = 600) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0,n) : '';
const date = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null;
function abortable(work,signal) {
  if(!signal)return work;
  return new Promise((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(fail('E_TASK_CANCELLED'));};
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(work).then(value=>{signal.removeEventListener('abort',abort);resolve(value);},e=>{signal.removeEventListener('abort',abort);reject(e);});
    if(signal.aborted)abort();
  });
}
function repository(value) {
  const u = new URL(httpsUrl(value, true));
  if (!['github.com','gitee.com','gitcode.com'].includes(u.hostname) ||
      !/^\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+){1,5}\/?$/.test(u.pathname)) throw fail('E_DISCOVERY_REPOSITORY');
  const parts = u.pathname.replace(/\/$/,'').replace(/\.git$/,'').slice(1).split('/');
  if ((u.hostname!=='gitcode.com'&&parts.length!==2) || parts.some(p => p === '.' || p === '..')) throw fail('E_DISCOVERY_REPOSITORY');
  return {host:u.hostname, owner:parts.slice(0,-1).join('/'), name:parts.at(-1), url:`https://${u.hostname}/${parts.join('/')}`};
}
function checkedSearch(a) {
  const allowed = ['source','query','webQuery','filters','sort','ecosystem','days','providers'];
  if (!a || Object.keys(a).some(k=>!allowed.includes(k)) || !text(a.query,160) ||
      !['center','web','all'].includes(a.source) || !['relevance','stars','updated'].includes(a.sort) ||
      !['harmonyos','openharmony','any'].includes(a.ecosystem) ||
      !Number.isInteger(a.days) || a.days<0 || a.days>366 ||
      (a.providers!==undefined && (!Array.isArray(a.providers)||!a.providers.length||a.providers.length>3||
        a.providers.some(p=>!SEARCH_PROVIDERS.includes(p))||new Set(a.providers).size!==a.providers.length)) ||
      (a.webQuery!==undefined && !text(a.webQuery,160)) || !Array.isArray(a.filters) || a.filters.length>4 ||
      a.filters.some(f=>!f || Object.keys(f).sort().join(',')!=='label,terms' || !text(f.label,40) ||
        !Array.isArray(f.terms) || !f.terms.length || f.terms.length>6 || f.terms.some(t=>!text(t,40)))) throw fail('E_DISCOVERY_INPUT');
  return a;
}
function gitcodeRow(r) {
  // Anonymous /search?type=repo returns content[], not the legacy search array.
  if (!r || r.private===true || r.private===1 || r.public===false || r.public===0 || r.internal===true || r.internal===1 ||
      r.visibility==='private' || ['model','dataset','space'].includes(r.project_type) ||
      (r.repo_type && !['code','repo'].includes(r.repo_type))) return null;
  const stamp=r.last_repository_updated_at||r.updated_at;
  const updated=typeof stamp==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)?stamp.replace(' ','T')+'+08:00':stamp;
  const license=r.license?.key||r.license?.name;
  return {...r,html_url:r.web_url||r.http_url_to_repo||r.url,stargazers_count:r.star_count,
    pushed_at:updated,license:{name:license==='NOASSERTION'?'':license},
    importedStars:Number.isSafeInteger(r.import_star_count)&&r.import_star_count>=0?r.import_star_count:undefined};
}
function gitcodeQuery(input,system) {
  // GitCode combines words as constraints: AI-generated synonyms must not all
  // be added to the search expression. Full feature groups are checked below.
  const generic=/^(?:HarmonyOS|OpenHarmony|HMOS|ArkUI|鸿蒙|鸿蒙NEXT|开源|应用|开源应用|示例|演示|项目|开源项目|代码|效果)$/i;
  const topic=input.query.trim().split(/\s+/).find(word=>!generic.test(word));
  return [system,topic].filter(Boolean).join(' ');
}
function requestJson(url, {signal,includeHeaders=false} = {}) {
  const u = new URL(url);
  if (u.protocol!=='https:' || !API_HOSTS.has(u.hostname) || u.username || u.password || u.port || u.hash ||
      !(u.hostname==='api.github.com' || u.pathname.startsWith('/api/v5/'))) return Promise.reject(fail('E_DISCOVERY_NETWORK'));
  return new Promise((resolve,reject)=>{
    let req, timer, settled=false;
    const timeout = new AbortController();
    const abort = () => {timeout.abort(); req?.destroy(fail('E_TASK_CANCELLED'));finish(fail('E_TASK_CANCELLED'));};
    const finish = (e, v) => {if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);e?reject(e):resolve(v);};
    if (signal?.aborted) return finish(fail('E_TASK_CANCELLED'));
    signal?.addEventListener('abort',abort,{once:true});
    timer = setTimeout(()=>{timeout.abort();req?.destroy();finish(fail('E_DISCOVERY_TIMEOUT'));},12000);
    dns.lookup(u.hostname,{all:true}).then(addresses=>{
      if (timeout.signal.aborted || settled) return;
      // Reuse Catalog's public-address rules and pin the checked DNS answer.
      for (const a of addresses) httpsUrl(`https://${a.family===6?'['+a.address+']':a.address}/`);
      if (!addresses.length) throw fail('E_DISCOVERY_NETWORK');
      const chosen=addresses[0];
      req=https.get(u,{headers:{Accept:'application/json','User-Agent':'HesperCraft-discovery'},
        lookup:(_h,o,cb)=>o.all?cb(null,[chosen]):cb(null,chosen.address,chosen.family)},res=>{
        if(res.statusCode!==200){res.resume();return finish(fail([403,429].includes(res.statusCode)?'E_DISCOVERY_RATE_LIMIT':'E_DISCOVERY_NETWORK'));}
        let size=0;const chunks=[];
        res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024)req.destroy(fail('E_DISCOVERY_SIZE'));else chunks.push(chunk);});
        res.on('end',()=>{try {const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));finish(null,includeHeaders?{body,headers:res.headers}:body);}catch{finish(fail('E_DISCOVERY_RESPONSE'));}});
        res.on('error',()=>finish(fail('E_DISCOVERY_NETWORK')));
      });
      req.on('error',e=>finish(e.code?.startsWith('E_')?e:fail('E_DISCOVERY_NETWORK')));
    }).catch(()=>finish(fail('E_DISCOVERY_NETWORK')));
  });
}
function platform(text) {
  const oh=/openharmony|开源鸿蒙/i.test(text), hm=/(?<!open)harmonyos|harmony\s*os|鸿蒙\s*(?:next|应用)|纯血鸿蒙|hmos/i.test(text);
  return oh&&hm?'both':oh?'openharmony':hm?'harmonyos':'unknown';
}
function evidence(candidate, readme, filters) {
  const raw = `${candidate.name}\n${candidate.summary}\n${readme}`;
  const lower = raw.toLowerCase();
  const groups=filters.map(f=>({label:f.label,term:f.terms.find(t=>lower.includes(t.toLowerCase()))}));
  if (groups.some(g=>!g.term)) return null;
  const matches=groups.map(g=>{
    const i=lower.indexOf(g.term.toLowerCase());
    return {feature:g.label,excerpt:clean(raw.slice(Math.max(0,i-45),i+g.term.length+100),200)};
  });
  return {...candidate,ecosystem:platform(raw),matches,
    kind:/awesome|资源汇总|资源合集|项目合集|independent-developer|^lists?$/i.test(candidate.name+' '+candidate.summary)?'collection':
      /framework|\bengine\b|\bsdk\b|\blibrary\b|tutorial|引擎|组件库|框架|教程/i.test(candidate.name+' '+candidate.summary)?'component':
      /\bdemo\b|examples?|playground|演示|示例/i.test(candidate.name+' '+candidate.summary)?'demo':'unverified-project',
    evidenceUrl:candidate.repository,verifiedRuntime:false};
}
function gitHead(repo, ref='HEAD', {signal}={}) {
  if (!text(ref,120) || !/^(?:HEAD|[A-Za-z0-9][A-Za-z0-9._/-]*)$/.test(ref) || ref.includes('..') || ref.includes('//'))
    return Promise.reject(fail('E_DISCOVERY_REF'));
  const patterns=ref==='HEAD'?['HEAD']:ref.startsWith('refs/')?[ref,ref+'^{}']:
    [`refs/heads/${ref}`,`refs/tags/${ref}`,`refs/tags/${ref}^{}`];
  return new Promise((resolve,reject)=>{
    const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,
      GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ALLOW_PROTOCOL:'https'};
    execFile('git',['-c','credential.helper=','-c','http.followRedirects=false','ls-remote','--exit-code','--',repo,...patterns],
      {env,signal,timeout:20000,maxBuffer:32768,windowsHide:true},(e,out)=>{
        if(e)return reject(fail(signal?.aborted?'E_TASK_CANCELLED':'E_DISCOVERY_REF'));
        const rows=out.split(/\r?\n/);
        const order=[...patterns.filter(p=>p==='HEAD'||p.startsWith('refs/heads/')),
          ...patterns.filter(p=>p.endsWith('^{}')),...patterns];
        const line=order.map(p=>rows.find(l=>l.endsWith('\t'+p))).find(Boolean);
        const sha=line?.split('\t')[0];
        return /^[a-f0-9]{40}$/i.test(sha||'')?resolve(sha.toLowerCase()):reject(fail('E_DISCOVERY_REF'));
      });
  });
}
class ApplicationDiscovery {
  constructor({catalog,fetchJson=requestJson,resolveGit=gitHead,now=()=>new Date()}={}) {
    Object.assign(this,{catalog,fetchJson,resolveGit,now});
  }
  async readme(candidate, options) {
    const r=repository(candidate.repository);
    const url=r.host==='github.com'?`https://api.github.com/repos/${r.owner}/${r.name}/readme`:
      r.host==='gitcode.com'?`https://api.gitcode.com/api/v5/repos/${r.owner}/${r.name}/contents/README.md`:
      `https://gitee.com/api/v5/repos/${r.owner}/${r.name}/readme`;
    try {
      const value=await this.fetchJson(url,options);
      if(value.encoding!=='base64' || typeof value.content!=='string' || value.content.length>180000)return '';
      return Buffer.from(value.content,'base64').toString('utf8').slice(0,24000);
    } catch(e){if(options.signal?.aborted)throw fail('E_TASK_CANCELLED');return '';}
  }
  async search(input,{signal}={}) {
    const budget=AbortSignal.timeout(45000);
    try {return await this.searchWithinBudget(input,{signal:signal?AbortSignal.any([signal,budget]):budget,callerSignal:signal});}
    catch(e){if(budget.aborted&&!signal?.aborted)throw fail('E_DISCOVERY_TIMEOUT');throw e;}
  }
  async searchWithinBudget(input,{signal,callerSignal}={}) {
    const a=checkedSearch(input),at=this.now().toISOString();
    const candidates=[],warnings=[],sources=[];
    if(signal?.aborted)throw fail('E_TASK_CANCELLED');
    if(a.source!=='web') {
      try {
        const c=await abortable(this.catalog.center(),signal);
        sources.push({source:'center',stale:c.stale,dateUnavailable:a.days>0});
        const terms=a.query.toLowerCase().split(/\s+/).filter(Boolean);
        for(const e of c.entries) {
          // The current public feed has no update timestamp; do not label its
          // undated entries as recent simply because they were fetched today.
          if(a.days)continue;
          const hay=(e.name+' '+e.summary).toLowerCase();
          if(!terms.some(t=>hay.includes(t)) && !a.filters.some(f=>f.terms.some(t=>hay.includes(t.toLowerCase()))))continue;
          const item=evidence({origin:'center',centerId:e.id,name:clean(e.name,100),summary:clean(e.summary),
            repository:e.repository,commit:e.commit,subPath:e.subPath,license:clean(e.license,100),
            stars:null,updatedAt:null,reviewStatus:e.review.status},'',a.filters);
          if(item)candidates.push(item);
        }
      }catch{if(callerSignal?.aborted)throw fail('E_TASK_CANCELLED');
        warnings.push({source:'center',code:signal?.aborted?'E_DISCOVERY_TIMEOUT':'E_DISCOVERY_CENTER'});}
    }
    if(a.source!=='center') {
      const systems=a.ecosystem==='any'?['HarmonyOS','OpenHarmony']:[a.ecosystem==='openharmony'?'OpenHarmony':'HarmonyOS'];
      const jobs=systems.flatMap(system=>(a.providers||SEARCH_PROVIDERS).map(source=>({system,source})));
      providerLoop: for(const {system,source} of jobs) {
        if(callerSignal?.aborted)throw fail('E_TASK_CANCELLED');
        if(signal?.aborted){warnings.push({source,code:'E_DISCOVERY_TIMEOUT'});break;}
        const u=new URL(source==='github'?'https://api.github.com/search/repositories':
          source==='gitcode'?'https://api.gitcode.com/api/v5/search':'https://gitee.com/api/v5/search/repositories');
        let query=source==='gitcode'?gitcodeQuery(a,system):`${system} ${a.webQuery||a.query}`;
        if(source==='github') {
          query+=' in:name,description fork:false';
          if(a.days)query+=' pushed:>='+new Date(this.now().getTime()-a.days*86400000).toISOString().slice(0,10);
          if(a.sort!=='relevance')u.searchParams.set('sort',a.sort);
        }else if(source==='gitcode') {
          u.searchParams.set('type','repo');u.searchParams.set('repo_type','0');
          u.searchParams.set('p','1');u.searchParams.set('pp','5');u.searchParams.set('o','desc');
          if(a.sort!=='relevance')u.searchParams.set('s',a.sort==='stars'?'star':'updated_at');
        }else if(a.sort!=='relevance')u.searchParams.set('sort',a.sort==='stars'?'stars_count':'updated_at');
        u.searchParams.set('q',query);
        if(source!=='gitcode'){u.searchParams.set('per_page','5');u.searchParams.set('order','desc');}
        try {
          const raw=await this.fetchJson(u.href,{signal});
          const rows=source==='github'?raw.items:source==='gitcode'?raw.content:raw;
          if(!Array.isArray(rows))throw fail('E_DISCOVERY_RESPONSE');
          sources.push({source,query,partial:raw.incomplete_results===true});
          for(const row of rows.slice(0,5)) {
            try {
              const r=source==='gitcode'?gitcodeRow(row):row;
              if(!r)continue;
              const repo=repository(r.html_url);
              if(repo.host!==({github:'github.com',gitee:'gitee.com',gitcode:'gitcode.com'}[source]) || r.private===true || r.archived===true || r.archived===1)continue;
              if(candidates.some(c=>c.repository===repo.url))continue;
              const item={origin:source,name:clean(r.name||repo.name,100),summary:clean(r.description),repository:repo.url,
                commit:null,subPath:'',license:clean(r.license?.spdx_id||r.license?.name,100),
                stars:Number.isSafeInteger(r.stargazers_count)&&r.stargazers_count>=0?r.stargazers_count:null,
                updatedAt:date(r.pushed_at||r.updated_at),...(r.importedStars===undefined?{}:{importedStars:r.importedStars})};
              if(a.days && (!item.updatedAt || Date.parse(item.updatedAt)<this.now().getTime()-a.days*86400000))continue;
              const metadata=evidence(item,'',a.filters);
              const readme=metadata && platform(item.name+' '+item.summary)!=='unknown'?'':await this.readme(item,{signal});
              const value=evidence(item,readme,a.filters);
              if(value)candidates.push(value);
            }catch(e){if(callerSignal?.aborted)throw fail('E_TASK_CANCELLED');
              if(signal?.aborted){warnings.push({source,code:'E_DISCOVERY_TIMEOUT'});break providerLoop;}}
          }
        }catch(e){if(callerSignal?.aborted)throw fail('E_TASK_CANCELLED');warnings.push({source,code:signal?.aborted?'E_DISCOVERY_TIMEOUT':e.code?.startsWith('E_DISCOVERY_')?e.code:'E_DISCOVERY_NETWORK'});}
      }
    }
    if(callerSignal?.aborted)throw fail('E_TASK_CANCELLED');
    const filtered=candidates.filter(c=>a.ecosystem==='any'||c.ecosystem===a.ecosystem||c.ecosystem==='both');
    if(a.sort==='stars')filtered.sort((x,y)=>(y.stars??-1)-(x.stars??-1));
    if(a.sort==='updated')filtered.sort((x,y)=>(Date.parse(y.updatedAt)||0)-(Date.parse(x.updatedAt)||0));
    return {version:1,query:a.query,checkedAt:at,sort:a.sort,filters:a.filters.map(f=>f.label),sources,warnings,
      candidates:filtered.slice(0,8),limited:true};
  }
  async resolve(input,{signal}={}) {
    const r=repository(input.repository),sp=subpath(input.subPath||'');
    const ref=input.ref||'HEAD';
    let commit;
    if(r.host==='github.com'||r.host==='gitee.com') {
      if(!text(ref,120)||!/^[-A-Za-z0-9._/]+$/.test(ref)||ref.includes('..'))throw fail('E_DISCOVERY_REF');
      const base=r.host==='github.com'?'https://api.github.com':'https://gitee.com/api/v5';
      const v=await this.fetchJson(`${base}/repos/${r.owner}/${r.name}/commits/${encodeURIComponent(ref)}`,{signal});
      commit=v.sha;
    }else commit=await this.resolveGit(r.url+'.git',ref,{signal});
    if(!/^[a-f0-9]{40}$/i.test(commit||''))throw fail('E_DISCOVERY_REF');
    return {name:clean(input.name||r.name,100),repository:r.url,commit:commit.toLowerCase(),subPath:sp};
  }
}
module.exports={ApplicationDiscovery,checkedSearch,repository,requestJson};
