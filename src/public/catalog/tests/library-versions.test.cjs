'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {CatalogService}=require('../src');const checks=require('./checks-fixture.cjs');
const C='a'.repeat(40),D='b'.repeat(40),actor={ownerId:'owner',deviceId:'device'};
const req=(op,args={})=>({...actor,requestId:'r1',op,args});
async function fixture(t,extra={}) {
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'catalog-library-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const sandbox={inspect:async p=>({commit:p.commit,review:{status:'unreviewed'},metadata:[],checks:checks(p.commit)}),build:async p=>({commit:p.commit,built:true,installed:false,artifacts:[{name:'entry-default-unsigned.hap',bytes:100,sha256:C+'a'.repeat(24)}]})};
 const service=new CatalogService({directory,sandbox,updateResolver:async()=>({commit:D}),...extra});
 const p=await service.handle(req('projects.add',{name:'example',repository:'https://github.com/example/app.git',commit:C}));return {directory,service,p};
}
test('added time survives duplicate collection; legacy dates are restored only from trusted add receipt',async t=>{
 const {service,p,directory}=await fixture(t,{addedAtLookup:()=> '2026-11-01T10:00:00Z'});
 assert.ok(p.addedAt);assert.equal((await service.handle(req('projects.add',{name:'example',repository:p.repository,commit:C}))).addedAt,p.addedAt);
 const file=path.join(directory,crypto.createHash('sha256').update(JSON.stringify(['owner','device'])).digest('hex')+'.json');
 const raw=JSON.parse(await fs.readFile(file));delete raw.projects[0].addedAt;await fs.writeFile(file,JSON.stringify(raw));
 assert.equal((await service.handle(req('projects.list'))).items[0].addedAt,'2026-11-01T10:00:00.000Z');
});
test('favorites follow latest source while exact previous checks and builds remain available to accepted tasks',async t=>{
 const {service,p,directory}=await fixture(t);await service.handle(req('projects.inspect',{id:p.id}));
 await service.handle(req('projects.build',{id:p.id}));await service.handle(req('projects.build',{id:p.id}));
 let history=await service.handle(req('projects.history',{id:p.id}));assert.deepEqual(history.items.map(i=>i.batchId),['B0002','B0001']);
 const result=await service.handle(req('projects.updates'));assert.equal(result.items[0].update.status,'available');
 const next=await service.handle(req('projects.get',{id:p.id}));
 await assert.rejects(service.handle(req('projects.advance',{id:p.id,commit:'c'.repeat(40)})),{code:'E_SOURCE_UPDATE_CHANGED'});
 assert.equal(next.id,p.id);assert.equal(next.addedAt,p.addedAt);assert.equal(next.commit,D);assert.equal(next.inspection,undefined);assert.equal(next.build,undefined);
 assert.equal(next.favorite.commit,undefined);
 const fixed=await service.handle(req('projects.get',{id:p.id,commit:C}));assert.equal(fixed.commit,C);assert.equal(fixed.build.batchId,'B0002');
 assert.equal((await service.handle(req('projects.get',{id:p.id}))).commit,D);
 const scope=crypto.createHash('sha256').update(JSON.stringify(['owner','device'])).digest('hex');
 const archives=await fs.readdir(path.join(directory,'revisions',scope,p.id));assert.equal(archives.length,1);
 const archived=JSON.parse(await fs.readFile(path.join(directory,'revisions',scope,p.id,archives[0])));
 assert.equal(archived.inspection.commit,C);assert.equal(archived.build.batchId,'B0002');assert.equal(archived.buildHistory.length,2);
});
test('in-flight install blocks source switch; update failure preserves pin and records unknown',async t=>{
 let fail=false;const {service,p}=await fixture(t,{projectBusy:()=>true,updateResolver:async()=>{if(fail)throw Error();return {commit:D};}});
 await service.handle(req('projects.updates'));await assert.rejects(service.handle(req('projects.advance',{id:p.id,commit:D})),{code:'E_PROJECT_BUSY'});
 fail=true;await service.handle(req('projects.updates',{force:true}));const current=await service.handle(req('projects.get',{id:p.id}));
 assert.equal(current.commit,C);assert.equal(current.update.status,'unknown');
});
test('slow update lookup coalesces and does not block detail reads or resurrect removed collection',async t=>{
 let entered,release,calls=0;const started=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const {service,p}=await fixture(t,{updateResolver:async()=>{calls++;entered();await gate;return {commit:D};}});
 const first=service.handle(req('projects.updates'));await started;const second=service.handle(req('projects.updates'));
 try {
  const detail=await Promise.race([service.handle(req('projects.get',{id:p.id})),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('detail blocked by update lookup')),1000);timer.unref();})]);
  assert.equal(detail.commit,C);await service.handle(req('projects.remove',{id:p.id}));
 }finally{release();}
 assert.equal((await first).items.length,0);await second;assert.equal(calls,1);
});

test('collection identity ignores revisions and removal preserves exact source receipts',async t=>{
 const {service,p}=await fixture(t,{updateResolver:undefined});
 const again=await service.handle(req('projects.add',{name:'other label',repository:p.repository,commit:D}));
 assert.equal(again.id,p.id);assert.equal((await service.handle(req('projects.list'))).items.length,1);
 await service.handle(req('projects.remove',{id:p.id}));assert.equal((await service.handle(req('projects.list'))).items.length,0);
 assert.equal((await service.handle(req('projects.get',{id:p.id,commit:C}))).commit,C);
 assert.equal((await service.handle(req('projects.add',{name:'example',repository:p.repository,commit:D}))).id,p.id);
 assert.equal((await service.handle(req('projects.list'))).items.length,1);
});

test('catalog favorites refresh metadata and artwork without a second collection or losing an in-flight version',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'favorite-catalog-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const entry=commit=>({id:'game',name:commit===C?'Old game':'New game',summary:'Game',repository:'https://github.com/example/game',commit,subPath:'',license:'MIT',permissions:[],review:{status:'passed',commit,summary:'Reviewed'},descriptor:{version:{name:commit===C?'1.0':'2.0',code:commit===C?1:2}}});
 let current=entry(C);const service=new CatalogService({directory,centerUrl:'https://example.com/catalog.json',fetch:async()=>({status:200,body:{version:1,entries:[current]}}),projectBusy:()=>true});
 const first=await service.handle(req('catalog.select',{id:'game'}));current=entry(D);
 const second=await service.handle(req('catalog.select',{id:'game'}));assert.equal(second.id,first.id);assert.equal(second.commit,D);assert.equal(second.name,'New game');assert.equal(second.versionName,'2.0');
 assert.equal((await service.handle(req('projects.list'))).items.length,1);
 assert.equal((await service.handle(req('catalog.get',{id:'game'}))).isCollected,true);
 assert.equal((await service.handle(req('projects.get',{id:first.id,commit:C}))).name,'Old game');
 await assert.rejects(service.handle({...req('projects.get',{id:first.id,commit:C}),deviceId:'other'}),{code:'E_PROJECT_NOT_FOUND'});
 await service.handle(req('projects.remove',{id:first.id}));assert.equal((await service.handle(req('catalog.get',{id:'game'}))).isCollected,false);
});
