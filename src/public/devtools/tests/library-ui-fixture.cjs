'use strict';
// UI states only. No discovery network, real AI, signing or application install.
module.exports=function wrap(handle) {
  let transitions=0;
  let failFirstRanking=process.env.FIXTURE_RANKING_RETRY==='1';
  const tabRefresh=process.env.FIXTURE_TAB_REFRESH==='1';
  const C='a'.repeat(40),D='b'.repeat(40),date='2026-11-08T03:12:00Z';
  const installed={installation:{state:'installed',versionName:'1.2.0',versionCode:12},canOpen:true,pending:false,appId:'fixture-installed',sourceProjectId:'fixture-project-1',sourceCommit:C,updateAvailable:true,updateKind:'source'};
  const pending={installation:{state:'absent'},canOpen:false,pending:true,appId:'fixture-pending',taskId:'fixture-task',stage:'building',updateAvailable:false};
  const apps=[{appId:'fixture-installed',name:'已安装的示例',status:'ready',versionName:'1.2.0',library:installed},
    {appId:'fixture-pending',name:'正在安装的示例',status:'draft',library:pending},
    {appId:'fixture-absent',name:'Hello Example',status:'ready',library:{installation:{state:'absent'},canOpen:false,pending:false,hiddenLegacy:true,updateAvailable:false}}];
  const projects=Array.from({length:3},(_,i)=>({id:'fixture-project-'+(i+1),name:['动画示例','构建中的示例','待安装示例'][i],repository:'https://gitcode.com/nutpi/example',commit:C,subPath:'',addedAt:date,summary:'仓库提供的真实介绍区域（此处为模拟器测试数据）',
    presentation:{status:'available',summary:'模拟器资料'},update:{status:i===0?'available':'current',commit:i===0?D:C},library:i===0?installed:i===1?pending:{installation:{state:'absent'},canOpen:false,pending:false,updateAvailable:false}}));
  projects[0].category='games'; projects[1].category='utilities'; projects[2].category='games';
  projects.forEach((project,i)=>{project.bundleType=i===1?'atomicService':'app';project.publishedAt=date;});
  if (process.env.FIXTURE_LONG_TITLE === '1') {
    projects.push({...projects[2], id:'fixture-long-title', category:'education',
      name:'面向移动设备的'+'开源鸿蒙应用开发与测试'.repeat(5)+'实践指南终章',
      summary:'用于检查长名称的换行、可访问名称及详情浏览。'});
  }
  if(process.env.FIXTURE_AUTOPAGING==='1') {
    projects[1].category='games';
    for(let i=4;i<=45;i++) projects.push({...projects[2],id:'fixture-project-'+i,name:'分页样例'+String(i).padStart(2,'0')});
  }
  async function inventoryUi(items) {
    if(!process.env.FIXTURE_INSTALLATION_LIST_STATE)return items;
    const mode=JSON.parse(require('node:fs').readFileSync(process.env.FIXTURE_INSTALLATION_LIST_STATE,'utf8'));
    await new Promise(resolve=>setTimeout(resolve,Math.min(25000,Math.max(0,mode.delayMs||0))));
    if(mode.fail)throw Object.assign(Error('Fixture inventory read failed'),{code:'E_DEVICE_NOT_CHECKED'});
    return items.map(item=>item.library?.pending?item:{...item,
      lastKnownInstalled:item.library?.installation.state==='installed',
      library:{...item.library,pending:false,canOpen:mode.state==='installed',
        installation:{state:mode.state,versionName:'1.2.0',versionCode:12}}});
  }
  return async req=>{
    if(process.env.FIXTURE_TRACE)require('node:fs').appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify({op:req.op,force:req.args?.force===true,cursor:req.args?.cursor||'',category:req.args?.category||'',developer:req.args?.developer||'',query:req.args?.query||'',at:Date.now()})+'\n');
    const a=req.args||{},filter=items=>items.filter(i=>!a.query||i.name.includes(a.query)||(a.query==='animation'&&i.id==='fixture-project-1'));
    if(req.op==='apps.library') {
      if(tabRefresh) await new Promise(r=>setTimeout(r,1800));
      const entries=[{...apps[0],itemType:'app',isCollected:false},...(tabRefresh ? projects.slice(0,3) : projects).map(p=>({...p,projectId:p.id,itemType:'project',isCollected:true}))];
      return {items:await inventoryUi(filter(entries.filter(p=>!a.filter||a.filter==='all'||a.filter==='collected'&&p.isCollected||a.filter==='installed'&&p.library.installation.state==='installed'))),hasMore:false,nextCursor:'0',deviceAvailable:true};
    }
    if(req.op==='apps.installed') { await new Promise(r=>setTimeout(r,1200));return {items:filter(apps.filter(p=>p.library.installation.state==='installed')),hasMore:false}; }
    if(req.op==='apps.list'){
      if(a.force===true){apps[0].appId='fixture-transition-'+(++transitions);installed.appId=apps[0].appId;installed.canOpen=false;}
      return {items:filter(apps),hasMore:false};
    }
    if(req.op==='apps.open')return {bundleName:'com.example.couriertlsfixture',abilityName:'EntryAbility',moduleName:'entry'};
    if(req.op==='apps.get')return {app:(await inventoryUi([apps.find(p=>p.appId===a.appId)]))[0]};
    if(req.op==='projects.list'||req.op==='catalog.list'){
      await new Promise(r=>setTimeout(r,tabRefresh && a.cursor ? 2200 : 1200));
      const items=filter(projects.filter(p=>(!a.bundleType||a.bundleType===p.bundleType)&&(req.op!=='catalog.list'||!a.category||p.category===a.category)));
      if(process.env.FIXTURE_AUTOPAGING==='1') {
        const start=Number(a.cursor||0);
        const shortened=tabRefresh && req.op==='catalog.list' && process.env.FIXTURE_TAB_REFRESH_ARM && require('node:fs').existsSync(process.env.FIXTURE_TAB_REFRESH_ARM);
        const limit=shortened ? 2 : Number(a.limit||20), end=Math.min(start+limit,items.length);
        return {items:items.slice(start,end),hasMore:end<items.length,nextCursor:String(end)};
      }
      return {items:await inventoryUi(items),hasMore:false};
    }
    if(req.op==='catalog.ranking' && a.metric==='recent') {
      if(failFirstRanking && a.limit!==10){failFirstRanking=false;throw Object.assign(new Error('fixture'),{code:'E_CATALOG_NETWORK'});}
      const start=Number(a.cursor||0),rows=projects.slice(start,start+20);
      return {items:rows.map((item,i)=>({...item,rank:start+i+1})),hasMore:start+rows.length<projects.length,nextCursor:String(start+rows.length)};
    }
    if(req.op==='catalog.ranking') {
      const start=Number(a.cursor||0),items=await inventoryUi(projects.slice(start,start+2));
      return {items:items.map((item,index)=>({...item,rank:start+index+1,
        repositoryMetrics:{stars:100-start-index,downloads:200-start-index,checkedAt:date}})),
        hasMore:start+items.length<projects.length,nextCursor:String(start+items.length)};
    }
    if(req.op==='catalog.favorite') {
      const item=projects.find(p=>p.id===a.id);
      item.isCollected=a.enabled;
      return {id:item.id,isCollected:item.isCollected};
    }
    if(['projects.get','catalog.get','projects.refresh'].includes(req.op)) {
      const item=projects.find(p=>p.id===a.id);
      if(process.env.FIXTURE_INSTALLATION_QUERY_STATE&&item) {
        await new Promise(r=>setTimeout(r,10000));
        const mode=require('node:fs').readFileSync(process.env.FIXTURE_INSTALLATION_QUERY_STATE,'utf8').trim();
        return {...item,library:{...installed,pending:false,
          installation:{state:mode==='unknown'?'unknown':mode==='absent'?'absent':'installed',versionName:'1.2.0',versionCode:12},
          canOpen:['installed','update'].includes(mode),sourceCommit:mode==='update'?D:C}};
      }
      return item;
    }
    if(req.op==='projects.status')return {id:a.id,delivery:{available:true,mode:'independent-debug'}};
    if(req.op==='projects.updates'){
      if(a.force===true){await new Promise(r=>setTimeout(r,3000));installed.canOpen=true;}
      return {items:projects.map(p=>({id:p.id,update:p.update})),checked:3};
    }
    if(req.op==='projects.history')return {items:[{id:'history-one',commit:C,built:true,batchId:'B0001',at:date}],hasMore:false};
    return handle(req);
  };
};
