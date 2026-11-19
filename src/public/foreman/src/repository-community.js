'use strict';
// User-facing collaboration only. Listing decisions remain outside the personal node.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const fail=code=>Object.assign(new Error('协作操作未完成，请检查账号、仓库及操作记录。'),{code});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const name=v=>typeof v==='string'&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)&&v.length<=256;
const clip=(value,max)=>Buffer.from(String(value||''),'utf8').subarray(0,max).toString('utf8').replace(/\uFFFD$/,'');
const text=(v,max)=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);
const hosts={github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'};
function repositoryAddress(value){
 let u;try{u=new URL(value);}catch{throw fail('E_COMMUNITY_SOURCE');}
 const platform=Object.keys(hosts).find(k=>hosts[k]===u.hostname),fullName=u.pathname.replace(/^\//,'').replace(/\/$/,'').replace(/\.git$/,'');
 if(!platform||u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||!name(fullName))throw fail('E_COMMUNITY_SOURCE');
 return {platform,fullName};
}
function remoteView(raw,platform,fullName,kind){
 if(!raw||!text(raw.title,512)||!id(String(raw.number))||!raw.user||!id(String(raw.user.id)))throw fail('E_COMMUNITY_REMOTE');
 const state=raw.merged||raw.merged_at?'merged':['open','opened','reopened'].includes(raw.state)?'open':['closed','close'].includes(raw.state)?'closed':null;
 if(!state)throw fail('E_COMMUNITY_REMOTE');
 return {number:String(raw.number),kind,title:raw.title,body:typeof raw.body==='string'?clip(raw.body,6000):'',state,
   ...(platform==='gitcode'&&fullName==='shansjl/HesperCraft'&&kind==='issue'&&state==='open'&&Array.isArray(raw.labels)&&raw.labels.some(label=>(typeof label==='string'?label:label?.name)==='hespercraft:needs-information')?{reviewState:'needs_information'}:{}),
   requestMarker:typeof raw.body==='string'?raw.body.match(/<!-- hespercraft-request:[a-f0-9]{64} -->\s*$/)?.[0]?.trim():undefined,authorId:String(raw.user.id),url:'https://'+hosts[platform]+'/'+fullName+'/'+(kind==='pr'?(platform==='github'?'pull':'pulls'):'issues')+'/'+encodeURIComponent(raw.number),updatedAt:raw.updated_at||''};
}
class CommunityProvider {
 constructor(provider){this.p=provider;}
 endpoint(repo,kind,number){return '/repos/'+repo+'/'+(kind==='pr'?'pulls':'issues')+(number?'/'+encodeURIComponent(number):'');}
 async get(ctx,repo,kind,number){return remoteView(await this.p.request(ctx,'GET',this.endpoint(repo,kind,number)),ctx.platform,repo,kind);}
 async list(ctx,repo,kind,page=1){const r=await this.p.request(ctx,'GET',this.endpoint(repo,kind)+'?state=all&per_page=20&page='+page+'&sort=created&direction=desc');if(!Array.isArray(r)||r.length>20)throw fail('E_COMMUNITY_REMOTE');return r;}
 async create(p,marker){
  const {ctx,repository:r,action}=p;
  if(action==='fork')return {repository:this.p.repo(await this.p.request(ctx,'POST','/repos/'+r.fullName+'/forks',{},'write'))};
  if(action==='comment')return this.p.request(ctx,'POST',this.endpoint(r.fullName,p.kind==='pr'&&ctx.platform!=='github'?'pr':'issue',p.number)+'/comments',{body:p.body+'\n\n'+marker},'write');
  if(action==='close'){
   const endpoint=ctx.platform!=='github'&&p.kind!=='pr'?'/repos/'+r.fullName.split('/')[0]+'/issues/'+p.number:this.endpoint(r.fullName,p.kind,p.number);
   return this.p.request(ctx,'PATCH',endpoint,{repo:r.fullName.split('/')[1],title:p.title,state:ctx.platform==='gitcode'&&p.kind!=='pr'?'close':'closed'},'write');
  }
  const body={title:p.title,body:p.body+'\n\n'+marker,...(p.kind==='pr'?{head:p.headFullName===r.fullName?p.headBranch:(ctx.platform==='gitee'?p.headFullName:p.headFullName.split('/')[0])+':'+p.headBranch,base:p.baseBranch}:{})};
  const endpoint=p.kind!=='pr'&&ctx.platform!=='github'?'/repos/'+r.fullName.split('/')[0]+'/issues':this.endpoint(r.fullName,p.kind);
  if(p.kind!=='pr'&&ctx.platform!=='github')body.repo=r.fullName.split('/')[1];
  return this.p.request(ctx,'POST',endpoint,body,'write');
 }
 async comments(ctx,repo,kind,number,page=1){
  const actual=kind==='pr'&&ctx.platform!=='github'?'pr':'issue';
  const r=await this.p.request(ctx,'GET',this.endpoint(repo,actual,number)+'/comments?per_page=20&page='+page);
  if(!Array.isArray(r)||r.length>20)throw fail('E_COMMUNITY_REMOTE');return r;
 }
}
class RepositoryCommunity {
 constructor({directory,provider,sourceTarget,publicationTarget,catalog}){this.dir=path.resolve(directory);this.provider=provider;this.remote=new CommunityProvider(provider);this.sourceTarget=sourceTarget;this.publicationTarget=publicationTarget;this.catalog=catalog;this.tail=Promise.resolve();this.active=new Set();}
 read(){try{const s=fs.lstatSync(this.dir);if(!s.isDirectory()||s.isSymbolicLink())throw Error();const file=path.join(this.dir,'community.json'),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>8*1024*1024)throw Error();const d=JSON.parse(fs.readFileSync(file,'utf8'));if(d.version!==1||!Array.isArray(d.jobs)||!Array.isArray(d.previews))throw Error();return d;}catch(e){if(e.code==='ENOENT')return {version:1,jobs:[],previews:[]};throw fail('E_COMMUNITY_STORAGE');}}
 write(d){d.previews=d.previews.filter(p=>p.createdAt>Date.now()-3600000||d.jobs.some(j=>j.previewId===p.id&&['running','checking'].includes(j.state)));const bytes=JSON.stringify(d);if(Buffer.byteLength(bytes)>8*1024*1024-d.jobs.filter(j=>['running','checking'].includes(j.state)).length*24000)throw fail('E_COMMUNITY_STORAGE');fs.mkdirSync(this.dir,{recursive:true,mode:0o700});if(fs.lstatSync(this.dir).isSymbolicLink())throw fail('E_COMMUNITY_STORAGE');const f=path.join(this.dir,'.community-'+crypto.randomBytes(12).toString('hex'));let fd;try{fd=fs.openSync(f,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(f,path.join(this.dir,'community.json'));}finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(f);}catch{}}}
 scoped(req,v){return v.ownerId===req.ownerId&&v.deviceId===req.deviceId;}
 async locked(fn){const p=this.tail.then(fn,fn);this.tail=p.catch(()=>{});return p;}
 view(j){const result=j.result?structuredClone(j.result):undefined;if(result)delete result.requestMarker;if(result?.body)result.body=result.body.replace(/\n*<!-- hespercraft-request:[a-f0-9]{64} -->/g,'');return {id:j.id,requestId:j.requestId,state:j.state,action:j.action,parentId:j.parentId,appId:j.appId||'',sourceKey:j.sourceKey,platform:j.ctx.platform,fullName:j.repository.fullName,title:j.title||'',kind:j.kind,number:j.number||j.result?.number,updatedAt:j.updatedAt,errorCode:j.errorCode,result,listingAction:j.listingAction,stale:j.stale===true};}
 async handle(req){
  if(!id(req.ownerId)||!id(req.deviceId)||!id(req.requestId)||!req.args||Array.isArray(req.args))throw fail('E_COMMUNITY_INPUT');
  const a=req.args;
  if(req.op==='repositories.communityInfo'){const target=await this.sourceTarget(req);return {upstream:repositoryAddress(target.repository),binding:target.binding||null};}
  if(req.op==='repositories.communityPreview')return this.preview(req);
  if(req.op==='repositories.communitySubmit')return this.locked(()=>this.submit(req));
  if(req.op==='repositories.communityList'){
   const d=this.read(),items=d.jobs.filter(j=>this.scoped(req,j)&&!['comment','close'].includes(j.action)&&(!a.appId||j.appId===a.appId)&&(!a.repository||j.sourceKey===a.repository)).reverse();
   if(a.summaryOnly===true)return {communitySummary:{total:items.length,pending:items.filter(j=>['running','checking','failed'].includes(j.state)||j.state==='succeeded'&&j.result?.state==='open').length,checkedAt:Date.now(),scope:'saved_records'}};
   const cursor=a.offset||0;if(!Number.isSafeInteger(cursor)||cursor<0)throw fail('E_COMMUNITY_INPUT');const records=[];let next=cursor;while(next<items.length&&records.length<20){const record=this.view(items[next]);if(record.result)delete record.result.body;records.push(record);if(Buffer.byteLength(JSON.stringify(records))>14000){records.pop();break;}next++;}if(!records.length&&next<items.length)throw fail('E_COMMUNITY_REMOTE');return {records,hasMore:next<items.length,nextOffset:next,communitySummary:{total:items.length,pending:items.filter(j=>['running','checking','failed'].includes(j.state)||j.state==='succeeded'&&j.result?.state==='open').length,checkedAt:Date.now(),scope:'saved_records'}};
  }
  if(req.op==='repositories.communityStatus')return this.status(req);
  if(req.op==='repositories.publicationStatus'){
   const p=await this.publicationTarget(req,false),c=await this.catalog(),entry=c.entries.find(e=>e.repository.replace(/\.git$/,'')===p.repositoryUrl.replace(/\.git$/,'')&&(e.subPath||'')===p.subPath);
   return {publication:{appId:a.appId,fullName:p.binding.fullName,commit:p.binding.syncCommit||'',listed:!!entry,listedCommit:entry?.commit||'',stale:c.stale===true}};
  }
  throw fail('E_COMMUNITY_OP');
 }
 async preview(req){
  const a=req.args;let ctx,repository,sourceKey,appId=a.appId||'',action=a.action||'issue',kind=action==='pr'?'pr':'issue',title=a.title,body=a.text,extra={};
  if(['comment','close'].includes(action)){
   const job=this.read().jobs.find(j=>j.id===a.id&&this.scoped(req,j)&&j.state==='succeeded'&&j.result?.number);if(!job)throw fail('E_COMMUNITY_RECORD');
   ({ctx,repository,sourceKey,appId,kind}=job);const item=await this.remote.get(ctx,repository.fullName,kind,job.result.number),who=await this.provider.identity(ctx);
   if(action==='close'&&(item.authorId!==who.id||item.state!=='open'))throw fail('E_COMMUNITY_PERMISSION');
   title=item.title;extra={number:item.number,parentId:job.id};
  }else if(action==='listing'){
   if(!['create','update','withdraw'].includes(a.state))throw fail('E_COMMUNITY_INPUT');
   const p=await this.publicationTarget(req,a.state!=='withdraw');ctx=p.ctx;sourceKey=p.repositoryUrl;appId=a.appId;repository=await this.provider.get({...ctx,repositoryId:undefined},'shansjl/HesperCraft');
   const [account,source]=await Promise.all([this.provider.identity(ctx),this.provider.get(ctx,p.binding.fullName)]);
   if(source.fullName.split('/')[0]!==account.login&&source.permissions?.push!==true&&source.permissions?.admin!==true)throw fail('E_COMMUNITY_PERMISSION');
   const label={create:'首次收录',update:'更新收录',withdraw:'撤回收录'}[a.state];
   title='['+label+'] '+p.app.name;
   body='### 申请类型\n\n'+label+'\n\n### 源码仓库\n\n'+p.repositoryUrl+'\n\n### 工程目录\n\n'+(p.subPath||'.')+(a.state==='withdraw'?'':'\n\n### 目标版本\n\n'+p.commit)+'\n\n### 补充说明\n\n'+(typeof a.text==='string'?a.text.trim().slice(0,4000):'由长庚开物客户端提交');
   extra={listingAction:a.state,publication:p.snapshot};
  }else{
   if(!['issue','pr','fork'].includes(action))throw fail('E_COMMUNITY_INPUT');
   const target=await this.sourceTarget(req);const address=repositoryAddress(target.repository);sourceKey=target.repository;appId=target.appId||'';
   if(a.platform!==address.platform||!id(a.accountId))throw fail('E_COMMUNITY_ACCOUNT');ctx={ownerId:req.ownerId,platform:a.platform,accountId:a.accountId};repository=await this.provider.get(ctx,address.fullName);
   if(action==='fork'){title='创建 '+repository.fullName+' 的个人副本';body='在当前代码托管账号创建 Fork，保留上游来源。';}
   if(action==='pr'){
    const headFullName=a.fullName,headBranch=a.branch,baseBranch=a.ref||repository.defaultBranch;
    if(!name(headFullName)||headFullName===repository.fullName&&!headBranch||!text(headBranch,200))throw fail('E_COMMUNITY_INPUT');
    const identity=await this.provider.identity(ctx),head=await this.provider.get(ctx,headFullName);
    if(head.fullName.split('/')[0]!==identity.login&&head.permissions?.push!==true)throw fail('E_COMMUNITY_PERMISSION');
    // Both revisions are immutable in the preview; changed branches require a fresh confirmation.
    const base=await this.provider.resolve({...ctx,repositoryId:repository.id},repository.fullName,baseBranch),tip=await this.provider.resolve({...ctx,repositoryId:head.id},headFullName,headBranch);
    if(base.commit===tip.commit)throw fail('E_COMMUNITY_NO_CHANGES');
    const compare=await this.provider.request(ctx,'GET','/repos/'+repository.fullName+'/compare/'+encodeURIComponent(baseBranch)+'...'+encodeURIComponent(headFullName===repository.fullName?headBranch:(ctx.platform==='gitee'?headFullName:headFullName.split('/')[0])+':'+headBranch));
    if(!Array.isArray(compare.files)||!compare.files.length)throw fail('E_COMMUNITY_NO_CHANGES');
    extra={headFullName,headBranch,baseBranch,baseCommit:base.commit,headCommit:tip.commit,headRepositoryId:head.id,files:compare.files.slice(0,10).map(f=>({path:String(f.filename||f.new_path||f.path||'').slice(0,200),status:String(f.status||'modified').slice(0,30)})),fileCount:compare.files.length};
   }
  }
  if(!text(title,200)||action!=='close'&&(!text(body,5000)||Buffer.byteLength(body)>12000))throw fail('E_COMMUNITY_INPUT');
  const identity=await this.provider.identity(ctx);ctx={...ctx,repositoryId:repository.id};
  const p={id:crypto.randomUUID(),ownerId:req.ownerId,deviceId:req.deviceId,ctx,repository,identity,action,kind,title,body:body||'',sourceKey,appId,createdAt:Date.now(),...extra};
  await this.locked(()=>{const d=this.read();d.previews.push(p);this.write(d);});
  return {communityPreview:{previewId:p.id,action,kind,title,body:p.body,fullName:repository.fullName,platform:ctx.platform,login:identity.login,number:p.number,headFullName:p.headFullName,headBranch:p.headBranch,baseBranch:p.baseBranch,headCommit:p.headCommit,baseCommit:p.baseCommit,files:p.files,fileCount:p.fileCount,listingAction:p.listingAction}};
 }
 async validate(p,req){
  const who=await this.provider.identity(p.ctx);if(who.id!==p.identity.id)throw fail('E_COMMUNITY_IDENTITY');
  await this.provider.get(p.ctx,p.repository.fullName);
  if(p.action==='listing'){const current=await this.publicationTarget({...req,args:{appId:p.appId}},p.listingAction!=='withdraw');if(hash(current.snapshot)!==hash(p.publication))throw fail('E_COMMUNITY_CHANGED');}
  if(p.kind==='pr'&&p.action==='pr'){
   const base=await this.provider.resolve(p.ctx,p.repository.fullName,p.baseBranch),head=await this.provider.resolve({...p.ctx,repositoryId:p.headRepositoryId},p.headFullName,p.headBranch);
   if(base.commit!==p.baseCommit||head.commit!==p.headCommit)throw fail('E_COMMUNITY_CHANGED');
  }
 }
 async submit(req){
  const d=this.read(),a=req.args,inputHash=hash(a),existing=d.jobs.find(j=>this.scoped(req,j)&&j.requestId===req.requestId);
  if(existing){if(existing.inputHash!==inputHash)throw fail('E_COMMUNITY_REQUEST_CONFLICT');return {record:this.view(existing)};}
  const p=d.previews.find(p=>this.scoped(req,p)&&p.id===a.previewId&&p.createdAt>Date.now()-3600000);if(!p)throw fail('E_COMMUNITY_PREVIEW');
  const fingerprint=hash([p.ctx.platform,p.ctx.accountId,p.repository.id,p.action,p.number,p.title,p.body,p.headCommit,p.baseCommit,p.publication]);
  const duplicate=d.jobs.find(j=>this.scoped(req,j)&&(j.previewId===p.id||j.fingerprint===fingerprint&&j.state!=='failed'));if(duplicate)return {record:this.view(duplicate)};
  await this.validate(p,req);
  const j={...p,id:crypto.randomUUID(),previewId:p.id,requestId:req.requestId,inputHash,fingerprint,state:'running',updatedAt:Date.now()};j.marker='<!-- hespercraft-request:'+hash([req.ownerId,req.deviceId,req.requestId])+' -->';
  const latest=this.read();latest.jobs.push(j);this.write(latest);this.active.add(j.id);
  try{
   const raw=await this.remote.create(p,j.marker);
   if(p.action==='fork'){
    j.expectedRepository=raw.repository;
    const current=this.read(),index=current.jobs.findIndex(x=>x.id===j.id);current.jobs[index]=j;this.write(current);
    const repo=await this.provider.get({...p.ctx,repositoryId:raw.repository.id},raw.repository.fullName);if(repo.fullName.split('/')[0]!==p.identity.login)throw fail('E_COMMUNITY_IDENTITY');j.result={repository:repo};
   }else if(p.action==='comment'){
    if(String(raw.user?.id)!==p.identity.id||typeof raw.body!=='string'||!raw.body.includes(j.marker))throw fail('E_COMMUNITY_REMOTE');j.result={number:p.number,kind:p.kind,title:p.title,state:'commented'};
   }else{
    const number=p.number||String(raw.number||'');if(!id(number))throw fail('E_COMMUNITY_REMOTE');const read=await this.remote.get(p.ctx,p.repository.fullName,p.kind,number);
    if(p.action==='close'?read.state!=='closed':read.authorId!==p.identity.id||read.requestMarker!==j.marker)throw fail('E_COMMUNITY_REMOTE');j.result=read;
   }
   j.state='succeeded';
  }catch(e){j.state=!j.expectedRepository&&['E_REPOSITORY_AUTH','E_REPOSITORY_FORBIDDEN','E_REPOSITORY_CONFLICT','E_REPOSITORY_NOT_FOUND'].includes(e.code)?'failed':'checking';j.errorCode=/^E_[A-Z0-9_]+$/.test(e.code||'')?e.code:'E_COMMUNITY_REMOTE';}
  finally{this.active.delete(j.id);j.updatedAt=Date.now();const data=this.read(),i=data.jobs.findIndex(x=>x.id===j.id);data.jobs[i]=j;this.write(data);}
  return {record:this.view(j)};
 }
 async status(req){
  return this.locked(async()=>{
   const d=this.read(),j=d.jobs.find(j=>this.scoped(req,j)&&(req.args.id?j.id===req.args.id:j.requestId===req.args.requestId));if(!j)throw fail('E_COMMUNITY_RECORD');
   try{
    if(j.state==='succeeded'&&j.result?.number&& !['comment','close'].includes(j.action)){
     j.result=await this.remote.get(j.ctx,j.repository.fullName,j.kind,j.result.number);j.stale=false;
    }else if(['running','checking'].includes(j.state)&&!this.active.has(j.id)){
     j.state='checking';let found;
     if(j.action==='close'){const r=await this.remote.get(j.ctx,j.repository.fullName,j.kind,j.number);if(r.state==='closed')found=r;}
     else if(j.action==='fork'){
      if(j.expectedRepository){const repo=await this.provider.get({...j.ctx,repositoryId:j.expectedRepository.id},j.expectedRepository.fullName);if(repo.fullName.split('/')[0]===j.identity.login)found={repository:repo};}
      // Without the acknowledged repository ID, never attribute a pre-existing fork to this request.
      else j.errorCode='E_COMMUNITY_FORK_CHECK';
     }else for(let page=1;page<=5;page++){
      const rows=j.action==='comment'?await this.remote.comments(j.ctx,j.repository.fullName,j.kind,j.number,page):await this.remote.list(j.ctx,j.repository.fullName,j.kind,page);
      const r=rows.find(r=>String(r.user?.id)===j.identity.id&&typeof r.body==='string'&&r.body.includes(j.marker));
      if(r){found=j.action==='comment'?{number:j.number,kind:j.kind,title:j.title,state:'commented'}:remoteView(r,j.ctx.platform,j.repository.fullName,j.kind);break;}if(rows.length<20)break;
     }
     if(found){j.result=found;j.state='succeeded';delete j.errorCode;}
    }
    j.updatedAt=Date.now();
   }catch(e){j.stale=true;j.errorCode=e.code||'E_COMMUNITY_REMOTE';}
   this.write(d);
   const result={record:{...this.view(j),stale:j.stale===true},comments:[]};
   if(j.result?.number&&!['comment','close'].includes(j.action))try{const rows=await this.remote.comments(j.ctx,j.repository.fullName,j.kind,j.result.number);result.comments=rows.slice(0,4).map(r=>({body:clip(r.body,1000),author:String(r.user?.login||''),createdAt:r.created_at||''}));result.hasMore=rows.length===20;}catch{result.commentsUnavailable=true;}
   return result;
  });
 }
}
module.exports={RepositoryCommunity,CommunityProvider,repositoryAddress};
