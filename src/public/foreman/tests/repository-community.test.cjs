'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {RepositoryCommunity,CommunityProvider,repositoryAddress}=require('../src/repository-community');
const {RepositoryProvider}=require('../src/repository-provider');
function fixture(t,platform='gitcode'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'community-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const remote=[],comments=[],calls=[],commits={main:'a'.repeat(40),feature:'b'.repeat(40)};let timeout=false,author='42';
 const provider={
  identity:async()=>({id:'42',login:'alice'}),get:async(ctx,name)=>({id:name==='shansjl/HesperCraft'?'center':'repo',fullName:name,private:false,defaultBranch:'main',permissions:{push:true}}),
  resolve:async(ctx,name,ref)=>({commit:commits[ref],repository:await provider.get(ctx,name)}),repo:r=>r,
  request:async(ctx,method,url,body)=>{
   calls.push({method,url,body});
   if(url.includes('/compare/'))return {files:[{filename:'entry/src/main/ets/pages/Index.ets',status:'modified'}]};
   if(url.endsWith('/forks'))return {id:'fork',fullName:'alice/app',private:false,defaultBranch:'main'};
   if(method==='POST'&&url.endsWith('/comments')){const r={id:1,user:{id:author,login:'alice'},body:body.body};comments.push(r);if(timeout)throw Object.assign(Error(),{code:'E_REPOSITORY_NETWORK'});return r;}
   if(method==='POST'){const r={number:platform==='github'||url.endsWith('/pulls')?1:'IABC1',title:body.title,body:body.body,user:{id:author,login:'alice'},state:'open'};remote.push(r);if(timeout)throw Object.assign(Error(),{code:'E_REPOSITORY_NETWORK'});return r;}
   if(method==='PATCH'){remote[0].state='closed';return remote[0];}
   if(url.includes('/comments?'))return comments;
   if(url.includes('state=all'))return remote;
   return remote.find(r=>url.endsWith('/'+r.number));
  }
 };
 let snapshot={appId:'app',commit:'a'.repeat(40)};
 const service=new RepositoryCommunity({directory:root,provider,sourceTarget:async req=>{assert.equal(req.args.appId,'app');return {appId:'app',repository:'https://'+({gitcode:'gitcode.com',github:'github.com',gitee:'gitee.com'})[platform]+'/upstream/app.git'};},
  publicationTarget:async()=>({ctx:{ownerId:'owner',platform:'gitcode',accountId:'account',repositoryId:'repo'},binding:{fullName:'alice/app',syncCommit:snapshot.commit},app:{name:'我的应用'},repositoryUrl:'https://gitcode.com/alice/app.git',subPath:'',commit:snapshot.commit,snapshot}),catalog:async()=>({entries:[]})});
 const req=(op,args,requestId='read')=>({ownerId:'owner',deviceId:'device',requestId,op:'repositories.'+op,args});
 const preview=async(action='issue',rest={})=>(await service.handle(req('communityPreview',{appId:'app',platform,accountId:'account',action,title:'建议标题',text:'重现步骤',...rest}))).communityPreview;
 return {service,provider,req,preview,calls,remote,comments,commits,setTimeout:v=>timeout=v,setAuthor:v=>author=v,setSnapshot:v=>snapshot=v};
}
test('source addresses reject lookalikes, credentials and arbitrary hosts',()=>{
 assert.deepEqual(repositoryAddress('https://gitee.com/alice/app.git'),{platform:'gitee',fullName:'alice/app'});
 for(const url of ['http://github.com/a/b','https://github.com.evil/a/b','https://token@github.com/a/b','https://github.com/a/b?token=x','https://github.com/a/b/tree/main'])assert.throws(()=>repositoryAddress(url),{code:'E_COMMUNITY_SOURCE'});
});
for(const platform of ['github','gitcode','gitee'])test(platform+' native issue preview, durable submit and readback',async t=>{
 const f=fixture(t,platform),p=await f.preview();assert.equal(f.remote.length,0);assert.equal(p.fullName,'upstream/app');
 const req=f.req('communitySubmit',{previewId:p.previewId},'write-1'),result=await f.service.handle(req);assert.equal(result.record.state,'succeeded');assert.equal(f.remote.length,1);
 assert.equal((await f.service.handle(req)).record.id,result.record.id);assert.equal(f.remote.length,1);
 const duplicate=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'write-2'));assert.equal(duplicate.record.id,result.record.id);assert.equal(f.remote.length,1);
 await assert.rejects(f.service.handle(f.req('communitySubmit',{previewId:'different'},'write-1')),{code:'E_COMMUNITY_REQUEST_CONFLICT'});
 assert.equal((await f.service.handle({...f.req('communityList',{}),deviceId:'other'})).records.length,0);
 await assert.rejects(f.service.handle({...f.req('communityStatus',{id:result.record.id}),ownerId:'other'}),{code:'E_COMMUNITY_RECORD'});
 const endpoint=f.calls.find(c=>c.method==='POST');assert.equal(endpoint.url,platform==='github'?'/repos/upstream/app/issues':'/repos/upstream/issues');
 if(platform!=='github')assert.equal(endpoint.body.repo,'app');
});
test('lost response is reconciled after restart without repeating POST',async t=>{
 const f=fixture(t),p=await f.preview();f.setTimeout(true);const submitted=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'uncertain'));
 assert.equal(submitted.record.state,'checking');const restarted=new RepositoryCommunity({directory:f.service.dir,provider:f.provider});
 const checked=await restarted.handle(f.req('communityStatus',{requestId:'uncertain'}));assert.equal(checked.record.state,'succeeded');assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
});
test('a marker belonging to another author cannot reconcile an uncertain write',async t=>{
 const f=fixture(t),p=await f.preview();f.setTimeout(true);f.setAuthor('attacker');const r=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'uncertain'));
 assert.equal((await f.service.handle(f.req('communityStatus',{id:r.record.id}))).record.state,'checking');
});
test('PR compares immutable revisions and rejects changed or empty branches',async t=>{
 const f=fixture(t),p=await f.preview('pr',{fullName:'alice/app',branch:'feature'});assert.equal(p.headCommit,'b'.repeat(40));assert.equal(p.fileCount,1);
 f.commits.feature='c'.repeat(40);await assert.rejects(f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'pr-write')),{code:'E_COMMUNITY_CHANGED'});assert.equal(f.remote.length,0);
 f.commits.feature=f.commits.main;await assert.rejects(f.preview('pr',{fullName:'alice/app',branch:'feature'}),{code:'E_COMMUNITY_NO_CHANGES'});
});
for(const platform of ['github','gitcode','gitee'])test(platform+' PR submission uses its platform head syntax and verified readback',async t=>{
 const f=fixture(t,platform),p=await f.preview('pr',{fullName:'alice/app',branch:'feature'});
 const r=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'pr'));
 assert.equal(r.record.state,'succeeded');assert.equal(r.record.result.kind,'pr');assert.equal(r.record.result.requestMarker,undefined);
 const post=f.calls.find(c=>c.method==='POST');assert.equal(post.body.head,platform==='gitee'?'alice/app:feature':'alice:feature');assert.equal(post.body.base,'main');
 const close=await f.preview('close',{id:r.record.id});await f.service.handle(f.req('communitySubmit',{previewId:close.previewId},'close-pr'));
 assert.equal(f.calls.find(c=>c.method==='PATCH').body.state,'closed');
});
test('publication produces canonical form fields and keeps submission separate from listing',async t=>{
 const f=fixture(t),p=await f.preview('listing',{state:'create'});assert.equal(p.fullName,'shansjl/HesperCraft');assert.match(p.body,/### 申请类型\n\n首次收录/);assert.match(p.body,/### 工程目录\n\n\./);assert.match(p.body,/### 目标版本\n\na{40}/);
 const r=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'listing'));assert.equal(r.record.state,'succeeded');
 assert.equal((await f.service.handle(f.req('publicationStatus',{appId:'app'}))).publication.listed,false);
 await assert.rejects(f.preview('listing',{state:'update'}),{code:'E_COMMUNITY_INPUT'});
 const p2=await f.preview('listing',{state:'create',text:'补充说明'});
 f.setSnapshot({appId:'app',commit:'b'.repeat(40)});await assert.rejects(f.service.handle(f.req('communitySubmit',{previewId:p2.previewId},'listing-changed')),{code:'E_COMMUNITY_CHANGED'});
 const withdrawn=await f.preview('listing',{state:'withdraw'});assert.doesNotMatch(withdrawn.body,/### 目标版本/);
});
test('tracked suggestions support confirmed replies and close with author checks',async t=>{
 const f=fixture(t),p=await f.preview(),r=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'issue'));
 const comment=await f.preview('comment',{id:r.record.id,text:'补充信息'});assert.equal(f.comments.length,0);
 await f.service.handle(f.req('communitySubmit',{previewId:comment.previewId},'comment'));assert.equal(f.comments.length,1);
 const close=await f.preview('close',{id:r.record.id});await f.service.handle(f.req('communitySubmit',{previewId:close.previewId},'close'));
 assert.equal((await f.service.handle(f.req('communityStatus',{id:r.record.id}))).record.result.state,'closed');
 assert.ok(f.calls.some(c=>c.method==='PATCH'&&c.url==='/repos/upstream/issues/IABC1'));
});
test('Gitee credentials remain in Authorization header on the correct API host',async()=>{
 const p=new RepositoryProvider({resolveCredential:async()=>({accountId:'account',platform:'gitee',token:'test-only',remoteUserId:'42'}),fetchImpl:async(url,opts)=>{assert.equal(url,'https://gitee.com/api/v5/user');assert.equal(opts.headers.Authorization,'Bearer test-only');return {ok:true,text:async()=>JSON.stringify({id:42,login:'alice'})};}});
 assert.equal((await p.identity({ownerId:'owner',platform:'gitee',accountId:'account'})).login,'alice');
});
test('listing and development relations stay independent through WorkspaceApi',async t=>{
 const {createWorkspaceApi}=require('../src/workspace-api'),root=fs.mkdtempSync(path.join(os.tmpdir(),'publication-api-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const scope={ownerId:'owner',deviceId:'device'},app={appId:'app',name:'应用',versionCode:1000001},commit='a'.repeat(40);
 const provider={get:async(ctx,fullName)=>({id:ctx.repositoryId||'center',fullName,private:false,defaultBranch:'main',permissions:{push:true}}),credential:async()=>({token:'fixture',login:'alice'}),identity:async()=>({id:'42',login:'alice'})};
 const api=createWorkspaceApi({store:{directory:root,list:()=>[]},profile:scope,sessionService:{},configLoader:()=>({workspaceRoot:root}),registryFactory:()=>({get:(id,actor)=>{assert.equal(id,'app');assert.deepEqual(actor,scope);return app;}}),repositoryProviderFactory:()=>provider,repositoryGitCommand:async()=>commit+'\trefs/heads/main',catalogFactory:()=>({center:async()=>({entries:[]})})});
 const req=(op,args)=>({...scope,requestId:'request',op:'repositories.'+op,args});
 await api.handle(req('bind',{appId:'app',platform:'github',accountId:'dev-account',repositoryId:'dev-repo',fullName:'alice/development',subPath:'',branch:'main'}));
 await assert.rejects(api.handle(req('publicationStatus',{appId:'app'})),{code:'E_PUBLICATION_REPOSITORY'});
 await api.handle(req('releaseBind',{appId:'app',platform:'gitcode',accountId:'public-account',repositoryId:'public-repo',fullName:'alice/publication',subPath:'',branch:'main'}));
 assert.equal((await api.handle(req('binding',{appId:'app'}))).binding.platform,'github');
 assert.equal((await api.handle(req('releaseBinding',{appId:'app'}))).binding.fullName,'alice/publication');
 assert.equal((await api.handle(req('publicationStatus',{appId:'app'}))).publication.fullName,'alice/publication');
 await assert.rejects(api.handle(req('releaseCreate',{platform:'github',private:false})),{code:'E_PUBLICATION_REPOSITORY'});
 await assert.rejects(api.handle(req('releaseCreate',{platform:'gitcode',private:true})),{code:'E_PUBLICATION_PUBLIC_SOURCE'});
});
test('long multilingual previews and record pages fit the wire budget',async t=>{
 const {encode,parseWorkspace}=require('../src/wire'),f=fixture(t),body='建'.repeat(3800);
 const p=await f.preview('issue',{text:body});assert.ok(Buffer.byteLength(encode('WORKSPACE_RESULT',{data:{communityPreview:p}}))<24576);
 assert.equal(parseWorkspace(JSON.stringify({...f.req('communityPreview',{text:body}),version:1})).args.text,body);
 const r=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'long'));assert.equal(r.record.state,'succeeded');
 const list=await f.service.handle(f.req('communityList',{}));assert.equal(list.records[0].result.body,undefined);assert.ok(Buffer.byteLength(encode('WORKSPACE_RESULT',{data:list}))<24576);
});


test('follow-up count covers all saved pages and remains scoped without remote writes',async t=>{
 const f=fixture(t);const data=f.service.read();
 data.jobs=Array.from({length:45},(_,i)=>({id:'job'+i,ownerId:i===44?'another':'owner',deviceId:'device',state:i<30?'checking':'succeeded',action:'issue',result:{state:'closed'}}));f.service.write(data);
 const result=await f.service.handle(f.req('communityList',{summaryOnly:true}));assert.equal(result.communitySummary.total,44);assert.equal(result.communitySummary.pending,30);assert.equal(f.calls.length,0);
});

test('needs-information is a structured open issue label from the official listing repository only',async()=>{
 const raw={number:'I1',title:'Application',body:'need more information',state:'open',user:{id:'42'},labels:[{name:'hespercraft:needs-information'}]};
 const remote=new CommunityProvider({request:async()=>structuredClone(raw)});
 assert.equal((await remote.get({platform:'gitcode'},'shansjl/HesperCraft','issue','I1')).reviewState,'needs_information');
 assert.equal((await remote.get({platform:'gitcode'},'other/clone','issue','I1')).reviewState,undefined);
 raw.labels=[];assert.equal((await remote.get({platform:'gitcode'},'shansjl/HesperCraft','issue','I1')).reviewState,undefined);
 raw.labels=['hespercraft:needs-information'];raw.state='closed';assert.equal((await remote.get({platform:'gitcode'},'shansjl/HesperCraft','issue','I1')).reviewState,undefined);
});

test('cached tracking records preserve stale status when the remote refresh fails',async t=>{
 const f=fixture(t),p=await f.preview(),submitted=await f.service.handle(f.req('communitySubmit',{previewId:p.previewId},'stale-read'));
 f.provider.request=async()=>{throw Object.assign(Error(),{code:'E_REPOSITORY_NETWORK'});};
 assert.equal((await f.service.handle(f.req('communityStatus',{id:submitted.record.id}))).record.stale,true);
 assert.equal((await f.service.handle(f.req('communityList',{}))).records[0].stale,true);
});

test('GitHub Star confirms the selected account state after each idempotent write',async()=>{
 const {RepositoryProvider}=require('../src/repository-provider');
 const ctx={platform:'github',accountId:'account',ownerId:'owner'};let active=false;
 const provider=new RepositoryProvider({resolveCredential:async()=>({...ctx,token:'fixture'}),fetchImpl:async(url,options)=>{
   if(url.endsWith('/repos/team/demo'))return Response.json({id:1,full_name:'team/demo',private:false});
   assert.equal(url,'https://api.github.com/user/starred/team/demo');
   if(options.method==='PUT')active=true;
   if(options.method==='DELETE')active=false;
   return new Response(null,{status:options.method==='GET'&&!active?404:204});
 }});
 assert.deepEqual(await provider.star(ctx,'team/demo'),{starred:false});
 for(const enabled of [true,true,false,false])assert.deepEqual(await provider.star(ctx,'team/demo',enabled),{starred:enabled});
 await assert.rejects(provider.star(ctx,'../demo',true),{code:'E_REPOSITORY_INPUT'});
});
