'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const dns = require('node:dns/promises');
const net = require('node:net');
const { spawn } = require('node:child_process');
const {reviewSource, checkedChecks} = require('./source-review');
const legacyListings = require('../data/legacy-listings.json');
const {checkedAppDetails}=require('./app-details');

function fail(code, message) { return Object.assign(new Error(message), { code }); }
function id(v) { return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v); }
function commit(v) { return typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v); }
function text(v, max, empty = false) { return typeof v === 'string' && v.length <= max && (empty || v.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v); }
function privateIP(host) {
  const family = net.isIP(host);
  if (family === 4) {
    const [a,b,c] = host.split('.').map(Number);
    // Conservative public-source policy, including documentation and protocol-only ranges.
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113);
  }
  if (family === 6) return true; // Until address classification and pinning support all IPv6 forms, fail closed.
  return false;
}
function httpsUrl(value, repo = false) {
  if (typeof value !== 'string' || value.length > 2048) throw fail('E_REPOSITORY','仓库地址无效。');
  let u; try { u = new URL(value); } catch { throw fail('E_REPOSITORY','仓库地址无效。'); }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.search || u.port && u.port !== '443' || !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || !host.includes('.') || privateIP(host) || (repo && (!u.pathname || u.pathname === '/'))) throw fail('E_REPOSITORY','只接受不含凭据的公网 HTTPS 地址。');
  return u.toString();
}
function assertCollectibleRepository(repository) {
  let u;try {u=new URL(repository);}catch {return;}
  let pathname;try {pathname=decodeURIComponent(u.pathname);}catch {return;}
  const host=u.hostname.toLowerCase().replace(/^www\./,'');
  if(['gitcode.com','atomgit.com'].includes(host) && pathname.replace(/\/+$/,'').replace(/\.git$/i,'').toLowerCase()==='/shansjl/hespercraft')
    throw fail('E_PROJECT_SELF_REPOSITORY','这是 HesperCraft 自身的源码仓库，无需加入应用收藏。可在项目主页查看项目更新。');
}
function subpath(value = '') {
  if (typeof value !== 'string' || value.length > 500 || value.includes('\\') || value.startsWith('/') || /[\u0000-\u001f]/.test(value) || (value && value.split('/').some(p => !p || p === '.' || p === '..' || !/^[A-Za-z0-9._-]+$/.test(p)))) throw fail('E_PROJECT_PATH','源码子目录无效。');
  return value;
}
function repositoryDeveloper(repository) {
  const u=new URL(repository), parts=u.pathname.split('/').filter(Boolean); if(parts.length<2)return null;
  parts.pop(); const url=u.origin.toLowerCase()+'/'+parts.join('/');
  let name=parts.at(-1);try{name=decodeURIComponent(name);}catch {} return {id:url,name,url};
}
function checkedContent(v) {
  if(!v||!text(v.title,100)||!text(v.subtitle,300,true)||!Array.isArray(v.sections)||v.sections.length>8||v.sections.some(x=>!x||!text(x.title,100)||!text(x.body,1000,true))||!text(v.updatedAt,80))throw fail('E_CATALOG_FORMAT','介绍内容格式无效。');
  return {title:v.title,subtitle:v.subtitle,sections:v.sections.map(x=>({title:x.title,body:x.body})),repository:httpsUrl(v.repository,true),url:httpsUrl(v.url),updatedAt:v.updatedAt};
}
function checkedEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e) || !id(e.id) || !text(e.name, 100) || !text(e.summary, 1000, true) || !commit(e.commit) || !text(e.license, 100, true) || !Array.isArray(e.permissions) || e.permissions.length > 50 || e.permissions.some(p => !text(p,150)) || !e.review || typeof e.review !== 'object' || !['unreviewed','passed','rejected'].includes(e.review.status) || !commit(e.review.commit) || !text(e.review.summary,1000,true)) throw fail('E_CATALOG_FORMAT','中心清单格式无效。');
  const repository = httpsUrl(e.repository, true), sp = subpath(e.subPath || '');
  const legacy = legacyListings[e.id];
  const historical = legacy?.repository === repository && legacy.subPath === sp ? legacy : undefined;
  const publishedAt = e.publishedAt || historical?.publishedAt;
  const bundleType = e.bundleType || e.descriptor?.compatibility?.bundleType || (historical?.commit === e.commit ? historical.bundleType : undefined);
  if (bundleType !== undefined && !['app','atomicService'].includes(bundleType)) throw fail('E_CATALOG_FORMAT','应用类型无效。');
  const details=checkedAppDetails(e.descriptor?.details);
  if(details&&(e.descriptor.source?.repository!==repository||e.descriptor.source?.commit!==e.commit||
      (e.descriptor.source?.subPath==='.'?'':e.descriptor.source?.subPath)!==sp))throw fail('E_CATALOG_FORMAT','介绍与固定源码版本不一致。');
  if (e.review.status === 'passed' && e.review.commit !== e.commit) throw fail('E_CATALOG_REVIEW','审查记录与源码版本不一致。');
  const review = { status:e.review.status, commit:e.review.commit, summary:e.review.summary };
  if (Array.isArray(e.review.evidence)) {
    if (e.review.evidence.length > 20 || e.review.evidence.some(x => !text(x,500))) throw fail('E_CATALOG_FORMAT','审查证据无效。');
    review.evidence = [...e.review.evidence];
  }
  if (e.iconDataUri !== undefined && (typeof e.iconDataUri !== 'string' || e.iconDataUri.length > 6022 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(e.iconDataUri) || !Buffer.from(e.iconDataUri.slice(22),'base64').subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))) throw fail('E_CATALOG_FORMAT','图标无效。');
  if (e.category !== undefined && !['productivity','lifestyle','education','games','creativity','utilities','other'].includes(e.category)) throw fail('E_CATALOG_FORMAT','应用分类无效。');
  return {id:e.id,name:e.name,summary:e.summary,...(details?{details}:{}),repository,commit:e.commit,subPath:sp,license:e.license,permissions:[...e.permissions],review,developer:repositoryDeveloper(repository),...(text(e.descriptor?.changelog,1000,true)?{changelog:e.descriptor.changelog}:{}),...(text(publishedAt,80)&&Number.isFinite(Date.parse(publishedAt))?{publishedAt}:{}),...(bundleType?{bundleType}:{}),...(text(e.updatedAt,80)&&Number.isFinite(Date.parse(e.updatedAt))?{updatedAt:e.updatedAt}:{}),...(Array.isArray(e.versionHistory)&&e.versionHistory.length<=30?{versionHistory:e.versionHistory.filter(v=>v&&text(v.name,100)&&(v.date===undefined||(text(v.date,80)&&Number.isFinite(Date.parse(v.date))))&&text(v.notes,1000,true)).map(v=>({name:v.name,...(v.date?{date:v.date}:{}),notes:v.notes}))}:{}),...(e.descriptor?.version && text(e.descriptor.version.name,100) ? {versionName:e.descriptor.version.name,...(Number.isSafeInteger(e.descriptor.version.code)?{versionCode:e.descriptor.version.code}:{})} : {}),...(e.category !== undefined ? {category:e.category} : {}),...(e.iconDataUri !== undefined ? {iconDataUri:e.iconDataUri} : {})};
}
function checkedCenter(raw) {
  if (!raw || raw.version !== 1 || !Array.isArray(raw.entries) || raw.entries.length > 10000) throw fail('E_CATALOG_FORMAT','中心清单格式无效。');
  const entries=raw.entries.map(checkedEntry), ids=new Set();
  for (const e of entries) { if (ids.has(e.id)) throw fail('E_CATALOG_FORMAT','中心条目标识重复。'); ids.add(e.id); }
  return entries;
}
async function readJson(file) { const b=await fsp.readFile(file); if(b.length>4*1024*1024)throw fail('E_CATALOG_FORMAT','清单过大。'); return JSON.parse(b.toString('utf8').replace(/^\uFEFF/,'')); }
async function saveJson(file, value) {
  const tmp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
  try { const h=await fsp.open(tmp,'wx',0o600); try { await h.writeFile(JSON.stringify(value)); await h.sync(); } finally { await h.close(); } await fsp.rename(tmp,file); }
  catch(e) { await fsp.rm(tmp,{force:true}).catch(()=>{}); throw e; }
}
async function safeFetch(url, etag, options={}) {
  const parsed=new URL(httpsUrl(url));
  const addresses=await dns.lookup(parsed.hostname,{all:true,verbatim:true});
  if (!addresses.length || addresses.some(a=>privateIP(a.address))) throw fail('E_CATALOG_NETWORK','中心地址未通过公网检查。');
  const selected=addresses[0];
  return new Promise((resolve,reject)=>{
    const post=options.method==='POST', payload=post?JSON.stringify(options.body):'';if(post&&Buffer.byteLength(payload)>24*1024)return reject(fail('E_SUBMISSION_INPUT','推荐内容过大。'));
    const headers=post?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:etag?{'If-None-Match':etag}:{};
    const req=https.request(parsed,{method:post?'POST':'GET',timeout:10000,headers,lookup:(_host,opts,cb)=>opts.all?cb(null,[selected]):cb(null,selected.address,selected.family)},res=>{
      if(res.statusCode===304){res.resume();return resolve({status:304});}
      if(res.statusCode!==200){res.resume();return reject(fail('E_CATALOG_NETWORK','中心请求失败。'));}
      const parts=[];let size=0;res.on('data',chunk=>{size+=chunk.length;if(size>4*1024*1024)req.destroy();else parts.push(chunk);});
      res.on('end',()=>resolve({status:200,body:Buffer.concat(parts).toString('utf8'),etag:typeof res.headers.etag==='string'&&res.headers.etag.length<256?res.headers.etag:undefined}));
      res.on('error',reject);
    });req.on('timeout',()=>req.destroy());req.on('error',reject);if(post)req.write(payload);req.end();
  });
}
function page(items,cursor,limit,stale=false) {
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || !/^\d{1,8}$/.test(cursor))) throw fail('E_PAGE','分页游标无效。');
  const start=Number(cursor||0); if(!Number.isSafeInteger(start)||start>items.length)throw fail('E_PAGE','分页游标无效。');
  if(limit===undefined)limit=20; if(!Number.isInteger(limit)||limit<1||limit>50)throw fail('E_PAGE','分页数量无效。');
  const selected=[]; let i=start;
  while(i<items.length&&selected.length<limit) { const trial=[...selected,items[i]]; if(Buffer.byteLength(JSON.stringify({items:trial,nextCursor:String(i+1),hasMore:true,stale}))>18*1024) {if(!selected.length)throw fail('E_CATALOG_ITEM_SIZE','条目过大。'); break;} selected.push(items[i++]); }
  return {items:selected,nextCursor:i<items.length?String(i):null,hasMore:i<items.length,stale};
}
class CatalogService {
  constructor({directory,centerFile=path.join(__dirname,'../data/center.json'),centerUrl,submitUrl,fetch,sandbox,presentationLoader=null,updateResolver=null,addedAtLookup=null,projectBusy=null,rankingState=null}={}) {
    if(!directory)throw fail('E_CATALOG_CONFIG','缺少目录存储位置。'); this.directory=path.resolve(directory);this.centerFile=path.resolve(centerFile);this.centerUrl=centerUrl?httpsUrl(centerUrl):null;this.submitUrl=submitUrl?httpsUrl(submitUrl):null;this.fetch=fetch||safeFetch;this.sandbox=sandbox||new SandboxRunner();this.presentationLoader=presentationLoader;this.updateResolver=updateResolver;this.addedAtLookup=addedAtLookup;this.projectBusy=projectBusy;this.rankingState=rankingState;this.tail=Promise.resolve();this.updatePending=new Map();this.contentMemory=null;
  }
  async detailPresentation(entry,previous,force,signal) {
    if(previous?.detailSchema===1&&!force)return previous;
    if(!this.presentationLoader)return previous;
    const key=crypto.createHash('sha256').update(JSON.stringify([entry.repository,entry.commit,entry.subPath||''])).digest('hex');
    const dir=path.join(this.directory,'details-cache'),file=path.join(dir,key+'.json');
    await fsp.mkdir(dir,{recursive:true,mode:0o700});
    const valid=value=>value?.repository===entry.repository&&value.commit===entry.commit&&value.detailSchema===1&&Buffer.byteLength(JSON.stringify(value))<=18000;
    let cached=null;
    try {const value=await readJson(file);if(value.key===key&&valid(value.material))cached=value;}catch {}
    if(!force&&cached&&Date.now()<cached.expiresAt)return cached.material;
    let material;
    try {
      material=await this.presentationLoader({repository:entry.repository,commit:entry.commit,subPath:entry.subPath},{signal,includeIcon:true});
      if(!valid(material))throw fail('E_SOURCE_PRESENTATION_IDENTITY','资料与固定来源不一致。');
    }catch(error){
      if(error.code==='E_TASK_CANCELLED')throw error;
      return cached?.material||previous;
    }
    if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');
    if(material.status==='unavailable'&&(cached?.material?.status==='available'||previous?.status==='available'))return cached?.material||previous;
    await saveJson(file,{key,material,expiresAt:Date.now()+(material.status==='available'?86400000:60000)});
    const files=(await fsp.readdir(dir)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));
    if(files.length>64) {
      const ages=await Promise.all(files.map(async name=>({name,at:(await fsp.stat(path.join(dir,name))).mtimeMs})));
      for(const item of ages.sort((a,b)=>a.at-b.at).slice(0,files.length-64))await fsp.unlink(path.join(dir,item.name));
    }
    return material;
  }
  async center({force=false}={}) {
    if(!this.centerUrl)return this.readCenter();
    const snapshot=this.centerSnapshot,ttl=snapshot?.result.stale?5000:60000;
    if(!force&&snapshot?.url===this.centerUrl&&Date.now()-snapshot.at<ttl)return snapshot.result;
    if(this.centerInFlight)return this.centerInFlight;
    this.centerInFlight=this.readCenter().then(result=>{
      this.centerSnapshot={url:this.centerUrl,at:Date.now(),result};return result;
    });
    try{return await this.centerInFlight;}finally{this.centerInFlight=null;}
  }
  async readCenter() {
    await fsp.mkdir(this.directory,{recursive:true,mode:0o700});
    const cache=path.join(this.directory,'center-cache.json');let cached=null;
    try { const c=await readJson(cache); if(c.url===this.centerUrl)cached={entries:checkedCenter(c.data),etag:c.etag}; } catch {}
    if(this.centerUrl) {
      try { const response=await this.fetch(this.centerUrl,cached?.etag); if(response.status===304&&cached)return {entries:cached.entries,stale:false}; if(response.status!==200)throw Error(); if(typeof response.body==='string' && Buffer.byteLength(response.body)>4*1024*1024)throw Error(); const data=typeof response.body==='string'?JSON.parse(response.body):response.body; const entries=checkedCenter(data); await saveJson(cache,{url:this.centerUrl,data,etag:response.etag});return {entries,stale:false}; } catch { if(cached)return {entries:cached.entries,stale:true}; return {entries:checkedCenter(await readJson(this.centerFile)),stale:true}; }
    }
    return {entries:checkedCenter(await readJson(this.centerFile)),stale:false};
  }
  async collectionArtwork(entry,compact=false,projects=[]) {
      if(compact){entry={...entry};delete entry.details;}
      const project=projects.find(p=>!p.access&&p.collected!==false&&p.repository.replace(/\.git\/?$/,'')===entry.repository.replace(/\.git\/?$/,'')&&(p.subPath||'')===(entry.subPath||''));
      entry={...entry,isCollected:!!project};
      let presentation=project?.commit===entry.commit?project.presentation:undefined;
      if(!presentation){
        const key=crypto.createHash('sha256').update(JSON.stringify([entry.repository,entry.commit,entry.subPath||''])).digest('hex');
        try {const cached=await readJson(path.join(this.directory,'details-cache',key+'.json'));
          if(cached.key===key&&cached.material?.repository===entry.repository&&cached.material.commit===entry.commit&&cached.material.detailSchema===1)presentation=cached.material;
        }catch{}
      }
      if(!presentation||presentation.commit!==entry.commit||presentation.repository!==entry.repository)return entry;
      const {iconDataUri,...details}=presentation;
      return {...entry,presentation:compact?details:presentation,...(compact&&(entry.iconDataUri||iconDataUri)?{iconDataUri:entry.iconDataUri||iconDataUri}:{})};
    }
  async handle(req,{signal}={}) {
    if(!req||!id(req.ownerId)||!id(req.deviceId)||!id(req.requestId)||!text(req.op,80)||!req.args||typeof req.args!=='object'||Array.isArray(req.args)) throw fail('E_REQUEST_FORMAT','请求格式无效。');
    if(req.op==='projects.updates')return this.checkUpdates(req,signal);
    if(req.op==='catalog.ranking')return this.ranking(req,signal);
    const run=()=>{if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');return this._handle(req,signal);}; const pending=this.tail.then(run,run);this.tail=pending.catch(()=>{});return pending;
  }
  async ranking(req,signal){
    const a=req.args;if(Object.keys(a).some(k=>!['metric','force','cursor','limit'].includes(k))||!['stars','downloads','recent'].includes(a.metric)||a.force!==undefined&&typeof a.force!=='boolean')throw fail('E_REQUEST_FORMAT','排行参数无效。');
    const center=await this.center({force:a.force===true});
    if (a.metric === 'recent') {
      const recent = center.entries.filter(entry => entry.publishedAt)
        .sort((left,right) => Date.parse(right.publishedAt)-Date.parse(left.publishedAt) || left.id.localeCompare(right.id)).slice(0,100);
      const revision = crypto.createHash('sha256').update(JSON.stringify(recent.map(e=>[e.id,e.commit,e.publishedAt]))).digest('hex').slice(0,16);
      const cursor=a.cursor ?? revision+':0';
      if(typeof cursor!=='string' || !/^[0-9a-f]{16}:\d{1,3}$/.test(cursor)) throw fail('E_PAGE','分页游标无效。');
      const [generation,offset]=cursor.split(':');
      if (generation !== revision) throw fail('E_PAGE','收录目录已有变化，请刷新列表。');
      const compact = recent.map(({id,name,repository,subPath,commit,publishedAt,bundleType},i) =>
        ({id,name,repository,subPath,commit,publishedAt,bundleType,rank:i+1}));
      if (a.limit!==undefined && (!Number.isInteger(a.limit) || a.limit<1 || a.limit>100)) throw fail('E_PAGE','分页数量无效。');
      const selected=compact.slice(Number(offset),Number(offset)+Math.min(a.limit ?? 20,20));
      if (Number(offset)>compact.length) throw fail('E_PAGE','分页起点无效。');
      const result=await this.rankPage(selected,a,Number(offset),compact.length,center.stale,
        item=>recent[item.rank-1].iconDataUri);
      if (result.hasMore) result.nextCursor=revision+':'+result.nextCursor;
      return {...result,metric:'recent'};
    }
    if(!this.metrics){const {RepositoryMetrics}=require('./repository-metrics');this.metrics=new RepositoryMetrics({directory:this.directory});}
    const all=await this.metrics.all(center.entries,{force:a.force===true,signal});
    const ranked=all.filter(e=>Number.isSafeInteger(e.repositoryMetrics[a.metric])).sort((x,y)=>y.repositoryMetrics[a.metric]-x.repositoryMetrics[a.metric]||x.id.localeCompare(y.id));
    const compact=ranked.map((e,i)=>Object.fromEntries(['id','name','repository','commit','subPath','versionName','bundleType','category','developer','repositoryMetrics','rank'].map(k=>[k,k==='rank'?i+1:e[k]]).filter(([,v])=>v!==undefined)));
    const selected=page(compact,a.cursor,a.limit,center.stale);let projects=[];
    const scope=crypto.createHash('sha256').update(JSON.stringify([req.ownerId,req.deviceId])).digest('hex');
    try{const saved=await readJson(path.join(this.directory,scope+'.json'));if(saved.version===1&&Array.isArray(saved.projects))projects=saved.projects;}catch{}
    const enriched=await Promise.all(selected.items.map(async e=>{const art=await this.collectionArtwork(e,true,projects);return {...e,iconDataUri:art.iconDataUri || ranked[e.rank-1].iconDataUri};}));
    const icons=new Map(enriched.map(e=>[e.id,e.iconDataUri]));
    const bounded=await this.rankPage(selected.items,a,Number(a.cursor||0),ranked.length,center.stale,item=>icons.get(item.id));
    return {...bounded,metric:a.metric,unavailableCount:all.length-ranked.length,
      message:a.metric==='stars'?'按应用对应仓库的 Star 总数排序。':'按仓库平台提供的下载总数排序；GitHub 使用 Release 附件累计下载量。缺失数据不参与排名。'};
  }
  async rankPage(items,args,offset,total,stale,iconFor) {
    const rows=this.rankingState && items.length ? await this.rankingState(items,args.force===true) : items;
    const result=page(rows,undefined,Math.min(args.limit ?? 20,50),stale);
    const next=offset+result.items.length;
    result.hasMore=next<total;
    result.nextCursor=result.hasMore?String(next):null;
    let bytes=Buffer.byteLength(JSON.stringify(result));
    for(const item of result.items) {
      const icon=iconFor(item);
      if(icon && bytes+icon.length+24<18*1024) {item.iconDataUri=icon;bytes+=icon.length+24;}
    }
    return result;
  }
  async checkUpdates(req,signal) {
    if(!this.updateResolver)throw fail('E_SOURCE_UPDATES_UNAVAILABLE','工作室暂不支持检查仓库更新。');
    const scope=crypto.createHash('sha256').update(JSON.stringify([req.ownerId,req.deviceId])).digest('hex');
    if(this.updatePending.has(scope))return this.updatePending.get(scope);
    const work=async()=>{
      const file=path.join(this.directory,scope+'.json');
      const load=async()=>{try{const state=await readJson(file);if(state.version!==1||!Array.isArray(state.projects)||!Array.isArray(state.recommendations))throw Error();return state;}
        catch(e){if(e.code==='ENOENT')return {version:1,projects:[],recommendations:[]};throw fail('E_CATALOG_STORE','个人清单无法读取。');}};
      const state=await load(),budget=AbortSignal.timeout(24000),active=signal?AbortSignal.any([signal,budget]):budget;
      const targets=state.projects.filter(p=>p.collected!==false&&!p.access&&(req.args.force===true||!p.update?.checkedAt||Date.now()-Date.parse(p.update.checkedAt)>300000)).slice(0,8);
      let next=0;
      const worker=async()=>{while(next<targets.length){const p=targets[next++],at=new Date().toISOString();try {
        const result=await this.updateResolver(p,{signal:active});if(!commit(result.commit))throw Error();
        p.update={status:result.commit===p.commit?'current':'available',commit:result.commit,checkedAt:at};
      }catch(error){if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');p.update={status:'unknown',checkedAt:at,code:budget.aborted?'E_DISCOVERY_TIMEOUT':'E_SOURCE_UPDATE_UNAVAILABLE'};}}};
      await Promise.all([worker(),worker()]);
      // Only the short merge is serialized. Slow public Git queries cannot block opening details or install admission.
      const merge=async()=>{if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');const current=await load();let changed=false;
        for(const candidate of targets){const p=current.projects.find(p=>p.collected!==false&&p.id===candidate.id&&p.repository===candidate.repository&&p.commit===candidate.commit);if(p){p.update=candidate.update;changed=true;}}
        if(changed)await saveJson(file,current);
        return {checked:targets.length,items:current.projects.filter(p=>p.collected!==false).map(p=>({id:p.id,update:p.update})),message:'收藏资料已刷新；安装和构建保留各自的源码版本。'};};
      const pending=this.tail.then(merge,merge);this.tail=pending.catch(()=>{});return pending;
    };
    const pending=work();this.updatePending.set(scope,pending);try{return await pending;}finally{this.updatePending.delete(scope);}
  }
  async _handle(req,signal) {
    await fsp.mkdir(this.directory,{recursive:true,mode:0o700}); const a=req.args;
    const scope=crypto.createHash('sha256').update(JSON.stringify([req.ownerId,req.deviceId])).digest('hex'); const file=path.join(this.directory,scope+'.json');
    let state;try { state=await readJson(file);if(!state||state.version!==1||!Array.isArray(state.projects)||!Array.isArray(state.recommendations))throw Error(); }catch(e){if(e.code!=='ENOENT')throw fail('E_CATALOG_STORE','个人清单无法读取。');state={version:1,projects:[],recommendations:[]};}
    if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');
    if(req.op.startsWith('projects.')&&this.addedAtLookup) {
      let changed=false;
      for(const p of state.projects)if(!p.addedAt) {
        const at=this.addedAtLookup(p);
        if(typeof at==='string'&&Number.isFinite(Date.parse(at))){p.addedAt=new Date(at).toISOString();p.addedAtOrigin='add_receipt';changed=true;}
      }
      if(changed)await saveJson(file,state);
    }
    const enrich=async(project,force=false)=>{
      if(project.access)return project;
      if(!this.presentationLoader||project.presentation&&!force)return project;
      let material;
      try {material=await this.presentationLoader({repository:project.repository,commit:project.commit,subPath:project.subPath},{signal});}
      catch(e){if(e.code==='E_TASK_CANCELLED')throw e;material={version:1,repository:project.repository,commit:project.commit,status:'unavailable',code:'E_SOURCE_PRESENTATION_UNAVAILABLE',checkedAt:new Date().toISOString(),summary:'',previews:[]};}
      if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');
      if(material.repository!==project.repository||material.commit!==project.commit)throw fail('E_SOURCE_PRESENTATION_IDENTITY','资料与固定来源不一致。');
      if(material.status==='unavailable'&&project.presentation?.status==='available') {
        project.presentation={...project.presentation,lastError:material.code,lastAttemptAt:material.checkedAt};
      }else {
        if(!project.summary||project.summary===project.presentation?.summary)project.summary=material.summary||project.summary||'';
        project.presentation=material;
      }
      return project;
    };
    const collectionArtwork=(entry,compact=false)=>this.collectionArtwork(entry,compact,state.projects);
    // Collection identity excludes revision; resolved source and receipts stay versioned.
    const projectKey=p=>JSON.stringify([p.repository.replace(/\.git\/?$/,''),p.subPath||'',p.access||null]);
    const collected=()=>state.projects.filter(p=>p.collected!==false).filter((p,i,all)=>all.findIndex(x=>projectKey(x)===projectKey(p))===i);
    const archive=async p=>{
      if(!id(p.id)||!commit(p.commit))throw fail('E_CATALOG_STORE','收藏记录身份无效。');
      const dir=path.join(this.directory,'revisions',scope,p.id),name=p.commit+'-'+crypto.randomBytes(6).toString('hex')+'.json';
      await fsp.mkdir(dir,{recursive:true,mode:0o700});await saveJson(path.join(dir,name),p);
      p.revisions=[...(p.revisions||[]),{commit:p.commit,archive:name,at:p.pinChangedAt||p.addedAt||'',inspected:!!p.inspection,built:p.build?.built===true,batchId:p.build?.batchId||''}];
    };
    const version=async(p,wanted)=>{
      if(wanted===undefined||wanted===p.commit)return {project:p,save:()=>saveJson(file,state)};
      if(!commit(wanted))throw fail('E_REQUEST_FORMAT','源码版本无效。');
      const record=(p.revisions||[]).findLast(r=>r.commit===wanted);
      if(!record||!new RegExp('^'+wanted+'-[a-f0-9]{12}\\.json$').test(record.archive||''))throw fail('E_SOURCE_VERSION_CHANGED','未找到该次操作的固定源码。');
      const target=path.join(this.directory,'revisions',scope,p.id,record.archive),saved=await readJson(target);
      if(saved.id!==p.id||saved.commit!==wanted||projectKey(saved)!==projectKey(p))throw fail('E_CATALOG_STORE','固定源码记录不一致。');
      return {project:saved,save:()=>saveJson(target,saved)};
    };
    let favoriteCenter;
    const follow=async(p,{force=false,details=false}={})=>{
      let entry;
      if(!p.access){try{favoriteCenter ||= await this.center({force});entry=favoriteCenter.entries.find(e=>e.repository.replace(/\.git\/?$/,'')===p.repository.replace(/\.git\/?$/,'')&&(e.subPath||'')===(p.subPath||''));}catch{}}
      let latest=entry?.commit;
      if(!latest&&p.update?.status==='available')latest=p.update.commit;
      if(!entry&&this.updateResolver&&force){
        try{const result=await this.updateResolver(p,{signal});if(!commit(result.commit))throw Error();latest=result.commit;p.update={status:'current',commit:latest,checkedAt:new Date().toISOString()};}
        catch(error){if(signal?.aborted)throw fail('E_TASK_CANCELLED','操作已取消。');p.update={status:'unknown',checkedAt:new Date().toISOString(),code:'E_SOURCE_UPDATE_UNAVAILABLE'};}
      }
      p.favorite={repository:p.repository,subPath:p.subPath||'',...(entry?{catalogId:entry.id}:{ref:'HEAD'})};
      if(commit(latest)&&latest!==p.commit){
        await archive(p);p.commit=latest;p.pinChangedAt=new Date().toISOString();
        for(const field of ['inspection','build','buildHistory','presentation','centerReview','details','iconDataUri','versionName','versionCode'])delete p[field];
        p.summary='';p.permissions=[];p.permissionSource='unknown';p.license='';
        p.review={status:'unreviewed',commit:latest,summary:'本次源码尚未检查。'};
      }
      if(entry){
        for(const field of ['name','summary','details','iconDataUri','versionName','versionCode','category','bundleType'])if(entry[field]!==undefined)p[field]=entry[field];
        p.centerReview=entry.review;p.permissions=[...(entry.permissions||[])];p.permissionSource='center_declared';p.license=entry.license||'';
        if(p.update?.status!=='current'||p.update.commit!==p.commit||force)p.update={status:'current',commit:p.commit,checkedAt:new Date().toISOString()};
      }
      if(!entry&&commit(latest)&&p.update?.status==='available')p.update={...p.update,status:'current',commit:p.commit};
      if(details)await enrich(p,force);
      return p;
    };
    if(req.op==='catalog.content') {
      if(a.force!==undefined&&typeof a.force!=='boolean')throw fail('E_REQUEST_FORMAT','刷新参数无效。');
      if(!this.centerUrl)return {content:null,stale:true};
      const url=new URL('content/project.json',this.centerUrl).toString(),cache=path.join(this.directory,'content-cache.json');
      if(!a.force&&this.contentMemory?.url===url&&Date.now()-this.contentMemory.at<300000)return this.contentMemory.result;
      let cached=null;try {const v=await readJson(cache);if(v.url===url)cached={content:checkedContent(v.content),etag:v.etag};}catch {}
      try {const response=await this.fetch(url,cached?.etag);const content=response.status===304&&cached?cached.content:response.status===200?checkedContent(typeof response.body==='string'?JSON.parse(response.body):response.body):null;if(!content)throw Error();if(response.status===200)await saveJson(cache,{url,content,etag:response.etag});const result={content,stale:false};this.contentMemory={url,at:Date.now(),result};return result;}catch{return {content:cached?.content||null,stale:true};}
    }
    if(req.op==='catalog.list') {
      if(a.force!==undefined&&typeof a.force!=='boolean')throw fail('E_REQUEST_FORMAT','刷新参数无效。');
      const c=await this.center({force:a.force===true});if(a.query!==undefined&&!text(a.query,100,true))throw fail('E_REQUEST_FORMAT','查询无效。');
      if(a.category!==undefined && a.category!=='' && a.category!=='all' && !['productivity','lifestyle','education','games','creativity','utilities','other'].includes(a.category))throw fail('E_REQUEST_FORMAT','应用分类无效。');
      if(a.developer!==undefined&&!text(a.developer,2048))throw fail('E_REQUEST_FORMAT','开发者无效。');
      if (a.bundleType && !['app','atomicService'].includes(a.bundleType)) throw fail('E_REQUEST_FORMAT','应用类型无效。');
      const q=(a.query||'').toLowerCase(),matches=c.entries.filter(e=>(!a.bundleType || e.bundleType===a.bundleType) && (!q||`${e.name} ${e.summary}`.toLowerCase().includes(q)) && (!a.category || a.category==='all' || (e.category||'other')===a.category) && (!a.developer || e.developer?.id===a.developer));
      const start=Number(a.cursor||0);if(!Number.isSafeInteger(start)||start<0||start>matches.length)throw fail('E_PAGE','分页游标无效。');
      const limit=a.limit===undefined?20:a.limit;if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw fail('E_PAGE','分页数量无效。');
      const window=await Promise.all(matches.slice(start,start+limit).map(e=>collectionArtwork(e,true)));
      const result=page(window,undefined,limit,c.stale),next=start+result.items.length;
      result.hasMore=next<matches.length;result.nextCursor=result.hasMore?String(next):null;
      if(c.stale)result.message='中心暂不可用，当前内容来自本机缓存或备用清单，可能已过期。';
      if(!c.entries.length)result.message=(c.stale?result.message+' ':'')+(!this.centerUrl?'工作室尚未接入公开中心；':'')+'当前中心暂无收录。可到“我的收藏”管理自己的仓库。';
      else if((q||a.category)&&!matches.length)result.message=(c.stale?result.message+' ':'')+'没有匹配的中心项目。';
      return result;
    }
    if(req.op==='catalog.get') {
      if(a.force!==undefined&&typeof a.force!=='boolean')throw fail('E_REQUEST_FORMAT','刷新参数无效。');
      const c=await this.center({force:a.force===true}),e=c.entries.find(e=>e.id===a.id);if(!e)throw fail('E_CATALOG_NOT_FOUND','未找到中心项目。');
      const result=await collectionArtwork(e),presentation=await this.detailPresentation(e,result.presentation,a.force===true,signal);
      return {...result,...(presentation?{presentation,...(e.iconDataUri||presentation.iconDataUri?{iconDataUri:e.iconDataUri||presentation.iconDataUri}:{})}:{}),stale:c.stale};
    }
    if(req.op==='catalog.favorite' && typeof a.enabled!=='boolean') throw fail('E_REQUEST_FORMAT','收藏状态无效。');
    if(req.op==='catalog.select' || req.op==='catalog.favorite') {
      const center=await this.center({force:true}),entry=center.entries.find(x=>x.id===a.id);
      if(!entry)throw fail('E_CATALOG_NOT_FOUND','未找到中心项目。');
      let project=state.projects.find(x=>!x.access && x.repository.replace(/\.git\/?$/,'')===entry.repository.replace(/\.git\/?$/,'')&&(x.subPath||'')===(entry.subPath||''));
      if(req.op==='catalog.favorite' && !a.enabled) {
        if(project) {
          for(const saved of state.projects) if(!saved.access && projectKey(saved)===projectKey(project)) saved.collected=false;
          await saveJson(file,state);
        }
        return {id:entry.id,isCollected:false};
      }
      assertCollectibleRepository(entry.repository);
      if(!project){project={id:'project-'+crypto.randomBytes(12).toString('hex'),name:entry.name,addedAt:new Date().toISOString(),summary:entry.summary,...(entry.details?{details:entry.details}:{}),repository:entry.repository,commit:entry.commit,subPath:entry.subPath,license:entry.license,permissions:entry.permissions,permissionSource:'center_declared',review:{status:'unreviewed',commit:entry.commit,summary:'个人工作室尚未检查。'},centerReview:entry.review};state.projects.push(project);await saveJson(file,state);}
      project.collected=true;await follow(project,{details:true});await saveJson(file,state);
      return req.op==='catalog.favorite'?{id:entry.id,isCollected:true}:project;
    }
    if(req.op==='projects.list') {
      if(a.query!==undefined&&!text(a.query,100,true))throw fail('E_REQUEST_FORMAT','查询无效。');
      const q=(a.query||'').toLowerCase();
      const before=JSON.stringify(state);for(const p of collected())await follow(p,{force:a.force===true});if(before!==JSON.stringify(state))await saveJson(file,state);
      const matches=collected().slice().reverse().filter(p=>!q||[p.name,p.summary,p.repository].some(v=>typeof v==='string'&&v.toLowerCase().includes(q))).sort((a,b)=>(Date.parse(b.addedAt||'')||0)-(Date.parse(a.addedAt||'')||0));
      return page(matches.map(p=>{if(!p.presentation)return p;const {iconDataUri,...presentation}=p.presentation;return {...p,presentation,...(p.iconDataUri||iconDataUri?{iconDataUri:p.iconDataUri||iconDataUri}:{})};}),a.cursor,a.limit);
    }
    if(req.op==='projects.advance') {
      const p=state.projects.find(p=>p.id===a.id);if(!p)throw fail('E_PROJECT_NOT_FOUND','未找到收藏项目。');
      if(this.projectBusy?.(p))throw fail('E_PROJECT_BUSY','此项目有进行中的安装任务，请完成后再切换版本。');
      if(p.update?.status!=='available'||p.update.commit!==a.commit||!commit(a.commit))throw fail('E_SOURCE_UPDATE_CHANGED','更新候选已变化，请重新检查。');
      if(!id(p.id))throw fail('E_CATALOG_STORE','收藏记录身份无效。');
      const revisionDir=path.join(this.directory,'revisions',scope,p.id);
      const archive=p.commit+'-'+crypto.randomBytes(6).toString('hex')+'.json';
      await fsp.mkdir(revisionDir,{recursive:true,mode:0o700});await saveJson(path.join(revisionDir,archive),p);
      const previous={commit:p.commit,archive,at:p.pinChangedAt||p.addedAt||'',checkedAt:p.inspection?.checkedAt||'',inspected:!!p.inspection,built:p.build?.built===true,batchId:p.build?.batchId||''};
      p.revisions=[...(p.revisions||[]),previous];p.commit=a.commit;p.pinChangedAt=new Date().toISOString();
      delete p.inspection;delete p.build;delete p.buildHistory;delete p.presentation;delete p.centerReview;delete p.details;p.summary='';p.permissions=[];p.permissionSource='unknown';p.license='';
      p.update={status:'current',commit:p.commit,checkedAt:p.pinChangedAt};await enrich(p,true);await saveJson(file,state);return p;
    }
    if(req.op==='projects.history') {
      const p=state.projects.find(p=>p.id===a.id);if(!p)throw fail('E_PROJECT_NOT_FOUND','未找到收藏项目。');
      const records=[...(p.revisions||[]).map(({archive,...r})=>r),...(p.buildHistory||[]).map(b=>({commit:b.commit,at:b.builtAt,built:true,batchId:b.batchId}))];
      return page(records.slice().reverse().map((r,i)=>({...r,id:r.commit+'-'+i})),a.cursor,a.limit);
    }
    if(req.op==='projects.get'||req.op==='projects.refresh') {const p=state.projects.find(p=>p.id===a.id);if(!p)throw fail('E_PROJECT_NOT_FOUND','未找到个人项目。');if(a.commit!==undefined)return (await version(p,a.commit)).project;await follow(p,{force:req.op==='projects.refresh'||a.force===true,details:true});await saveJson(file,state);return p;}
    if(req.op==='projects.add') {if(!text(a.name,100)||!commit(a.commit))throw fail('E_PROJECT_INPUT','请填写项目名称与固定提交。');const repository=httpsUrl(a.repository,true),sp=subpath(a.subPath||'');assertCollectibleRepository(repository);let access;
      if(a.access!==undefined){const x=a.access;if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).sort().join(',')!=='accountId,deviceId,ownerId,platform,repositoryId'||x.ownerId!==req.ownerId||x.deviceId!==req.deviceId||!id(x.accountId)||!id(x.repositoryId)||!['github','gitcode','gitee'].includes(x.platform)||new URL(repository).hostname!==({github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'})[x.platform])throw fail('E_SOURCE_AUTH','源码访问授权无效。');access={ownerId:x.ownerId,deviceId:x.deviceId,accountId:x.accountId,platform:x.platform,repositoryId:x.repositoryId};}
      const prior=state.projects.find(p=>p.repository===repository&&p.subPath===sp&&JSON.stringify(p.access||null)===JSON.stringify(access||null));if(prior){prior.collected=true;if(prior.commit!==a.commit)prior.update={status:'available',commit:a.commit,checkedAt:new Date().toISOString()};await follow(prior,{details:true});await saveJson(file,state);return prior;}const p={id:'project-'+crypto.randomBytes(12).toString('hex'),name:a.name,addedAt:new Date().toISOString(),summary:'',repository,commit:a.commit,subPath:sp,...(access?{access}:{}),license:'',permissions:[],permissionSource:'unknown',review:{status:'unreviewed',commit:a.commit,summary:'尚未审查。'}};p.favorite={repository:p.repository,subPath:p.subPath||'',ref:'HEAD'};await enrich(p);state.projects.push(p);await saveJson(file,state);return p;}
    if(req.op==='projects.remove') {const p=state.projects.find(p=>p.id===a.id);if(!p)throw fail('E_PROJECT_NOT_FOUND','未找到个人项目。');for(const item of state.projects)if(projectKey(item)===projectKey(p))item.collected=false;await saveJson(file,state);return {removed:true};}
    if(req.op==='catalog.recommend') {
      if((!!a.id)===(!!a.projectId))throw fail('E_REQUEST_FORMAT','请选择一个推荐项目。');let p;
      if(a.projectId)p=state.projects.find(x=>x.id===a.projectId);else p=(await this.center()).entries.find(x=>x.id===a.id);
      if(!p)throw fail('E_PROJECT_NOT_FOUND','未找到推荐项目。');
      if(p.access)throw fail('E_SOURCE_AUTH','个人授权的仓库不能提交至公共目录。');
      if (a.projectId && !p.centerReview) {
        let verified;try{verified=checkedChecks(p.inspection?.checks,p.commit);}catch{}
        if (!verified || p.inspection?.commit!==p.commit || !verified.scope.complete ||
            verified.issues.some(x=>x.severity==='blocker') || p.permissionSource!=='source_scan' ||
            JSON.stringify(p.permissions)!==JSON.stringify(verified.facts.permissions))
          throw fail('E_SOURCE_INSPECT_REQUIRED','请先检查固定提交并核对扫描所得权限，再推荐中心。');
      }
      let existing=state.recommendations.find(x=>x.repository===p.repository&&x.commit===p.commit&&x.subPath===p.subPath);
      if(!existing){existing={id:'recommend-'+crypto.randomBytes(12).toString('hex'),projectId:a.projectId||null,centerId:a.id||null,repository:p.repository,commit:p.commit,subPath:p.subPath,status:'queued'};state.recommendations.push(existing);await saveJson(file,state);}
      if(existing.status==='submitted')return {id:existing.id,status:'submitted',message:'已提交中心，等待初审。',submissionId:existing.submissionId};
      if(!this.submitUrl)return {id:existing.id,status:'queued',message:'仅保存待推荐，尚未提交中心。'};
      try {const response=await this.fetch(this.submitUrl,undefined,{method:'POST',body:{name:p.name,summary:p.summary||'',repository:p.repository,commit:p.commit,subPath:p.subPath||'',license:p.license||'',permissions:p.permissions||[]}});const value=typeof response.body==='string'?JSON.parse(response.body):response.body;
        if(response.status!==200||!value||value.status!=='submitted'||typeof value.submissionId!=='string'||!/^submission-[a-f0-9]{64}$/.test(value.submissionId))throw Error();existing.status='submitted';existing.submissionId=value.submissionId;await saveJson(file,state);return {id:existing.id,status:'submitted',message:'已提交中心，等待初审。',submissionId:existing.submissionId};
      }catch{return {id:existing.id,status:'queued',message:'提交未确认，已保存待重试。'};}
    }
    if(['projects.inspect','projects.build','projects.status','projects.install'].includes(req.op)) {
      const record=state.projects.find(x=>x.id===a.id);if(!record)throw fail('E_PROJECT_NOT_FOUND','未找到个人项目。');
      if(a.commit===undefined)await follow(record);
      const snapshot=await version(record,a.commit),p=snapshot.project;
      let checks=null;try{checks=checkedChecks(p.inspection?.checks,p.commit);}catch{}
      const inspected=p.inspection?.commit===p.commit && !!checks;
      const clear=inspected && checks.scope.complete && !checks.issues.some(x=>x.severity==='blocker');
      const built=clear && p.build?.commit===p.commit&&p.build?.built===true;
      if(req.op==='projects.status')return {id:p.id,commit:p.commit,status:built?'built':inspected?'inspected':'not_inspected',installed:false,permissionSource:p.permissionSource||'unknown',inspection:inspected?p.inspection:null,build:built?p.build:null,next:built?'隔离构建验证完成；临时产物已清理，受控签名安装尚未接通。':clear?'可显式启动隔离构建。':inspected?'初检有阻断问题或未扫描范围，请修复并重新检查固定提交。':'请先检查固定版本源码。'};
      if(req.op==='projects.install')throw fail('E_EXTERNAL_INSTALL_UNAVAILABLE','外部项目的签名身份绑定和安装尚未接通；请保留此项目并等待工作室支持。');
      if(req.op==='projects.inspect') {
        const result=await this.sandbox.inspect(p,{permissionsDeclared:!!p.centerReview}),expected=new Set(['AppScope/app.json5','entry/src/main/module.json5','README.md','LICENSE','LICENSE.txt']);
        if(result?.commit!==p.commit||result?.review?.status!=='unreviewed'||!Array.isArray(result.metadata)||result.metadata.length>5||result.metadata.some(x=>!x||!expected.has(x.path)||!Number.isSafeInteger(x.bytes)||x.bytes<0||x.bytes>1024*1024||!/^[a-f0-9]{64}$/.test(x.sha256||'')))throw fail('E_SOURCE_INSPECT','源码静态检查结果无效。');
        let verified;try{verified=checkedChecks(result.checks,p.commit);}catch{throw fail('E_SOURCE_INSPECT','源码初检结果无效。');}
        if (result.metadata.some(item=>!verified.evidence.some(sample=>sample.path===item.path && sample.bytes===item.bytes && sample.sha256===item.sha256)))
          throw fail('E_SOURCE_INSPECT','元数据与初检散列不一致。');
        p.inspection={commit:p.commit,checkedAt:new Date().toISOString(),files:result.metadata.map(x=>({path:x.path,bytes:x.bytes,sha256:x.sha256})),checks:verified,scope:'固定提交的有界静态初检；未运行或构建应用，不构成安全保证。'};delete p.build;
        if (!p.centerReview) {p.permissions=[...verified.facts.permissions];p.permissionSource='source_scan';}
        await snapshot.save();
        return {commit:p.commit,files:p.inspection.files,checks:verified,permissions:[...p.permissions],permissionSource:p.permissionSource||'unknown',review:{status:'unreviewed',commit:p.commit,summary:p.inspection.scope},installed:false};
      }
      if(!inspected)throw fail('E_SOURCE_INSPECT_REQUIRED','请先对固定提交执行源码检查。');
      if(!clear)throw fail('E_SOURCE_INSPECT_BLOCKED','初检存在阻断问题或未扫描范围，请修复并检查新固定提交。');
      delete p.build;await snapshot.save();
      const result=await this.sandbox.build(p);
      if(result?.commit!==p.commit||result.built!==true||result.installed!==false||!Array.isArray(result.artifacts)||result.artifacts.length!==1||result.artifacts[0]?.name!=='entry-default-unsigned.hap'||!Number.isSafeInteger(result.artifacts[0]?.bytes)||result.artifacts[0].bytes<1||!/^[a-f0-9]{64}$/.test(result.artifacts[0]?.sha256||''))throw fail('E_SANDBOX_OUTPUT','隔离构建结果无法核对。');
      p.buildSequence=(p.buildSequence||0)+1;p.build={commit:p.commit,built:true,builtAt:new Date().toISOString(),batchId:'B'+String(p.buildSequence).padStart(4,'0'),artifact:{name:result.artifacts[0].name,bytes:result.artifacts[0].bytes,sha256:result.artifacts[0].sha256}};p.buildHistory=[...(p.buildHistory||[]),p.build];await snapshot.save();
      return {commit:p.commit,built:true,installed:false,artifacts:[p.build.artifact],next:'隔离构建验证完成；临时产物已清理，受控签名安装尚未接通。'};
    }
    throw fail('E_CATALOG_OP','不支持该目录操作。');
  }
}

function execute(command,args,options={}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{...options,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',bytes=0,settled=false;
    const finish=(err,result)=>{if(settled)return;settled=true;clearTimeout(timer);err?reject(err):resolve(result);};
    const timer=setTimeout(()=>{child.kill();finish(fail('E_SANDBOX_TIMEOUT','隔离任务超时。'));},options.timeout||120000);
    const collect=(target,chunk)=>{bytes+=chunk.length;if(bytes>1024*1024){child.kill();finish(fail('E_SANDBOX_OUTPUT','隔离任务输出过大。'));}else if(target==='out')stdout+=chunk.toString('utf8');else stderr+=chunk.toString('utf8');};
    child.stdout.on('data',c=>collect('out',c)); child.stderr.on('data',c=>collect('err',c));child.on('error',()=>finish(fail('E_SANDBOX_UNAVAILABLE','隔离运行环境不可用。'))); child.on('close',code=>code===0?finish(null,{stdout,stderr}):finish(fail('E_SANDBOX_COMMAND','源码获取或隔离构建失败。')));
  });
}
async function readableSource(root) {
  let count=0;
  async function walk(dir){if(++count>20000)throw fail('E_SANDBOX_SOURCE','源码文件数量超限。');await fsp.chmod(dir,0o755);for(const entry of await fsp.readdir(dir,{withFileTypes:true})){if(entry.name==='.git')continue;const p=path.join(dir,entry.name),st=await fsp.lstat(p);if(st.isSymbolicLink())continue;if(st.isDirectory())await walk(p);else if(st.isFile()){if(++count>20000)throw fail('E_SANDBOX_SOURCE','源码文件数量超限。');await fsp.chmod(p,(st.mode&0o111)?0o755:0o644);}else throw fail('E_SANDBOX_SOURCE','源码包含不支持的文件。');}}
  await walk(root);
}
async function checkHap(h,st){
 const first=Buffer.alloc(4),tail=Buffer.alloc(Math.min(st.size,65557));if((await h.read(first,0,4,0)).bytesRead!==4||first.readUInt32LE(0)!==0x04034b50)throw Error();
 const at=st.size-tail.length;if((await h.read(tail,0,tail.length,at)).bytesRead!==tail.length)throw Error();let end=-1;for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){end=i;break;}
 if(end<0||tail.readUInt16LE(end+4)!==0||tail.readUInt16LE(end+6)!==0)throw Error();const count=tail.readUInt16LE(end+10),size=tail.readUInt32LE(end+12),offset=tail.readUInt32LE(end+16);if(count<1||count>10000||size>16*1024*1024||offset+size!==at+end)throw Error();
 const dir=Buffer.alloc(size);if((await h.read(dir,0,size,offset)).bytesRead!==size)throw Error();let pos=0,pack=false;for(let i=0;i<count;i++){if(pos+46>size||dir.readUInt32LE(pos)!==0x02014b50)throw Error();const n=dir.readUInt16LE(pos+28),x=dir.readUInt16LE(pos+30),c=dir.readUInt16LE(pos+32);if(pos+46+n+x+c>size)throw Error();if(dir.subarray(pos+46,pos+46+n).toString('utf8')==='pack.info')pack=true;pos+=46+n+x+c;}if(pos!==size||!pack)throw Error();
 const hash=crypto.createHash('sha256'),buf=Buffer.alloc(1024*1024);let cursor=0;while(cursor<st.size){const part=await h.read(buf,0,Math.min(buf.length,st.size-cursor),cursor);if(!part.bytesRead)throw Error();hash.update(buf.subarray(0,part.bytesRead));cursor+=part.bytesRead;}const after=await h.stat();if(after.size!==st.size||after.mtimeMs!==st.mtimeMs)throw Error();return hash.digest('hex');
}
async function retainArtifact(value,name,source,st,expectedHash){
 if(typeof value!=='string'||!path.isAbsolute(value))throw fail('E_SANDBOX_STORAGE','产物目录必须是已授权的绝对路径。');
 const root=path.resolve(value),parsed=path.parse(root);let current=parsed.root;
 try {for(const part of root.slice(parsed.root.length).split(path.sep).filter(Boolean)){current=path.join(current,part);const x=await fsp.lstat(current);if(x.isSymbolicLink()||!x.isDirectory())throw Error();}const x=await fsp.lstat(root);if(process.platform!=='win32'&&((x.mode&0o077)!==0||(typeof process.getuid==='function'&&x.uid!==process.getuid())))throw Error();
  const space=await fsp.statfs(root),available=space.bavail*space.bsize,reserve=Math.max(64*1024*1024,space.blocks*space.bsize*0.05);if(!Number.isFinite(available)||available-st.size<reserve)throw Error();
  const dir=await fsp.mkdtemp(path.join(root,'build-'));await fsp.chmod(dir,0o700);const target=path.join(dir,name);try{const out=await fsp.open(target,'wx',0o600);try{const b=Buffer.alloc(1024*1024),hash=crypto.createHash('sha256');let offset=0;while(offset<st.size){const n=await source.read(b,0,Math.min(b.length,st.size-offset),offset);if(!n.bytesRead)throw Error();hash.update(b.subarray(0,n.bytesRead));let written=0;while(written<n.bytesRead){const w=await out.write(b,written,n.bytesRead-written,offset+written);if(!w.bytesWritten)throw Error();written+=w.bytesWritten;}offset+=n.bytesRead;}await out.sync();const after=await source.stat();if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||hash.digest('hex')!==expectedHash)throw Error();}finally{await out.close();}return target;}catch(e){await fsp.rm(dir,{recursive:true,force:true});throw e;}
 }catch{throw fail('E_SANDBOX_STORAGE','无法在受控私有目录保留产物或可用空间不足。');}
}
class SandboxRunner {
  constructor({docker='docker',git='git',image=process.env.HARMONY_SANDBOX_IMAGE,command=execute,workspaceRoot,retainOutputDir,authorizeSource}={}) {this.docker=docker;this.git=git;this.image=image;this.command=command;this.workspaceRoot=workspaceRoot;this.retainOutputDir=retainOutputDir;this.authorizeSource=authorizeSource;}
  async withSource(project,fn) {
    const url=new URL(httpsUrl(project.repository,true));
    if(!['github.com','gitee.com','gitcode.com'].includes(url.hostname.toLowerCase())) throw fail('E_SOURCE_HOST','当前源码获取仅支持已配置的可信代码托管站点。');
    // GitCode's browser URL redirects; select its Git transport explicitly
    // while retaining the submitted source identity and redirect prohibition.
    const transportUrl=url.hostname==='gitcode.com'&&!url.pathname.replace(/\/$/,'').endsWith('.git')?
      url.toString().replace(/\/$/,'')+'.git':url.toString();
    if(!commit(project.commit))throw fail('E_PROJECT_INPUT','源码版本无效。');
    let authorization;
    if(project.access!==undefined) {
      const a=project.access;
      if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).sort().join(',')!=='accountId,deviceId,ownerId,platform,repositoryId'||
        !['github','gitcode','gitee'].includes(a.platform)||url.hostname!==({github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'})[a.platform]||
        !['accountId','deviceId','ownerId','repositoryId'].every(k=>typeof a[k]==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(a[k]))||typeof this.authorizeSource!=='function')
        throw fail('E_SOURCE_AUTH','源码访问授权不可用。');
      let grant;try {grant=await this.authorizeSource({...a},url.toString());} catch {throw fail('E_SOURCE_AUTH','源码访问授权不可用。');}
      if(!grant||grant.repository!==url.toString()||typeof grant.authorization!=='string'||
        !/^(?:Basic|Bearer) [A-Za-z0-9+/=_-]{1,8192}$/.test(grant.authorization))throw fail('E_SOURCE_AUTH','源码访问授权不可用。');
      authorization=grant.authorization;
    }
    const base=await fsp.mkdtemp(path.join(this.workspaceRoot||require('node:os').tmpdir(),'harmony-source-'));await fsp.chmod(base,0o700);
    try {
      const env={PATH:process.env.PATH||'',HOME:base,USERPROFILE:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https',GIT_LFS_SKIP_SMUDGE:'1'};
      if(process.platform==='win32'&&process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot;
      const common=['-c','core.hooksPath='+path.join(base,'no-hooks'),'-c','http.followRedirects=false','-c','credential.helper=','-c','protocol.file.allow=never'];
      const opts={cwd:base,env,timeout:120000};
      await this.command(this.git,[...common,'init','--quiet',...(project.commit.length===64?['--object-format=sha256']:[]),'source'],opts);
      // Git reads the header from its process environment only. It is never
      // written to repository config, arguments, the checkout or the sandbox.
      const fetchEnv=authorization?{...env,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.extraHeader',GIT_CONFIG_VALUE_0:'Authorization: '+authorization}:env;
      try {await this.command(this.git,[...common,'-C','source','fetch','--quiet','--depth=1','--no-tags',transportUrl,project.commit],{...opts,env:fetchEnv});}
      catch {throw fail('E_SANDBOX_COMMAND','源码获取或隔离构建失败。');}
      finally {authorization=undefined;}
      const result=await this.command(this.git,[...common,'-C','source','rev-parse','FETCH_HEAD^{commit}'],opts);
      if(result.stdout.trim().toLowerCase()!==project.commit)throw fail('E_SOURCE_COMMIT','拉取结果与固定提交不一致。');
      await this.command(this.git,[...common,'-C','source','checkout','--quiet','--detach',project.commit],opts);
      const root=path.join(base,'source');let current=root;
      for(const part of subpath(project.subPath||'').split('/').filter(Boolean)) {current=path.join(current,part);const st=await fsp.lstat(current);if(st.isSymbolicLink()||!st.isDirectory())throw fail('E_PROJECT_PATH','源码子目录包含符号链接或不存在。');}
      return await fn(current,root,base);
    } finally {await fsp.rm(base,{recursive:true,force:true});}
  }
  async withArchive(project,fn) {
    if(typeof fn!=='function'||!project?.access)throw fail('E_SOURCE_AUTH','私仓源码授权不可用。');
    const root=path.resolve(__dirname,'../../../../local/workspaces/git-source-inputs');
    await fsp.mkdir(root,{recursive:true,mode:0o700});
    let cursor=path.parse(root).root;for(const part of root.slice(cursor.length).split(path.sep).filter(Boolean)){cursor=path.join(cursor,part);const st=await fsp.lstat(cursor);if(st.isSymbolicLink()||!st.isDirectory())throw fail('E_SANDBOX_STORAGE','源码暂存目录不可用。');}
    const st=await fsp.lstat(root);if(process.platform!=='win32'&&((st.mode&0o077)||st.uid!==process.getuid()))throw fail('E_SANDBOX_STORAGE','源码暂存目录不可用。');
    const archive=path.join(root,crypto.randomBytes(32).toString('hex')+'.tar');
    try {return await this.withSource(project,async(_current,repositoryRoot,base)=>{
      const env={PATH:process.env.PATH||'',HOME:base,USERPROFILE:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https'};
      if(process.platform==='win32'&&process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot;
      await this.command(this.git,['-c','core.hooksPath='+path.join(base,'no-hooks'),'-C',repositoryRoot,'archive','--format=tar','-o',archive,project.commit],{cwd:base,env,timeout:120000});
      const before=await fsp.lstat(archive);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1024||before.size>64*1024*1024)throw fail('E_SANDBOX_SOURCE','源码归档大小或类型无效。');
      await fsp.chmod(archive,0o600);const handle=await fsp.open(archive,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let sha256;
      try{const actual=await handle.stat();if(actual.ino!==before.ino||actual.dev!==before.dev||actual.size!==before.size)throw Error();const hash=crypto.createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);const after=await handle.stat();if(after.size!==actual.size||after.mtimeMs!==actual.mtimeMs)throw Error();sha256=hash.digest('hex');}finally{await handle.close();}
      return fn({path:archive,sha256,bytes:before.size});
    });}finally{await fsp.unlink(archive).catch(()=>{});}
  }
  async inspect(project,{permissionsDeclared=true}={}) {
    return this.withSource(project,async(current,repositoryRoot)=>{
      const files=['AppScope/app.json5','entry/src/main/module.json5','README.md','LICENSE','LICENSE.txt']; const found=[], metadata=[];
      for(const relative of files){let cursor=current;let valid=true;for(const part of relative.split('/')){cursor=path.join(cursor,part);try{const st=await fsp.lstat(cursor);if(st.isSymbolicLink()){valid=false;break;}}catch{valid=false;break;}}if(valid){const st=await fsp.stat(cursor);if(st.isFile()&&st.size<=1024*1024){const contents=await fsp.readFile(cursor);found.push(relative);metadata.push({path:relative,bytes:contents.length,sha256:crypto.createHash('sha256').update(contents).digest('hex')});}}}
      const checks=await reviewSource({root:current,repositoryRoot,commit:project.commit,
        metadata:{permissions:permissionsDeclared?project.permissions:undefined,license:project.license}});
      return {commit:project.commit,files:found,metadata,checks,review:{status:'unreviewed',commit:project.commit,summary:'固定提交的有界静态初检，仍需人工复核。'},installed:false};
    });
  }
  async build(project) {
    const isId=typeof this.image==='string'&&/^sha256:[a-f0-9]{64}$/.test(this.image);
    const isDigest=typeof this.image==='string'&&/^[-a-z0-9./_:]+@sha256:[a-f0-9]{64}$/.test(this.image);
    if(!isId&&!isDigest)throw fail('E_SANDBOX_UNAVAILABLE','请配置固定摘要的隔离构建镜像。');
    let immutable;
    try {
      const result=await this.command(this.docker,['image','inspect','--format','{{json .}}',this.image],{timeout:10000});
      const detail=JSON.parse(result.stdout);
      if(!/^sha256:[a-f0-9]{64}$/.test(detail.Id||'')||(isId&&detail.Id!==this.image)||(isDigest&&(!Array.isArray(detail.RepoDigests)||!detail.RepoDigests.includes(this.image))))throw Error();
      immutable=detail.Id;
    } catch {throw fail('E_SANDBOX_UNAVAILABLE','Docker 镜像不可用或摘要不匹配。');}
    return this.withSource(project,async(current,_root,base)=>{
      const out=path.join(base,'output'); if (current.includes(',') || out.includes(',')) throw fail('E_SANDBOX_UNAVAILABLE','隔离目录路径不受支持。');
      await readableSource(current); await fsp.mkdir(out,{mode:0o777}); await fsp.chmod(out,0o777);
      await this.command(this.docker,['run','--rm','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128','--memory=2g','--cpus=2','--user','65534:65534','--tmpfs','/tmp:rw,noexec,nosuid,mode=1777','--mount',`type=bind,src=${current},dst=/source,readonly`,'--mount',`type=bind,src=${out},dst=/output`,'--workdir','/output',immutable,'/opt/harmony-sandbox/build','/source','/output'],{timeout:600000});
      const name='entry-default-unsigned.hap', f=path.join(out,name);let artifact,artifactPath;
      try {const before=await fsp.lstat(f);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||!Number.isSafeInteger(before.size)||before.size<22)throw Error();const h=await fsp.open(f,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const st=await h.stat();if(!st.isFile()||st.nlink!==1||st.ino!==before.ino||st.dev!==before.dev||st.size!==before.size)throw Error();const sha256=await checkHap(h,st);artifact={name,bytes:st.size,sha256};if(this.retainOutputDir)artifactPath=await retainArtifact(this.retainOutputDir,name,h,st,sha256);}finally{await h.close();}}catch{throw fail('E_SANDBOX_OUTPUT','隔离构建未产生可核对的未签名 HAP，或可用空间不足。');}
      return {commit:project.commit,built:true,installed:false,artifacts:[artifact],...(artifactPath?{artifactPath}:{}),next:'构建产物需经受控签名与设备交付验证。'};
    });
  }}
module.exports={CatalogService,SandboxRunner,checkedCenter,httpsUrl,subpath,assertCollectibleRepository};
