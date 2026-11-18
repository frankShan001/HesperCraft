const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {CatalogService}=require('../src');
test('repository rankings use verified platform counts, cache per repository, and retain unknown counts',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'repo-metrics-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const {RepositoryMetrics,repositoryKey}=require('../src/repository-metrics');let offline=false,calls=0;
 const metrics=new RepositoryMetrics({directory:root,fetch:async(url)=>{calls++;if(offline||url.includes('/missing/'))throw Error();if(url.includes('/stargazers'))return {body:[{}],headers:{total_count:'706'}};return {download_statistics_history_total:152,download_statistics_total:132};}});
 const entries=[{id:'a',repository:'https://gitcode.com/team/repo.git',commit:'a'.repeat(40)},{id:'b',repository:'https://gitcode.com/team/repo',commit:'a'.repeat(40)},{id:'c',repository:'https://gitcode.com/missing/repo',commit:'a'.repeat(40)}];
 const rows=await metrics.all(entries);assert.equal(rows[0].repositoryMetrics.stars,706);assert.equal(rows[1].repositoryMetrics.downloads,152);assert.equal(rows[2].repositoryMetrics.downloads,null);assert.equal(calls,4);
 await metrics.all(entries);assert.equal(calls,4);offline=true;const stale=await metrics.all(entries,{force:true});assert.equal(stale[0].repositoryMetrics.downloads,152);assert.equal(stale[0].repositoryMetrics.stale,true);assert.equal(stale[2].repositoryMetrics.stars,null);
 assert.equal(repositoryKey('https://gitcode.com@evil.test/team/repo'),null);assert.equal(repositoryKey('https://gitcode.com/team/repo?token=private'),null);
 const service=new CatalogService({directory:root});service.center=async()=>({entries,stale:false});service.metrics=metrics;
 const key=require('node:crypto').createHash('sha256').update(JSON.stringify([entries[0].repository,entries[0].commit,''])).digest('hex');await fs.mkdir(path.join(root,'details-cache'));await fs.writeFile(path.join(root,'details-cache',key+'.json'),JSON.stringify({key,material:{repository:entries[0].repository,commit:entries[0].commit,detailSchema:1,iconDataUri:'cached-artwork'}}));
 const ranked=await service.handle({ownerId:'o',deviceId:'d',requestId:'ranking',op:'catalog.ranking',args:{metric:'downloads'}});assert.deepEqual(ranked.items.map(x=>x.id),['a','b']);assert.equal(ranked.unavailableCount,1);assert.equal(ranked.items[0].rank,1);
 assert.equal(ranked.items[0].iconDataUri,'cached-artwork');assert.equal(ranked.items[1].iconDataUri,undefined);
});
test('parallel home categories share one fetch; manual refresh sees removal; offline retains the last verified list',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'catalog-cache-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const commit='a'.repeat(40),entry={id:'a',name:'Game',summary:'Game',repository:'https://gitcode.com/example/game',commit,permissions:[],license:'MIT',review:{status:'unreviewed',commit,summary:''}};
 let calls=0,feed={version:1,entries:[entry]},offline=false;
 const service=new CatalogService({directory:root,centerUrl:'https://example.org/catalog.json',fetch:async()=>{
  calls++;await new Promise(resolve=>setTimeout(resolve,20));if(offline)throw Error('offline');return {status:200,body:feed};
 }});
 const pages=await Promise.all(Array.from({length:7},()=>service.center()));assert.equal(calls,1);assert(pages.every(p=>p.entries.length===1));
 await service.center();assert.equal(calls,1);
 feed={version:1,entries:[]};assert.equal((await service.center({force:true})).entries.length,0);assert.equal(calls,2);
 offline=true;assert.equal((await service.center({force:true})).stale,true);assert.equal((await service.center()).entries.length,0);assert.equal(calls,3);
});

test('recent admissions page by first publication, cap at 100 and reject a changed snapshot',async()=>{
 const service=new CatalogService({directory:os.tmpdir()});
 const entries=Array.from({length:125},(_,i)=>({id:'app-'+i,name:'App '+i,commit:'a'.repeat(40),repository:'https://github.com/test/app'+i,
   publishedAt:new Date(1700000000000+i*1000).toISOString(),updatedAt:new Date(1800000000000-i*1000).toISOString()}));
 service.center=async()=>({entries,stale:true});
 const request=args=>service.handle({ownerId:'owner',deviceId:'device',requestId:'read',op:'catalog.ranking',args:{metric:'recent',...args}});
 let result=await request({});const firstCursor=result.nextCursor;
 assert.equal(result.items.length,20);assert.equal(result.items[0].id,'app-124');assert.equal(result.stale,true);
 const all=result.items.slice();
 while(result.hasMore){result=await request({cursor:result.nextCursor});all.push(...result.items);}
 assert.equal(all.length,100);assert.equal(new Set(all.map(x=>x.id)).size,100);assert.equal(all.at(-1).id,'app-25');
 entries.pop();
 await assert.rejects(request({cursor:firstCursor}),{code:'E_PAGE'});
});
test('historic untyped public entries recover fixed-source type and first listing date; favorites are reversible',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'market-listings-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const centerFile=path.resolve(__dirname,'../../../../apps/catalog.json');
 const service=new CatalogService({directory,centerFile});
 const request=(op,args)=>service.handle({ownerId:'owner',deviceId:'device',requestId:'read',op,args});
 const legacy=Object.entries(require('../data/legacy-listings.json'))[0];
 const entry={id:legacy[0],...legacy[1],name:'测试',summary:'搜索词',permissions:[],license:'MIT',review:{status:'unreviewed',commit:legacy[1].commit,summary:''}};
 delete entry.publishedAt;delete entry.bundleType;
 const fixture=path.join(directory,'feed.json');await fs.writeFile(fixture,JSON.stringify({version:1,entries:[entry]}));service.centerFile=fixture;
 const items=(await request('catalog.list',{bundleType:legacy[1].bundleType,query:'搜索词'})).items;
 assert.equal(items.length,1);assert.equal(items[0].publishedAt,legacy[1].publishedAt);
 assert.equal((await request('catalog.list',{bundleType:legacy[1].bundleType==='app'?'atomicService':'app'})).items.length,0);
 for(const enabled of [true,true,false,false]){
   assert.equal((await request('catalog.favorite',{id:entry.id,enabled})).isCollected,enabled);
   assert.equal((await request('catalog.get',{id:entry.id})).isCollected,enabled);
 }
});

test('all rankings retain device actions and contiguous cursors when artwork exceeds the page budget',async()=>{
 const entries=Array.from({length:27},(_,i)=>({id:'app-'+i,name:'App '+i,repository:'https://github.com/test/app'+i,
   commit:'a'.repeat(40),publishedAt:new Date(1700000000000-i*1000).toISOString(),iconDataUri:'data:image/png;base64,'+'A'.repeat(12000),
   repositoryMetrics:{stars:100-i,downloads:200-i}}));
 const service=new CatalogService({directory:os.tmpdir(),rankingState:async items=>items.map(item=>({...item,
   library:{installation:{state:'installed'},canOpen:true,appId:'installed-'+item.id}}))});
 service.center=async()=>({entries});service.metrics={all:async()=>entries};
 for(const metric of ['recent','stars','downloads']) {
   let cursor;const ids=[];
   do {
     const r=await service.handle({ownerId:'owner',deviceId:'device',requestId:'page',op:'catalog.ranking',args:{metric,cursor}});
     assert(Buffer.byteLength(JSON.stringify(r))<22*1024);
     assert(r.items.every(x=>x.library.canOpen && x.library.appId==='installed-'+x.id));
     ids.push(...r.items.map(x=>x.id));cursor=r.hasMore?r.nextCursor:null;
   } while(cursor);
   assert.deepEqual(ids,entries.map(x=>x.id));
 }
});
