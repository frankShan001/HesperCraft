'use strict';
// Read model only: registry intent, task progress and actual device installation
// remain separate facts. No registry/identity/task mutation occurs here.
const fs=require('node:fs');
const devices=require('./device-context');
const path=require('node:path');
const REPO=path.resolve(__dirname,'../../../..');
const key=p=>String(p.repository||'').replace(/\.git\/?$/,'').replace(/\/$/,'')+'\0'+(p.subPath||'');
function projectLibrary({item,apps,tasks,inventory,clientDeviceId}) {
  const matches=tasks.filter(t=>t.sourceRef&&key(t.sourceRef)===key(item));
  const kind=item.bundleType || item.inspection?.checks?.facts?.bundleType;
  const app=apps.find(a=>(!['app','atomicService'].includes(kind)||(a.bundleType||'app')===kind)&&matches.some(t=>t.appId===a.appId));
  return app ? appLibrary({item:app,tasks,inventory,project:item,clientDeviceId}) : {installation:{state:'absent'},pending:false,canOpen:false,updateAvailable:false};
}
function appLibrary({item,tasks,inventory,project,clientDeviceId}) {
  const physical=devices.current()||clientDeviceId;
  const related=tasks.filter(t=>t.appId===item.appId&&['create','improve','external_install','workspace_install'].includes(t.kind));
  const pending=related.filter(t=>(!physical||(t.originDeviceId||t.deviceId)===physical)&&['queued','running','waiting_configuration','waiting_download'].includes(t.state)).at(-1);
  const last=related.at(-1);
  const successfulTasks=related.filter(t=>t.state==='succeeded'&&t.result?.bundleName===item.bundleName);
  const proof=inventory?.items?.find(p=>p.bundleName===item.bundleName);
  const installation=inventory?.available&&proof ? {...proof,checkedAt:inventory.checkedAt} : {state:'unknown',checkedAt:inventory?.checkedAt,code:inventory?.code||'E_DEVICE_NOT_CHECKED'};
  const successful=successfulTasks.findLast(t=>installation.state==='installed'&&t.result.versionCode===installation.versionCode&&t.result.versionName===installation.versionName);
  const source=successful?.sourceRef;
  const packageUpdate=installation.state==='installed'&&Number.isSafeInteger(item.versionCode)&&item.versionCode>installation.versionCode;
  const sourceUpdate=installation.state==='installed'&&!!source&&!!project&&
    (source.commit!==project.commit||project.update?.status==='available'&&project.update.commit!==source.commit);
  const launchable=/^[A-Za-z][A-Za-z0-9_.]{0,255}$/.test(installation.abilityName||'')&&/^[A-Za-z][A-Za-z0-9_.]{0,127}$/.test(installation.moduleName||'');
  return {installation,pending:!!pending,canOpen:installation.state==='installed'&&launchable&&!pending,
    canInstall:related.some(t=>['succeeded','waiting_download'].includes(t.state)&&t.artifact?.bundleName===item.bundleName&&t.artifact?.checkpointVersion===1),
    updateAvailable:packageUpdate||sourceUpdate,updateKind:packageUpdate?'package':sourceUpdate?'source':'',
    appId:item.appId,sourceProjectId:project?.id||source?.id||pending?.sourceRef?.id||item.sourceRef?.id,sourceCommit:source?.commit,
    ...(pending?{taskId:pending.taskId,stage:pending.stage,taskState:pending.state}:{}),
    ...(!pending&&last&&['failed','interrupted','cancelled'].includes(last.state)?{lastTaskState:last.state,errorCode:last.error?.code}:{}),
    hiddenLegacy:item.legacy===true&&!successfulTasks.length&&!pending&&installation.state!=='installed'};
}
class LibraryState {
  constructor({store,actor,config,command,env=process.env,inventoryProvider,canInspect}={}) {Object.assign(this,{store,actor,config,command,env,inventoryProvider,canInspect});this.slots=new Map();}
  slot(){const key=devices.current()||this.actor.deviceId;if(!this.slots.has(key))this.slots.set(key,{});return this.slots.get(key);}
  get cached(){return this.slot().cached;}set cached(v){this.slot().cached=v;}get pending(){return this.slot().pending;}set pending(v){this.slot().pending=v;}
  records() {
    try {const raw=fs.readFileSync(path.join(this.store.directory,'applications/apps.json'));if(raw.length>4*1024*1024)return [];
      return JSON.parse(raw).apps.filter(a=>a.ownerId===this.actor.ownerId&&a.deviceId===this.actor.deviceId);
    }catch{return [];}
  }
  projects() {
    try {const hash=require('node:crypto').createHash('sha256').update(JSON.stringify([this.actor.ownerId,this.actor.deviceId])).digest('hex');
      const raw=fs.readFileSync(path.join(this.store.directory,'catalog',hash+'.json'));return raw.length<4*1024*1024?JSON.parse(raw).projects:[];
    }catch{return [];}
  }
  tasks() {return this.store.list(this.actor.ownerId,this.actor.deviceId);}
  async libraryPage(args={},view) {
    if(Object.keys(args).some(k=>!['filter','query','bundleType','cursor','limit','force'].includes(k)) ||
      args.bundleType!==undefined&&!['app','atomicService'].includes(args.bundleType) ||
      !['all','collected','installed'].includes(args.filter||'all') ||
      args.query!==undefined&&(typeof args.query!=='string'||args.query.length>100) ||
      args.cursor!==undefined&&(typeof args.cursor!=='string'||!/^\d{1,8}$/.test(args.cursor)) ||
      args.limit!==undefined&&(!Number.isSafeInteger(args.limit)||args.limit<1||args.limit>30) ||
      args.force!==undefined&&typeof args.force!=='boolean')throw Object.assign(Error(),{code:'E_REQUEST_FORMAT'});
    const records=this.records().sort((a,b)=>a.seq-b.seq).map(view),projects=this.projects(),tasks=this.tasks();
    const inventories=[];
    for(let i=0;i<records.length;i+=30)inventories.push(await this.inventory(records.slice(i,i+30),args.force===true));
    const available=inventories.every(x=>x.available);
    const inventory={available,items:inventories.flatMap(x=>x.items),checkedAt:inventories.at(-1)?.checkedAt};
    const used=new Set(),items=[];
    for(const app of records) {
      const source=app.sourceRef||tasks.filter(t=>t.appId===app.appId&&t.sourceRef).at(-1)?.sourceRef;
      const sourceProject=source&&(projects.find(p=>p.collected!==false&&(p.id===source.id||key(p)===key(source)))||projects.find(p=>p.id===source.id||key(p)===key(source)));
      const project=sourceProject?.collected!==false?sourceProject:undefined;
      const lib=appLibrary({item:app,tasks,inventory,project:sourceProject,clientDeviceId:this.actor.deviceId});
      if(lib.hiddenLegacy)continue;
      if(project)used.add(key(project));
      const artwork=project?.presentation;
      const sourceDetails=project?.details;
      items.push({...app,...(project?{repository:project.repository,subPath:project.subPath,commit:project.commit,summary:project.summary}:{}),
        ...(source?{presentation:artwork,iconDataUri:project?.iconDataUri||artwork?.iconDataUri||''}:{}),...(sourceDetails?{details:sourceDetails}:{}),
        itemType:'app',isCollected:!!project,projectId:project?.id,library:lib});
    }
    for(const project of projects)if(project.collected!==false&&!used.has(key(project))) {
      used.add(key(project));
      const {iconDataUri,...presentation}=project.presentation||{};
      items.push({...project,...(project.presentation?{presentation,...(project.iconDataUri||iconDataUri?{iconDataUri:project.iconDataUri||iconDataUri}:{})}:{}),itemType:'project',isCollected:true,projectId:project.id,
        library:projectLibrary({item:project,apps:records,tasks,inventory,clientDeviceId:this.actor.deviceId})});
    }
    const hasUpdate=item=>item.library.installation.state==='installed'&&item.library.updateAvailable===true;
    // Count physical apps once, independently of search, filters and pagination.
    const updateCount=new Set(items.filter(hasUpdate).map(item=>item.bundleName||item.library.appId)).size;
    items.sort((a,b)=>Number(hasUpdate(b))-Number(hasUpdate(a)));
    const query=(args.query||'').trim().toLocaleLowerCase(),filter=args.filter||'all';
    const filtered=items.filter(item=>(!args.bundleType || args.bundleType === (item.bundleType || item.inspection?.checks?.facts?.bundleType || (item.itemType==='app'?'app':undefined))) &&
      (filter==='all'||filter==='collected'&&item.isCollected||filter==='installed'&&item.library.installation.state==='installed')&&
      (!query||[item.name,item.summary,item.bundleName,item.repository].some(v=>String(v||'').toLocaleLowerCase().includes(query))));
    const start=Number(args.cursor||0),page=filtered.slice(start,start+(args.limit||20));
    return {items:page,hasMore:start+page.length<filtered.length,nextCursor:String(start+page.length),deviceAvailable:available,updateCount};
  }
  async deviceQuery(bundles) {
    this.canInspect?.();
    if(this.tasks().some(t=>t.state==='running'&&['transferring','installing','verifying'].includes(t.stage)))throw Error();
    if(this.inventoryProvider)return this.inventoryProvider(bundles);
    const c=this.config(),home=path.isAbsolute(c.devEcoHome)?c.devEcoHome:path.join(REPO,c.devEcoHome);
    const hdc=c.hdcExecutable?(path.isAbsolute(c.hdcExecutable)?c.hdcExecutable:path.join(REPO,c.hdcExecutable)):path.join(home,'sdk/default/openharmony/toolchains',process.platform==='win32'?'hdc.exe':'hdc');
    const target=c.deviceTarget||(c.deviceTransport==='ssh'?'127.0.0.1:7101':c.hdcTarget);
    const args=['-m','harmony_delivery.device_inventory','--transport',c.deviceTransport||'local','--hdc',hdc,'--target',target,
      ...(/^127\.0\.0\.1:\d{1,5}$/.test(target)?['--reconnect-loopback']:[]),...bundles.flatMap(b=>['--bundle',b])];
    const result=await this.command(c.pythonExecutable||(process.platform==='win32'?'py':'python3'),args,{cwd:path.join(REPO,'src/public/delivery'),env:{...process.env,...this.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'},timeout:45000});
    return JSON.parse(result.stdout);
  }
  async installedPage(args={},view) {
    if(Object.keys(args).some(k=>!['query','afterSeq','limit','force'].includes(k)) ||
       args.query!==undefined&&(typeof args.query!=='string'||args.query.length>100) ||
       args.afterSeq!==undefined&&(!Number.isSafeInteger(args.afterSeq)||args.afterSeq<0) ||
       args.limit!==undefined&&(!Number.isSafeInteger(args.limit)||args.limit<1||args.limit>30))throw Object.assign(Error(),{code:'E_REQUEST_FORMAT'});
    const query=(args.query||'').trim().toLocaleLowerCase(),limit=args.limit||20;
    const records=this.records().filter(a=>a.seq>(args.afterSeq||0)&&(!query||
      String(a.name||'').toLocaleLowerCase().includes(query)||a.bundleName?.toLocaleLowerCase().includes(query))).sort((a,b)=>a.seq-b.seq);
    const items=[];let cursor=args.afterSeq||0;
    for(let start=0;start<records.length&&items.length<limit;start+=30) {
      const batch=records.slice(start,start+30).map(view);
      const data=await this.inventory(batch,args.force===true);
      if(!data.available)throw Object.assign(Error(),{code:'E_DEVICE_NOT_CHECKED'});
      const decorated=await this.decorate(batch,'apps');
      for(const app of decorated) {
        cursor=app.seq;
        if(app.library.installation.state==='installed')items.push(app);
        if(items.length>=limit)break;
      }
    }
    return {items,hasMore:records.some(a=>a.seq>cursor),nextCursor:cursor};
  }
  async inventory(apps,force=false) {
    const bundles=[...new Set(apps.map(a=>a.bundleName).filter(b=>/^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(b||'')))].slice(0,30);
    if(!bundles.length)return {available:true,items:[],checkedAt:new Date().toISOString()};
    const slot=this.slot(),tasks=this.tasks();
    const stamp=JSON.stringify(tasks.map(t=>[t.taskId,t.seq,t.state,t.stage,t.updatedAt,t.result?.versionCode]));
    const project=data=>({...data,items:data.items.filter(i=>bundles.includes(i.bundleName))});
    slot.entries ||= [];
    slot.entries=slot.entries.filter(e=>e.stamp===stamp&&Date.now()-e.at<(e.data.available&&e.data.items.every(i=>['installed','absent'].includes(i.state))?20000:2000));
    const covers=e=>e.stamp===stamp&&bundles.every(b=>e.bundles.includes(b));
    if(!force){const cached=slot.entries.find(covers);if(cached)return project(cached.data);}
    // A concurrent detail query must not receive an unrelated list's promise.
    // A wider in-flight inventory can serve a subset without another device read.
    slot.reads ||= [];
    const pending=slot.reads.find(covers);
    if(pending)return project(await pending.promise);
    const query=async()=>{
      let data;
      try {
        data=await this.deviceQuery(bundles);
        if(!data||typeof data.available!=='boolean'||!Array.isArray(data.items))throw Error();
      }catch {data={available:false,items:[],code:'E_DEVICE_NOT_CHECKED',checkedAt:new Date().toISOString()};}
      slot.entries.push({stamp,bundles,at:Date.now(),data});slot.entries=slot.entries.slice(-12);return data;
    };
    const read={stamp,bundles,promise:query()};slot.reads.push(read);
    try{return project(await read.promise);}finally{slot.reads=slot.reads.filter(r=>r!==read);}
  }
  async decorate(items,mode,force=false) {
    const records=this.records(),apps=mode==='apps'?items:records;
    const inventory=await this.inventory(apps,force),tasks=this.tasks(),projects=this.projects();
    return items.map(item=>{
      const record=records.find(a=>a.appId===item.appId);
      const source=item.sourceRef||tasks.filter(t=>t.appId===item.appId&&t.sourceRef).at(-1)?.sourceRef;
      const sourceProject=source&&(projects.find(p=>p.collected!==false&&(p.id===source.id||key(p)===key(source)))||projects.find(p=>p.id===source.id||key(p)===key(source)));
      const project=sourceProject?.collected!==false?sourceProject:undefined;
      // External apps use artwork from their pinned source, never the signing
      // baseline template. Missing artwork falls back to the app initial.
      const artwork=project?.presentation;
      const sourceDetails=project?.details;
      return {...item,...(mode==='apps'&&project?{repository:project.repository,subPath:project.subPath,commit:project.commit,summary:project.summary}:{}),
        ...(mode==='apps'&&source?{presentation:artwork,iconDataUri:project?.iconDataUri||artwork?.iconDataUri||''}:{}),...(mode==='apps'&&sourceDetails?{details:sourceDetails}:{}),
        library:mode==='apps'?appLibrary({item:{...record,...item},tasks,inventory,project:sourceProject,clientDeviceId:this.actor.deviceId}):projectLibrary({item,apps:records,tasks,inventory,clientDeviceId:this.actor.deviceId})};
    });
  }
}
module.exports={LibraryState,appLibrary,projectLibrary};
