'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {appLibrary,projectLibrary,LibraryState}=require('../src/library-state');
const {createWorkspaceApi}=require('../src/workspace-api');
const actor={ownerId:'owner',deviceId:'device'},C='a'.repeat(40),D='b'.repeat(40);
const app={appId:'app-one',name:'Hello Example',bundleName:'com.example.hello',versionCode:2,status:'ready',legacy:true};
const source={id:'project-one',repository:'https://github.com/example/app.git',subPath:'',commit:C};
const task={...actor,taskId:'task-one',appId:app.appId,kind:'external_install',state:'succeeded',sourceRef:source,result:{bundleName:app.bundleName,versionCode:2,versionName:'1.0.2'}};
const inventory={available:true,checkedAt:new Date().toISOString(),items:[{bundleName:app.bundleName,state:'installed',abilityName:'Index',moduleName:'entry',versionCode:2,versionName:'1.0.2'}]};

test('unified library merges only matching source projects and filters before paging',async()=>{
  let online=true;const model=new LibraryState({store:{list:()=>[task]},actor,inventoryProvider:async()=>online?inventory:{available:false,items:[]}});
  model.records=()=>[{...app,seq:1}];
  model.projects=()=>[{...source,name:'One'}, {...source,id:'other',subPath:'other',name:'Two'}];
  const all=await model.libraryPage({limit:1},x=>x);
  assert.equal(all.items[0].appId,app.appId);assert.equal(all.items[0].projectId,source.id);assert.equal(all.items[0].isCollected,true);
  assert.equal(all.hasMore,true);
  assert.equal((await model.libraryPage({cursor:all.nextCursor},x=>x)).items[0].projectId,'other');
  assert.equal((await model.libraryPage({filter:'installed'},x=>x)).items.length,1);
  assert.equal((await model.libraryPage({filter:'collected',query:'two'},x=>x)).items[0].projectId,'other');
  online=false;const offline=await model.libraryPage({force:true},x=>x);
  assert.equal(offline.deviceAvailable,false);assert.equal(offline.items.length,2);
  assert.equal((await model.libraryPage({filter:'installed',force:true},x=>x)).items.length,0);
});

test('favorite artwork follows latest project while installation provenance keeps its original version',async()=>{
  const presentation={commit:C,iconDataUri:'data:image/png;base64,source'};
  const model=new LibraryState({store:{list:()=>[task]},actor,inventoryProvider:async()=>inventory});
  model.records=()=>[app];let project={...source,presentation};model.projects=()=>[project];
  const item={...app,iconDataUri:'data:image/png;base64,template'};
  assert.equal((await model.decorate([item],'apps'))[0].iconDataUri,presentation.iconDataUri);
  project={...project,commit:D,presentation:{...presentation,commit:D}};
  const latest=(await model.decorate([{...item,sourceRef:source}],'apps'))[0];
  assert.equal(latest.iconDataUri,presentation.iconDataUri);assert.equal(latest.commit,D);assert.equal(latest.sourceRef.commit,C);
  assert.equal(latest.library.installation.versionCode,2);assert.equal(latest.library.sourceCommit,C);
  model.projects=()=>[];assert.equal((await model.decorate([item],'apps'))[0].iconDataUri,'');
  model.store.list=()=>[];assert.equal((await model.decorate([item],'apps'))[0].iconDataUri,item.iconDataUri);
});

test('installed list includes only Courier-managed apps confirmed on this phone',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'managed-apps-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const records=[{...actor,...app,seq:1},{...actor,...app,appId:'absent-app',bundleName:'com.example.absent',seq:2},
    {...actor,...app,ownerId:'someone-else',appId:'other-app',seq:3}];
  fs.mkdirSync(path.join(directory,'applications'));fs.writeFileSync(path.join(directory,'applications/apps.json'),JSON.stringify({apps:records}));
  const sourceIcon='data:image/png;base64,source';
  const scope=require('node:crypto').createHash('sha256').update(JSON.stringify([actor.ownerId,actor.deviceId])).digest('hex');
  fs.mkdirSync(path.join(directory,'catalog'));
  fs.writeFileSync(path.join(directory,'catalog',scope+'.json'),JSON.stringify({version:1,recommendations:[],projects:[{...source,presentation:{repository:source.repository,commit:C,iconDataUri:sourceIcon}},
    {...source,id:'second-project',subPath:'second',name:'Second'}]}));
  let online=true;
  const data={...inventory,items:[...inventory.items,{bundleName:'com.example.unmanaged',state:'installed',abilityName:'Main',moduleName:'entry'},
    {bundleName:'com.example.absent',state:'absent'}]};
  const api=createWorkspaceApi({store:{directory,list:()=>[task]},profile:actor,sessionService:{},env:{},
    registryFactory:()=>({get:id=>records.find(a=>a.appId===id)}),configLoader:()=>({devEcoHome:'unused'}),
    inventoryProvider:async bundles=>{assert(!bundles.includes('com.example.unmanaged'));return online?data:{available:false,items:[]};}});
  const request={...actor,requestId:'r-managed',args:{limit:12},op:'apps.installed'};
  const listed=await api.handle(request);assert.equal(listed.items.length,1);
  assert.equal(listed.items[0].appId,app.appId);assert.equal(listed.items[0].library.canOpen,true);
  assert.equal(listed.items[0].iconDataUri,sourceIcon);assert.equal(listed.items[0].presentation.iconDataUri,undefined);
  const libraryRequest={...request,op:'apps.library',args:{filter:'all',limit:1}};
  const first=await api.handle(libraryRequest);
  assert.equal(first.items[0].appId,app.appId);assert.equal(first.items[0].projectId,source.id);
  assert.equal(first.items[0].isCollected,true);assert.equal(first.hasMore,true);
  const second=await api.handle({...libraryRequest,args:{filter:'all',limit:1,cursor:first.nextCursor}});
  assert.equal(second.items[0].projectId,'second-project');assert.equal(second.items[0].itemType,'project');
  const collected=await api.handle({...libraryRequest,args:{filter:'collected',cursor:'0',query:'Hello'}});
  assert.equal(collected.items.length,1);
  assert.equal((await api.handle({...libraryRequest,args:{filter:'installed',cursor:'1'}})).items.length,0);
  records[0].oversized='x'.repeat(30000);
  const bounded=await api.handle(libraryRequest);
  assert(Buffer.byteLength(JSON.stringify(bounded))<=22*1024);assert.equal(bounded.items[0].appId,app.appId);
  online=false;await assert.rejects(api.handle({...request,args:{force:true}}),{code:'E_DEVICE_NOT_CHECKED'});
});

test('registry ready never proves an install; absent legacy entries are hidden and cannot open',()=>{
  for(const inventory of [{available:false,items:[]},{available:true,items:[{bundleName:app.bundleName,state:'absent'}]}]) {
    const lib=appLibrary({item:app,tasks:[],inventory});assert.equal(lib.canOpen,false);assert.equal(lib.hiddenLegacy,true);
  }
});

test('source installation chooses its matching type while retaining the old mismatched app',()=>{
  const atomic={...app,appId:'app-atomic',bundleName:'com.atomicservice.1234567890123456789',bundleType:'atomicService'};
  const project={...source,inspection:{checks:{facts:{bundleType:'atomicService'}}}};
  const oldOnly=projectLibrary({item:project,apps:[app],tasks:[task],inventory});
  assert.equal(oldOnly.installation.state,'absent');assert.equal(oldOnly.canOpen,false);
  const next={...task,appId:atomic.appId,result:{...task.result,bundleName:atomic.bundleName}};
  const result=projectLibrary({item:project,apps:[app,atomic],tasks:[task,next],inventory:{...inventory,items:[...inventory.items,{...inventory.items[0],bundleName:atomic.bundleName}]}});
  assert.equal(result.appId,atomic.appId);assert.equal(result.canOpen,true);
});
test('source cards join verified installation, changed pin and pending progress without inventing app versions',()=>{
  const lib=projectLibrary({item:{...source,commit:D},apps:[app],tasks:[task],inventory});
  assert.equal(lib.canOpen,true);assert.equal(lib.updateAvailable,true);assert.equal(lib.updateKind,'source');assert.equal(lib.sourceCommit,C);
  const pending=projectLibrary({item:source,apps:[app],tasks:[task,{...task,taskId:'task-two',state:'running',stage:'building'}],inventory});
  assert.equal(pending.pending,true);assert.equal(pending.stage,'building');assert.equal(pending.canOpen,false);
  const mismatch=appLibrary({item:app,tasks:[task],inventory:{...inventory,items:[{...inventory.items[0],versionCode:1,versionName:'1.0.1'}]},project:source});
  assert.equal(mismatch.sourceCommit,undefined);assert.equal(mismatch.updateKind,'package');
});
test('device inventory coalesces requests, invalidates with task changes, refuses delivery contention',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'library-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  let calls=0,tasks=[];const model=new LibraryState({actor,store:{directory,list:()=>tasks},config:()=>{throw Error();},inventoryProvider:async()=>{calls++;await new Promise(r=>setTimeout(r,20));return inventory;}});
  await Promise.all([model.decorate([app],'apps'),model.decorate([app],'apps')]);assert.equal(calls,1);
  await model.decorate([app],'apps');assert.equal(calls,1);
  tasks=[{...task,state:'running',stage:'installing',seq:2}];
  assert.equal((await model.decorate([app],'apps'))[0].library.installation.state,'unknown');assert.equal(calls,1);
});
test('apps.open rechecks actual device instead of trusting ready or cached UI',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'library-open-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  let present=false,calls=0;const api=createWorkspaceApi({store:{directory,list:()=>[]},profile:actor,sessionService:{},env:{COURIER_UPDATE_MANIFEST:'local/nonexistent-library-manifest.json',COURIER_UPDATE_RECEIPT:'local/nonexistent-library-receipt.json'},configLoader:()=>({devEcoHome:'unused'}),registryFactory:()=>({get:()=>app}),inventoryProvider:async()=>{calls++;return {...inventory,items:[{...inventory.items[0],state:present?'installed':'absent'}]};}});
  const req={...actor,requestId:'r1',op:'apps.open',args:{appId:app.appId}};
  await assert.rejects(api.handle(req),{code:'E_APP_NOT_INSTALLED'});present=true;
  assert.equal((await api.handle(req)).bundleName,app.bundleName);assert.equal(calls,2);
});

test('inventory shares covering reads, keeps unrelated requests distinct and invalidates changed task state',async()=>{
 let calls=0,tasks=[{...task,seq:1}],release;
 const gate=new Promise(r=>release=r);
 const model=new LibraryState({actor,store:{list:()=>tasks},inventoryProvider:async bundles=>{calls++;await gate;return {available:true,items:bundles.map(bundleName=>({bundleName,state:'absent'}))};}});
 const other={bundleName:'com.example.other'};
 const wide=model.inventory([app,other]);const subset=model.inventory([app]);const unrelated=model.inventory([{bundleName:'com.example.third'}]);
 release();assert.deepEqual((await subset).items.map(i=>i.bundleName),[app.bundleName]);await Promise.all([wide,unrelated]);assert.equal(calls,2);
 await model.inventory([other]);assert.equal(calls,2);
 tasks=[{...tasks[0],state:'interrupted'}];await model.inventory([app]);assert.equal(calls,3);
});


test('global update count and stable priority precede every filter and page, with package deduplication',async()=>{
  let online=true;
  const records=Array.from({length:35},(_,i)=>({...app,legacy:false,seq:i+1,appId:'app-'+i,name:'App '+i,bundleName:'com.example.app'+i,versionCode:i>=32?3:2,sourceRef:{...source,id:'p'+i,subPath:'p'+i}}));
  const projects=records.map(a=>({...a.sourceRef,name:a.name}));
  const tasks=records.map(a=>({...task,appId:a.appId,sourceRef:a.sourceRef,result:{...task.result,bundleName:a.bundleName}}));
  // Source-only update, absent app, and a duplicate record for the same installed bundle.
  projects[31].commit=D;
  records.push({...records[34],appId:'duplicate',seq:36});
  const model=new LibraryState({actor,store:{list:()=>tasks},inventoryProvider:async bundles=>({available:online,items:bundles.map(bundleName=>({bundleName,state:bundleName===records[33].bundleName?'absent':'installed',versionCode:2,versionName:'1.0.2'}))})});
  model.records=()=>records;model.projects=()=>projects;
  for(const filter of ['all','installed','collected']) {
    const first=await model.libraryPage({filter,limit:2},x=>x);
    assert.equal(first.updateCount,3);assert.deepEqual(first.items.map(x=>x.appId),['app-31','app-32']);
    const next=await model.libraryPage({filter,limit:2,cursor:first.nextCursor},x=>x);
    assert.equal(next.updateCount,3);assert.deepEqual(next.items.map(x=>x.appId),['app-34','duplicate']);
    const rest=await model.libraryPage({filter,limit:2,cursor:next.nextCursor},x=>x);
    assert.deepEqual(rest.items.map(x=>x.appId),['app-0','app-1']);
  }
  assert.equal((await model.libraryPage({query:'no match',bundleType:'atomicService',limit:1},x=>x)).updateCount,3);
  online=false;
  const offline=await model.libraryPage({force:true},x=>x);
  assert.equal(offline.deviceAvailable,false);assert.equal(offline.updateCount,0);
});

test('collect rejects the platform repository before discovery or network access',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'self-collect-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const api=createWorkspaceApi({store:{directory,list:()=>[]},profile:actor,sessionService:{},env:{},configLoader:()=>({devEcoHome:'unused'})});
  await assert.rejects(api.handle({...actor,requestId:'self',op:'projects.collect',args:{name:'HesperCraft',repository:'https://gitcode.com/shansjl/HesperCraft.git',ref:'HEAD'}}),{code:'E_PROJECT_SELF_REPOSITORY'});
});


test('removing a favorite does not hide a known source update for its installed app',async()=>{
  const model=new LibraryState({actor,store:{list:()=>[task]},inventoryProvider:async()=>inventory});
  model.records=()=>[{...app,sourceRef:source}];model.projects=()=>[{...source,commit:D,collected:false}];
  const all=await model.libraryPage({},x=>x);
  assert.equal(all.updateCount,1);assert.equal(all.items[0].isCollected,false);
  assert.equal((await model.libraryPage({filter:'collected'},x=>x)).items.length,0);
  assert.equal((await model.libraryPage({filter:'installed'},x=>x)).items[0].library.updateAvailable,true);
  assert.equal((await model.decorate(model.records(),'apps'))[0].library.updateAvailable,true);
  model.projects=()=>[{...source,commit:C,collected:false},{...source,id:'new-favorite',commit:D,collected:true}];
  const recollected=await model.libraryPage({},x=>x);
  assert.equal(recollected.updateCount,1);assert.equal(recollected.items[0].isCollected,true);
  assert.equal(recollected.items[0].projectId,'new-favorite');
});
