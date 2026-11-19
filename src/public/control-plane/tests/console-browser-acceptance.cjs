// One representative end-to-end path against an isolated real Control server.
'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const {createServer}=require('../src/server.cjs');
const {initializeOwnerPassword}=require('../src/auth.cjs');
const {execute}=require('../scripts/console-read.cjs');
async function verifyStatusPages(page,app,overrides,output) {
 const guide=page.locator('#guide-root');
 const step=name=>guide.getByRole('button',{name,exact:true}).click();
 const retry=()=>step('重新检查');
 const timeout=()=>{throw Object.assign(Error('simulated read timeout'),{code:'E_EXECUTOR_TIMEOUT'});};
 const healthyAi=overrides.aiStatusExecutor;
 let agc={state:'ready',configured:true,projectSelected:true};
 overrides.agcExecutor=timeout;
 await step('2. 应用签名');
 const forward=guide.getByRole('button',{name:'下一步 · 连接 AI',exact:true});
 assert.equal(await forward.isDisabled(),true);
 await guide.locator('#guide-reason').getByText(/暂时无法读取应用签名状态/).waitFor();
 overrides.agcExecutor=()=>agc;
 for(const [state,projectSelected,hint] of [['check_failed',true,/上次项目访问检查失败/],['selection_required',false,/选定项目/],['ready',true,/已验证所选项目/]]){
   agc={state,configured:true,projectSelected};await retry();
   await guide.locator('#guide-reason').getByText(hint).waitFor();
   assert.equal(await forward.isEnabled(),state==='ready');
 }
 overrides.aiStatusExecutor=timeout;
 await step('3. 连接 AI');
 await guide.locator('#guide-reason').getByText(/暂时无法核对当前 AI 配置/).waitFor();
 assert.equal(await guide.getByRole('button',{name:'4. 接入手机',exact:true}).isDisabled(),true);
 overrides.aiStatusExecutor=healthyAi;
 await guide.getByRole('button',{name:'重新检查状态',exact:true}).click();
 await guide.getByText('可以开始使用',{exact:true}).waitFor();
 await retry();await guide.getByRole('button',{name:'下一步 · 接入手机',exact:true}).waitFor();

 const id='fixture-managed-phone';
 const phone={requestId:id,deviceLabel:'状态验收手机',state:'approved',relayPairing:true,grantId:'fixture-grant',grantExpiresAt:null};
 app.store.data.grants.push({id:phone.grantId,deviceRequestId:id,revoked:false,expires:null});
 app.store.data.deviceRequests.push(phone);
 await step('4. 接入手机');
 const installApi='**/console/api/v1/onboarding/phone-install*';
 let prepared=false;
 await page.route(installApi,route=>{
   if(route.request().method()==='POST'){prepared=true;return route.fulfill({json:{state:'preparing'}});}
   return route.fulfill({json:{state:prepared?'ready':'available'}});
 });
 const inviteApi='**/console/api/v1/onboarding/phone-install/invitation';
 await page.route(inviteApi,route=>route.fulfill({json:{state:'issued',url:'https://example.invalid/first-connect/#token='+'x'.repeat(43),expiresAt:Math.floor(Date.now()/1000)+60}}));
 await step('4. 接入手机');
 await guide.getByRole('button',{name:'准备手机安装服务',exact:true}).click();
 await guide.getByText(/正在准备手机安装服务并试编译/).waitFor();
 await guide.getByRole('button',{name:'生成安装二维码',exact:true}).waitFor();
 const originalViewport=page.viewportSize();
 await page.setViewportSize({width:490,height:840});
 await guide.locator('#phone-install-action').locator('..').screenshot({path:path.join(output,'generate-install-invitation.png')});
 await page.setViewportSize(originalViewport);
 await guide.getByRole('button',{name:'生成安装二维码',exact:true}).click();
 await guide.locator('#phone-install-qr').waitFor({state:'visible'});
 await step('1. 检查工作室');
 assert.equal(await page.locator('#phone-install-qr').evaluate(canvas=>canvas.width),0);
 await page.unroute(installApi);await page.unroute(inviteApi);
 await step('4. 接入手机');
 const devices=guide.locator('#settings-device-list');
 await devices.getByText(/开发连接 · 待领取/).waitFor();
 for(const [state,label] of [['uncertain','签发结果未确认'],['provisioning','正在签发'],['issued','凭据已签发']]) {
   phone.relayState=state;
   if(state==='issued')phone.relayEnvelope={version:1,algorithm:'RSA-OAEP-256+A256GCM',keyCiphertext:Buffer.alloc(384).toString('base64'),iv:Buffer.alloc(12).toString('base64'),ciphertext:Buffer.alloc(32).toString('base64'),tag:Buffer.alloc(16).toString('base64')};
   await step('4. 接入手机');
   await devices.getByText(new RegExp('开发连接 · '+label)).waitFor();
   await devices.getByText('已批准',{exact:true}).waitFor();
   if(state==='uncertain')await page.screenshot({path:path.join(output,'phone-issuance-uncertain.png'),fullPage:true});
 }
 const push=guide.locator('#settings-push');
 const pushBadge=push.locator('.configuration-head .tag');
 const authorization={id:require('node:crypto').randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString()};
 overrides.pushExecutor=()=>({configured:false,mode:'test',category:'MARKETING',authorization});
 for(const [state,label] of [['waiting_scan','等待扫码'],['waiting_confirmation','等待手机确认'],['authorized','待完成配置'],['expired','二维码已过期'],['failed','授权失败']]){
   authorization.state=state;
   await step('5. 配置通知（可选）');
   await pushBadge.getByText(label,{exact:true}).waitFor();
 }
 overrides.pushExecutor=timeout;
 await push.getByRole('button',{name:'刷新状态'}).click();
 await pushBadge.getByText('状态暂不可用',{exact:true}).waitFor();
 overrides.pushExecutor=()=>({configured:true,mode:'test',category:'MARKETING'});
 await push.getByRole('button',{name:'刷新状态'}).click();
 await pushBadge.getByText('发送端已配置',{exact:true}).waitFor();

 const legacyStatus=overrides.statusExecutor;
 let legacySigning=false;
 overrides.statusExecutor=async()=>({...await legacyStatus(),signing:{configured:legacySigning}});
 const overview=page.locator('#overview-root .list-row').filter({has:page.getByText('应用签名',{exact:true})});
 for(const [state,label] of [['ready','项目访问已验证'],['not_configured','未配置'],['check_failed','项目检查失败'],['timeout','状态暂不可用']]){
   legacySigning=state!=='ready';
   agc={state,configured:state!=='not_configured',projectSelected:state!=='not_configured'};
   overrides.agcExecutor=state==='timeout'?timeout:()=>agc;
   await page.locator('.nav-link[data-page=overview]').click();
   await overview.getByText(label,{exact:true}).waitFor();
   await page.locator('.nav-link[data-page=settings]').click();
   await page.getByRole('tab',{name:'应用签名',exact:true}).click();
   await page.locator('#settings-signing .configuration-head .tag').getByText(label,{exact:true}).waitFor();
 }
 console.log('Verified AI and signing status recovery, mobile approval and issuance, Push authorization stages, and identical AGC badges across both pages.');
}
async function main(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hc-console-browser-')),jobs=path.join(dir,'business');fs.mkdirSync(path.join(jobs,'applications'),{recursive:true});
 const now=new Date().toISOString(),scope={ownerId:'test-owner',deviceId:'test-phone'},put=(p,data)=>fs.writeFileSync(p,JSON.stringify(data));
 const taskWorkspace=path.join(dir,'local','workspaces','task-failed-fixture');fs.mkdirSync(path.join(taskWorkspace,'.tool-logs'),{recursive:true});fs.writeFileSync(path.join(taskWorkspace,'.tool-logs','build.log'),'fixture build output: compile failed at page');
 const businessTasks=[
 {taskId:'task-install',...scope,kind:'external_install',state:'succeeded',stage:'completed',appId:'wheel',seq:2,text:'安装冒险大转盘',createdAt:now,updatedAt:now,result:{summary:'构建、签名和装机完成。',versionCode:1000001,versionName:'1.0.1',bundleName:'com.fixture.wheel'},sourceRef:{repository:'https://gitcode.com/harmony-practice-center/HarmonyOS-AtomSer-AdventureWheel',commit:'1a13362905ba1737beadcd35d8f685d4b2653a84'},events:[{seq:1,state:'running',stage:'构建',at:now},{seq:2,state:'succeeded',stage:'完成',at:now}]},
 {taskId:'task-chat',...scope,kind:'chat',sessionId:'chat-layout',state:'succeeded',stage:'completed',seq:2,text:'解释新的布局 <script>不会执行</script>',createdAt:now,updatedAt:now,result:{summary:'管理台的结构应便于查找。'.repeat(650)+'全文结束标记'},events:[]},
 {taskId:'task-failed',...scope,kind:'create',appId:'timer',state:'failed',stage:'build',seq:12,text:'故障演示任务',createdAt:now,updatedAt:now,workspace:taskWorkspace,error:{code:'E_FIXTURE_BUILD',message:'编译未通过，请查看构建输出。',next:'查看构建输出并修正工程。'},events:Array.from({length:12},(_,i)=>({seq:i+1,state:i===11?'failed':'running',stage:'构建事件 '+i,at:now,...(i===11?{detail:{fileCount:7,attempt:2,artifactBytes:346587,errorCode:'E_FIXTURE_BUILD',diagnostic:'fixture 编译诊断：源文件检查失败'}}:{})}))},
 {taskId:'task-running',...scope,kind:'create',state:'running',stage:'building',seq:4,text:'运行中演示任务',createdAt:now,updatedAt:now,events:[{seq:1,state:'queued',stage:'queued',at:now},{seq:2,state:'running',stage:'preparing',at:now},{seq:3,state:'waiting_configuration',stage:'waiting_configuration',at:now},{state:'running',stage:'inspecting',at:now},{seq:4,state:'running',stage:'building',at:now}]},
 {taskId:'task-sign-uncertain',...scope,kind:'external_install',state:'failed',stage:'signing',seq:13,text:'签名结果待确认',createdAt:now,updatedAt:now,error:{code:'E_EXTERNAL_SIGN_UNCERTAIN',message:'任务未完成，请修复后重试。'},events:[{seq:1,state:'running',stage:'building',at:now},{seq:13,state:'failed',stage:'signing',at:now}]}
 ];
 put(path.join(jobs,'tasks.json'),{version:1,tasks:businessTasks});put(path.join(jobs,'sessions.json'),{version:1,sessions:[{...scope,sessionId:'chat-layout',title:'界面讨论',boundToolId:'codearts',hasMessages:true,selection:{toolId:'codearts',model:'glm-5.3-flash'},seq:1,archived:false,createdAt:now,updatedAt:now},{...scope,sessionId:'archive',title:'已归档讨论',seq:2,archived:true,createdAt:now,updatedAt:now}],deletedSessions:[]});
 put(path.join(jobs,'applications/apps.json'),{version:1,apps:[{...scope,appId:'wheel',name:'冒险大转盘',bundleName:'com.fixture.wheel',bundleType:'atomicService',seq:1,createdAt:now,updatedAt:now,status:'installed',installedVersionName:'1.0.1',installedVersionCode:1000001},{...scope,appId:'timer',name:'专注计时',bundleName:'com.fixture.timer',seq:2,createdAt:now,updatedAt:now,status:'draft'}]});
 const before=fs.readFileSync(path.join(jobs,'tasks.json'));initializeOwnerPassword(dir);
 const reservation=require('node:net').createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));const origin=`http://127.0.0.1:${port}`;
 const profile={id:'account-codebuddy',toolId:'codebuddy',model:'default',version:'2.179.3',credentialsRef:null,snapshotSha256:'a'.repeat(64)};
 const invocation={authorized:true,ready:true,lastOutcome:'succeeded'};
 let nodeStatusTimeout=false;
 const overrides={
  gitIdentityExecutor:async()=>({ownerId:scope.ownerId}),
  consoleExecutor:input=>execute({repoRoot:dir,foremanTaskFile:path.join(jobs,'tasks.json')},input,{journal:()=>({status:0,stdout:JSON.stringify({_SYSTEMD_UNIT:'harmony-foreman.service',PRIORITY:'6',__REALTIME_TIMESTAMP:String(Date.now()*1000),MESSAGE:'构建完成 token=test-secret'})})}),
  tools:{listTools:()=>process.argv.includes('--cli-config-audit')?require('../src/tools/index.cjs').listTools():['codebuddy','qwen','codearts','deepseek_harness'].map(id=>({id,name:{codebuddy:'CodeBuddy',qwen:'Qwen Code',deepseek_harness:'DeepSeek Harness',codearts:'CodeArts'}[id],classification:id==='codebuddy'?'commercial':'open_source',packageName:'@fixture/'+id,distribution:'npm',supportTier:'installed_recipe',sources:['https://example.org/official'],authMethods:id==='codebuddy'?['official_account','provider_configuration']:['provider_configuration']}))},
  probeExecutor:async({toolId})=>(process.argv.includes('--cli-config-audit')||process.argv.includes('--tool-next-step-only'))?{status:'installed_not_authorized',version:toolId==='codebuddy'?profile.version:toolId==='codearts'?'26.11.1':'1.2.3'}:toolId==='codebuddy'?{status:'installed_not_authorized',version:profile.version}:toolId==='codearts'?{status:'installed_not_authorized',version:'26.11.1'}:{status:'absent'},
  aiStatusExecutor:async()=>({configured:true,...profile,profileId:profile.id,...invocation,lastCheckedAt:now}),
  statusExecutor:async()=>{
    if(nodeStatusTimeout)throw Object.assign(Error(),{code:'E_EXECUTOR_TIMEOUT'});
    return {services:{foreman:{state:'active'},relay:{state:'active'}},build:{configured:true},signing:{configured:true},ai:{status:'ready'},device:{status:'unknown'}};
  },
  authorizationExecutor:async()=>{throw Error('Unexpected authorization');},
  agcExecutor:async()=>({configured:true,projectSelected:true,state:'ready',allowDeviceRegistration:false}),
  pushExecutor:async()=>({configured:true,mode:'test',category:'MARKETING'})
  ,modelDiscoveryExecutor:async()=>({models:[{id:'model-a',name:'Model A'},{id:'model-b',name:'Model B'}],truncated:false,inferencePerformed:false})
  ,codeartsExecutor:async(op,input)=>process.argv.includes('--codearts-custom-only')&&op==='test'&&input.serviceId?{ready:true,authorized:true,version:'26.11.1',model:input.model,serviceId:input.serviceId}:op==='check'?{models:process.argv.includes('--validation-feedback-only')?['huaweicloud-maas/speed','huaweicloud-maas/other-model']:['huaweicloud-maas/speed']}:(()=>{throw Object.assign(Error(),{code:'E_CODEARTS_QUOTA'});})()
  ,aiTestExecutor:async({profileId,model})=>{const p=app.store.data.profiles.find(p=>p.id===profileId);return {...p,profileId,model:model||p.model,version:p.version||'1.2.3',snapshotSha256:'a'.repeat(64),authorized:true,ready:true,checkedAt:new Date().toISOString()};}
  ,profilePrepareExecutor:async({profile})=>({active:false,ready:false,profileId:profile.id,...profile,version:'1.2.3',snapshotSha256:'a'.repeat(64)})
 };
 const app=createServer({stateDir:dir,origin,browserOrigin:origin},overrides);
 app.store.data.activeProfile=profile;app.store.data.profiles=[profile];app.store.save();await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:process.env.CENTER_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});const errors=[],writes=[];const outputName=process.argv.find(a=>a.startsWith('--output-name='))?.slice(14)||'console-rebuild-20261111';if(!/^[a-z0-9-]+$/.test(outputName))throw Error('E_OUTPUT_NAME');const output=path.resolve(__dirname,'../../../../local/generated',outputName);await fsp.mkdir(output,{recursive:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true});page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  await page.goto(origin+'/console/');await page.locator('#login-description').getByText(/666666/).waitFor();await page.screenshot({path:path.join(output,'login.png')});
  if(process.argv.includes('--terminology-only')) {
    assert.equal(await page.title(),'长庚开物 · 工作室管理台');
    await page.getByRole('heading',{name:'登录工作室管理台',exact:true}).waitFor();
  }
  await page.locator('#owner-token').fill('666666');await page.locator('#login-form button[type=submit]').click();await page.locator('#password-view').waitFor({state:'visible'});assert.equal(await page.locator('#app-view').isVisible(),false);await page.reload();await page.locator('#password-view').waitFor({state:'visible'});await page.screenshot({path:path.join(output,'first-password.png')});
  await page.locator('#new-password').fill('private-fixture-password');await page.locator('#confirm-password').fill('private-fixture-password');await page.locator('#password-form button[type=submit]').click();
  const guide=page.locator('#guide-root');
  await guide.getByText('准备个人工作室 · 已配置',{exact:true}).waitFor();
  if(process.argv.includes('--status-audit')){
    await verifyStatusPages(page,app,overrides,output);
    assert.deepEqual(errors,[]);
    const phoneWrites=writes.filter(url=>url.includes('/onboarding/phone-install'));
    assert.deepEqual(phoneWrites,['/console/api/v1/onboarding/phone-install','/console/api/v1/onboarding/phone-install/invitation']);
    assert(writes.filter(url=>!phoneWrites.includes(url)).every(url=>url.endsWith('/session')||url.endsWith('/password')));
    await fsp.writeFile(path.join(output,'status-audit.json'),JSON.stringify({environment:'isolated Control server and Edge browser',passed:true,
      scenarios:['AI status read failure and recovery','first-app signing status failure, recovery, project selection and failed check',
        'AGC badges match on overview and signing with conflicting legacy flags','phone approval and development credential issuance',
        'Push scan, confirmation, authorization, expiry, failure and refresh recovery'],unexpectedBusinessWrites:0,pageErrors:errors},null,2));
    return;
  }
  const signStatus=overrides.agcExecutor,guidePush=overrides.pushExecutor,guideAi=overrides.aiStatusExecutor;
  overrides.agcExecutor=()=>({configured:false,state:'not_configured',projectSelected:false});
  overrides.pushExecutor=()=>({configured:false});overrides.aiStatusExecutor=()=>({configured:false});
  await guide.locator('#guide-actions').getByRole('button',{name:'重新检查',exact:true}).click();
  await guide.locator('#guide-status-signing').getByText('未完成',{exact:true}).waitFor();
  await guide.screenshot({path:path.join(output,'first-guide.png')});
  await guide.getByText('已找到构建入口',{exact:true}).waitFor();
  const statusExecutor=overrides.statusExecutor;
  delete overrides.statusExecutor;
  await guide.getByRole('button',{name:'重新检查'}).click();
  await guide.getByText('未配置',{exact:true}).waitFor();
  await guide.getByRole('link',{name:'查看首次部署指南'}).waitFor();
  await guide.screenshot({path:path.join(output,'guide-executor-missing.png')});
  overrides.statusExecutor=statusExecutor;
  nodeStatusTimeout=true;
  await guide.getByRole('button',{name:'重新检查'}).click();
  await guide.getByText('查询超时',{exact:true}).waitFor();
  assert.equal(await guide.getByText('待检测',{exact:true}).count(),3);
  nodeStatusTimeout=false;
  await guide.getByRole('button',{name:'重新检查'}).click();
  await guide.getByText('准备个人工作室 · 已配置',{exact:true}).waitFor();
  await guide.getByRole('button',{name:'下一步 · 应用签名'}).click();
  await guide.locator('#settings-signing').waitFor({state:'visible'});
  await page.reload();
  await guide.getByRole('heading',{name:'AGC Connect API'}).waitFor();
  await page.locator('#logout-button').click();
  await page.locator('#owner-token').fill('private-fixture-password');
  await page.locator('#login-form button[type=submit]').click();
  await guide.locator('#settings-signing').waitFor({state:'visible'});
  await guide.getByRole('button',{name:'重新检查',exact:true}).click();
  await guide.locator('#guide-reason').getByText(/保存凭据后检查项目访问/).waitFor();
  assert(await guide.getByRole('button',{name:'下一步 · 连接 AI'}).isDisabled());
  assert(await guide.getByRole('button',{name:'3. 连接 AI',exact:true}).isDisabled());
  await guide.locator('#settings-agc-status').getByText(/尚未配置 AGC API Client/).waitFor();
  const sidebar=guide.locator('.guide-sidebar'),currentPanel=guide.locator('#guide-heading');
  const left=await sidebar.boundingBox(),right=await currentPanel.boundingBox();
  assert(left.x+left.width<=right.x);
  await guide.screenshot({path:path.join(output,'guide-signing-pending.png')});
  for(const width of [320,390]){
    await page.setViewportSize({width,height:844});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const list=await sidebar.boundingBox(),form=await currentPanel.boundingBox();
    assert(list.y+list.height<=form.y);
  }
  await page.setViewportSize({width:1440,height:960});
  overrides.agcExecutor=signStatus;overrides.aiStatusExecutor=guideAi;
  await guide.getByRole('button',{name:'重新检查',exact:true}).click();
  const freshInstall=process.argv.includes('--ai-guide-install-only');
  const aiExample=freshInstall||process.argv.includes('--ai-guide-only');
  let imported=false,attempts=0;
  if(aiExample){
    app.store.data.activeProfile=null;app.store.data.profiles=[];app.store.save();
    overrides.tools.listTools=()=>require('../src/tools/index.cjs').listTools({platform:'linux',arch:'x64',memoryBytes:8*1024**3});
    overrides.probeExecutor=async({toolId})=>toolId==='codearts'&&imported?{status:'installed_not_authorized',version:'26.11.1'}:{status:'absent'};
    overrides.planExecutor=async({toolId})=>({toolId,version:'26.11.1',packageName:null,executable:'codearts',integrity:'sha256-'+Buffer.alloc(32).toString('base64'),platform:'linux',arch:'x64',offline:true,sources:[]});
    overrides.installExecutor=async({plan})=>{assert.equal(plan.toolId,'codearts');imported=true;return {status:'installed_not_authorized',version:'26.11.1'};};
    overrides.hostReuseExecutor=async({toolId})=>{assert.equal(toolId,'codearts');if(++attempts===1)throw Object.assign(Error(),{code:'E_HOST_TOOL_MISSING'});imported=true;return {toolId,version:'26.11.1',status:'installed_not_authorized'};};
  }
  await guide.getByRole('button',{name:'下一步 · 连接 AI'}).click();
  await guide.locator('#tools-detail h3').first().waitFor();
  if(aiExample){
    await page.setViewportSize({width:1050,height:900});
    const detail=guide.locator('#tools-detail');
    assert.equal(await detail.getAttribute('data-tool-id'),'codearts');
    assert.equal(await guide.locator('#tools-choices').evaluate(e=>e.open),false);
    page.on('dialog',d=>d.accept());
    if(freshInstall){
      assert(await detail.getByRole('button',{name:'安装这个版本'}).isDisabled());
      await detail.getByRole('button',{name:'查看可安装的码道版本'}).click();
      await detail.getByText('即将安装的版本',{exact:true}).waitFor();
      await detail.locator('#tools-install-section').screenshot({path:path.join(output,'ai-install.png')});
      await detail.getByRole('button',{name:'安装这个版本'}).click();
    }else{
      await detail.getByText('使用服务器已有工具',{exact:true}).click();
      const reuse=detail.getByRole('button',{name:'检查并接入'});
      await reuse.click();await detail.getByText(/系统命令目录中没有找到/).waitFor();
      await reuse.click();
    }
    await detail.getByRole('button',{name:'配置码道凭据'}).waitFor();
    await detail.getByRole('button',{name:'配置码道凭据'}).click();
    await detail.locator('#tools-account-section').screenshot({path:path.join(output,'ai-tools.png')});
    const picker=detail.locator('input[type=file]'),upload=text=>picker.setInputFiles({name:'credentials.csv',mimeType:'text/csv',buffer:Buffer.from(text)});
    await upload('unrelated,data');await detail.getByText(/请选择华为云下载的访问密钥/).waitFor();
    await upload('User Name,Access Key Id,Secret Access Key\r\n"Example, User",fixture-ak,fixture-sk');
    await detail.getByText(/两栏已填好/).waitFor();
    assert.equal(await detail.locator('[name=sk]').inputValue(),'fixture-sk');
    await detail.getByRole('button',{name:'保存码道配置'}).click();
    const models=detail.locator('#tools-profiles-section'),enable=models.getByRole('button',{name:'设为新会话默认'});
    await models.getByRole('button',{name:'验证模型',exact:true}).waitFor();
    assert(await enable.isDisabled());
    let tested=false;
    overrides.aiTestExecutor=async({profileId})=>{
      const selected=app.store.data.profiles.find(p=>p.id===profileId);
      assert.equal(selected.toolId,'codearts');tested=true;
      return {...selected,profileId,authorized:true,ready:true,version:'26.11.1',snapshotSha256:'a'.repeat(64),checkedAt:now};
    };
    overrides.profileExecutor=async({profile:p})=>{assert(tested);return {...p,active:true,version:'26.11.1',ready:true,snapshotSha256:'a'.repeat(64)};};
    overrides.aiStatusExecutor=async()=>({...app.store.data.activeProfile,profileId:'provider-codearts',configured:true,authorized:true,ready:tested,lastOutcome:'succeeded',lastCheckedAt:now});
    await models.getByRole('button',{name:'验证模型',exact:true}).click();await models.getByText(/调用测试通过/).waitFor();
    await models.screenshot({path:path.join(output,'ai-model.png')});
    await enable.click();await detail.getByText('可以开始使用',{exact:true}).waitFor();
    await guide.locator('#guide-next:enabled').waitFor();assert(await guide.getByRole('button',{name:'下一步 · 接入手机'}).isEnabled());
    overrides.aiStatusExecutor=async()=>{throw Object.assign(Error(),{code:'E_EXECUTOR_TIMEOUT'});};
    await page.evaluate(()=>HC.controller('tools').load());
    await detail.getByRole('button',{name:'重新检查状态'}).waitFor();
    await detail.locator('.tool-section').first().screenshot({path:path.join(output,'ai-status-retry.png')});
    await page.setViewportSize({width:390,height:844});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await guide.locator('#tools-choices>summary').click();
    await guide.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).waitFor();
    assert.equal(attempts,freshInstall?0:2);assert.deepEqual(errors,[]);console.log('Verified CodeArts wizard through '+(freshInstall?'managed install':'host reuse')+', CSV import, model test, activation, next step and status retry.');return;
  }

  await guide.getByRole('button',{name:'下一步 · 接入手机'}).click();
  await guide.locator('#settings-device-list').waitFor({state:'attached'});
  const nextPhone=guide.getByRole('button',{name:'下一步 · 配置通知（可选）'});
  assert(await nextPhone.isDisabled());
  const guideGrant={id:'guide-fixture',deviceRequestId:'guide-phone',expires:null,revoked:false};
  const guidePhone={requestId:'guide-phone',grantId:guideGrant.id,state:'approved',relayPairing:true,relayState:'issued',
    relayEnvelope:{version:1,algorithm:'RSA-OAEP-256+A256GCM',keyCiphertext:Buffer.alloc(384).toString('base64'),
      iv:Buffer.alloc(12).toString('base64'),ciphertext:Buffer.alloc(32).toString('base64'),tag:Buffer.alloc(16).toString('base64')}};
  app.store.data.grants.push(guideGrant);app.store.data.deviceRequests.push(guidePhone);
  await guide.locator('#guide-actions').getByRole('button',{name:'重新检查',exact:true}).click();
  await nextPhone.click();
  await guide.locator('#settings-push').waitFor({state:'visible'});
  await guide.getByRole('button',{name:'跳过通知，继续'}).click();
  await page.reload();
  await guide.getByRole('heading',{name:'制作首个应用',exact:true}).waitFor();
  assert.equal(await guide.locator('#guide-status-push').innerText(),'已跳过');
  assert(await guide.getByRole('button',{name:'进入总览'}).isDisabled());
  // A created app needs a successful device delivery with matching identity and version.
  put(path.join(jobs,'tasks.json'),{version:1,tasks:[...businessTasks,{...businessTasks[0],kind:'create',appId:'timer',
    taskId:'guide-create',result:{bundleName:'com.fixture.timer',versionName:'1.0.0',versionCode:1000000}}]});
  await guide.getByRole('button',{name:'重新检查',exact:true}).click();
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1440,height:960});
  await guide.getByRole('button',{name:'进入总览'}).click();
  await page.waitForURL('**/#overview');
  assert.equal(app.store.data.guideStep,null);
  overrides.pushExecutor=guidePush;
  fs.writeFileSync(path.join(jobs,'tasks.json'),before);
  app.store.data.grants=app.store.data.grants.filter(g=>g.id!==guideGrant.id);
  app.store.data.deviceRequests=app.store.data.deviceRequests.filter(r=>r.requestId!==guidePhone.requestId);
  app.store.save();
  await page.locator('#overview-root').getByRole('heading',{name:'近期操作'}).waitFor();assert(!/初始化向导|准备节点，连接 AI/.test(await page.locator('#overview-root').innerText()));await page.screenshot({path:path.join(output,'overview.png'),fullPage:true});
  if(process.argv.includes('--guide-only')) {
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));
    console.log('Verified password gate, six embedded guide steps, reload, re-login and overview exit.');
    return;
  }
  const nav=async name=>{const link=page.locator(`.nav-link[data-page=${name}]`);if(await link.count())return link.click();if(name==='tasks'){await page.locator('.nav-link[data-page=overview]').click();return page.locator('#overview-root').getByRole('button',{name:'全部操作',exact:true}).click();}throw Error('E_NAV_TARGET');};
  const selectSettings=async section=>{const group=['phone','git','mcp'].includes(section)?'connections':'settings';if(!await page.locator('[data-settings-tab='+section+']').isVisible())await nav(group);await page.locator('[data-settings-tab='+section+']').click();};
  if(process.argv.includes('--sessions-only')){
    await nav('sessions');await page.locator('.session-row').filter({hasText:'界面讨论'}).click();
    await page.locator('.session-content').getByText(/每个会话固定使用一个 CLI/).waitFor();
    assert.match(await page.locator('.session-row').filter({hasText:'界面讨论'}).innerText(),/CodeArts.*已绑定/);
    assert.match(await page.locator('.session-content .help').first().innerText(),/CodeArts/);
    await page.getByLabel('会话 CLI',{exact:true}).selectOption('codebuddy');
    await page.locator('.session-list').getByText('没有匹配会话',{exact:true}).waitFor();assert.equal(await page.locator('.session-content .conversation').count(),0);
    await page.getByLabel('会话 CLI',{exact:true}).selectOption('codearts');await page.locator('.session-row').filter({hasText:'界面讨论'}).waitFor();
    await page.locator('.session-row').filter({hasText:'界面讨论'}).click();await page.locator('.session-content').getByText(/每个会话固定使用一个 CLI/).waitFor();
    await page.screenshot({path:path.join(output,'sessions-cli-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:path.join(output,'sessions-cli-mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));
    const report={passed:true,sessionCLIVisible:true,filterScopedAndClearsOldContent:true,readOnly:true,mobileNoOverflow:true};
    await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));return;
  }
  if(process.argv.includes('--layout-audit-only')){
    const baseline=process.argv.includes('--baseline'),sizes=[2560,1920,1440,1024,810,768,390,320],cases=[['overview'],['applications'],['sessions'],['tasks'],['logs'],['tools'],['tools',null,'codearts'],['models'],['models',null,'editor'],['connections','phone'],['connections','git'],['connections','mcp'],['settings','signing'],['settings','push'],['settings','security'],['settings','first'],['guide']],records=[];
    const serviceId='00000000-0000-4000-8000-000000000001',modelIds=['fixture-vision-model','fixture-text-model','fixture-long-context-model'];app.store.data.modelServices=[{id:serviceId,name:'布局检查 AI 服务',protocol:'openai_compatible',baseUrl:'https://model.example/v1',models:modelIds,revision:1,credentialsRef:'fixture-layout-key',modelCatalog:{checkedAt:now,models:modelIds.map((id,i)=>({id,name:id,contextWindow:131072,maxOutputTokens:8192,multimodal:i===0,inputModalities:i===0?['text','image']:['text'],outputModalities:['text']}))}}];require('../src/store.cjs').writePrivate(path.join(dir,'secrets','fixture-layout-key'),'fixture');app.store.save();
    for(const width of sizes){await page.setViewportSize({width,height:960});for(const [name,section,variant] of cases){await page.evaluate(async name=>{await HC.navigate(name);},name);if(section)await page.evaluate(async section=>{await HC.controller(HC.state.page).load({section});},section);if(name==='sessions'){await page.locator('.session-row').first().click();await page.evaluate(async()=>{await HC.controller('sessions').load({refresh:true});});}if(name==='models'&&await page.locator('#model-services-dialog').getByRole('button',{name:'查看模型（3）',exact:true}).count())await page.locator('#model-services-dialog').getByRole('button',{name:'查看模型（3）',exact:true}).click();if(variant==='codearts')await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();if(variant==='editor')await page.locator('#model-services-dialog').getByRole('button',{name:'编辑',exact:true}).click();
      const item=await page.evaluate(({name,section,variant})=>{const root=document.getElementById(section?'settings-'+section:name+'-root'),bar=document.querySelector('.topbar'),main=document.querySelector('.main-area'),r=root.getBoundingClientRect(),b=bar.getBoundingClientRect(),m=main.getBoundingClientRect();const rect=x=>({x:Math.round(x.x),right:Math.round(x.right),width:Math.round(x.width),height:Math.round(x.height)});const violations=[];if(document.documentElement.scrollWidth>innerWidth+1)violations.push('document-overflow');if(Math.abs(r.x-b.x)>2||Math.abs(r.right-b.right)>2)violations.push('content-boundary');if(m.right<innerWidth-2)violations.push('main-unused-width');
      const overflow=[...root.querySelectorAll('input:not([type=checkbox]),select,textarea,button')].filter(el=>{const x=el.getBoundingClientRect();if(x.width<1||x.height<1||el.closest('table,.log-screen,.session-list,.model-services-dialog'))return false;return x.left<r.left-2||x.right>r.right+2;}).map(el=>({tag:el.tagName,id:el.id,label:(el.getAttribute('aria-label')||el.textContent||el.name||'').slice(0,45)}));if(overflow.length)violations.push('control-overflow');
      const panels=[...root.querySelectorAll('.panel')].filter(el=>{const x=el.getBoundingClientRect();return x.width>0&&x.height>0;}).map(el=>({padding:getComputedStyle(el).padding,rect:rect(el.getBoundingClientRect())}));return {name,section,variant,width:innerWidth,root:rect(r),bar:rect(b),panels,overflow,violations};},{name,section,variant});records.push(item);
      if([1920,390].includes(width)&&(!section||section==='git'))await page.screenshot({path:path.join(output,(baseline?'before-':'after-')+width+'-'+name+(section?'-'+section:'')+(variant?'-'+variant:'')+'.png'),fullPage:true});
    }}
    await page.setViewportSize({width:1024,height:960});await page.evaluate(async()=>{await HC.navigate('models');});const modelView=page.locator('#model-services-dialog');await modelView.getByRole('button',{name:'查看模型（3）',exact:true}).click();const modelSearch=modelView.getByRole('searchbox',{name:'布局检查 AI 服务的模型搜索'});await modelSearch.fill('fixture');await modelSearch.focus();const horizontal=modelView.locator('.service-model-catalog .table-wrap');await horizontal.evaluate(el=>{el.scrollLeft=60;});const left=await horizontal.evaluate(el=>el.scrollLeft);assert.ok(left>0);await page.evaluate(async()=>{await HC.controller('models').resume();});assert.equal(await modelView.getByRole('button',{name:'收起模型',exact:true}).count(),1);assert.equal(await modelSearch.inputValue(),'fixture');assert.equal(await horizontal.evaluate(el=>el.scrollLeft),left);assert.equal(await modelSearch.evaluate(el=>el===document.activeElement),true);
    const violations=records.filter(r=>r.violations.length),result={baseline,cases:records.length,widths:sizes,violatingCases:violations.length,expandedModelFilterFocusAndHorizontalScrollPreserved:true,records,pageErrors:errors};await fsp.writeFile(path.join(output,'layout.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({baseline,cases:records.length,violations:violations.map(r=>({page:r.name,section:r.section,width:r.width,issues:r.violations,overflow:r.overflow})),pageErrors:errors}));if(!baseline){assert.deepEqual(errors,[]);assert.deepEqual(violations,[]);}return;
  }
  if(process.argv.includes('--experience-review-only')){
    const crypto=require('node:crypto'),native={...scope,sessionId:'native-fragments',title:'片段合并验收',boundToolId:'codebuddy',pinned:true,updatedAt:now},gone={...scope,sessionId:'native-deleted'};
    const sessionFile=path.join(jobs,'sessions.json'),sessionData=JSON.parse(fs.readFileSync(sessionFile));sessionData.sessions.push(native);sessionData.deletedSessions=[...(sessionData.deletedSessions||[]),gone];put(sessionFile,sessionData);fs.mkdirSync(path.join(jobs,'conversations'),{recursive:true});
    const logPath=item=>path.join(jobs,'conversations',crypto.createHash('sha256').update(JSON.stringify([item.ownerId,item.deviceId,item.sessionId])).digest('hex')+'.jsonl');
    const events=[];for(let n=0;n<12;n++){events.push({type:'user',requestId:'n'+n,text:'浏览器问题 '+n});for(const text of ['会话','恢复','通过，第 '+n+' 轮。'])events.push({type:'message',requestId:'n'+n,text});events.push({type:'complete',requestId:'n'+n});}
    const long='【全文开始】'+('正文内容。'.repeat(2000))+'【全文结束】';events.push({type:'user',requestId:'long',text:'长回复问题'});for(let i=0;i<long.length;i+=1800)events.push({type:'message',requestId:'long',text:long.slice(i,i+1800)});events.push({type:'complete',requestId:'long'});
    const writeLog=(item,rows)=>fs.writeFileSync(logPath(item),rows.map((e,i)=>JSON.stringify({seq:i+1,at:now,...e})).join('\n')+'\n');writeLog(native,events);writeLog(gone,[{type:'user',requestId:'deleted',text:'已删除讨论样本'},{type:'message',requestId:'deleted',text:'只读历史仍在'}]);const before=[sessionFile,logPath(native),logPath(gone)].map(f=>fs.readFileSync(f));
    await nav('sessions');await page.getByRole('searchbox',{name:'搜索会话',exact:true}).fill('片段合并验收');await page.getByRole('button',{name:'搜索',exact:true}).click();await page.locator('.session-row').filter({hasText:'片段合并验收'}).click();await page.locator('.conversation-range').getByText(/片段已合并/).waitFor();assert.equal(await page.locator('.conversation .message.assistant').count(),4);assert.ok(!(await page.locator('.conversation .message.assistant').allTextContents()).some(x=>/AI.*会话$/.test(x)));
    await page.getByRole('button',{name:/展开完整内容/}).click();await page.locator('.session-content').getByText(/【全文结束】/).waitFor();assert.equal((await page.locator('.session-content').innerText()).includes(long),true);
    for(let n=0;n<3;n++)await page.getByRole('button',{name:'查看更早的交流',exact:true}).click();await page.locator('.message.user').filter({hasText:'浏览器问题 0'}).waitFor();assert.equal(await page.getByRole('button',{name:'查看更早的交流',exact:true}).count(),0);const prompts=await page.locator('.message.user pre').allTextContents();assert.equal(new Set(prompts).size,13);assert.equal(prompts.length,13);
    await page.getByRole('searchbox',{name:'搜索会话',exact:true}).fill('');await page.getByRole('button',{name:'搜索',exact:true}).click();await page.getByRole('combobox',{name:'会话范围',exact:true}).selectOption('deleted');await page.locator('.session-row').filter({hasText:'已删除讨论样本'}).click();await page.locator('.session-content').getByText('只读历史仍在',{exact:true}).waitFor();assert.match(await page.locator('.session-content').innerText(),/不会恢复会话/);await page.screenshot({path:path.join(output,'deleted-history.png'),fullPage:true});for(const [n,f] of [sessionFile,logPath(native),logPath(gone)].entries())assert.deepEqual(fs.readFileSync(f),before[n]);
    await page.evaluate(()=>{HC.notify('notice');HC.notify(undefined);HC.notify('');});assert.equal(await page.locator('#notice').isVisible(),false);await page.evaluate(()=>HC.notify('配置资料已刷新'));await page.locator('#notice').getByText('操作提示',{exact:true}).waitFor();await page.locator('#notice').getByRole('button',{name:'关闭操作提示',exact:true}).click();assert.equal(await page.locator('#notice').isVisible(),false);
    await nav('tools');await page.locator('#tools-catalog .tool-item').first().waitFor();const states=await page.locator('#tools-catalog .tool-item').evaluateAll(rows=>rows.map(r=>r.dataset.setupState));assert.equal(states[0],'ready');const colors=await page.locator('#tools-catalog .tool-item').evaluateAll(rows=>rows.map(r=>({state:r.dataset.setupState,color:getComputedStyle(r).backgroundColor})));assert.notEqual(colors[0].color,colors.find(r=>r.state==='missing').color);await page.screenshot({path:path.join(output,'tools-ranked.png'),fullPage:true});
    await nav('connections');assert.deepEqual(await page.locator('[data-settings-tab]:visible').evaluateAll(xs=>xs.map(x=>x.dataset.settingsTab)),['phone','git','mcp']);await nav('settings');assert.deepEqual(await page.locator('[data-settings-tab]:visible').evaluateAll(xs=>xs.map(x=>x.dataset.settingsTab)),['signing','push','security','first']);
    await nav('models');const editor=page.locator('#model-services-dialog');await editor.getByRole('button',{name:'添加模型服务',exact:true}).click();const key=editor.locator('[name=apiKey]');await key.fill('fixture-model-draft');await editor.locator('[name=name]').fill('保留的编辑内容');await editor.locator('details.manual-models > summary').click();await page.evaluate(async()=>{for(let n=0;n<3;n++){Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});document.dispatchEvent(new Event('visibilitychange'));Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));await HC.controller('models').resume();}});assert.equal(await key.inputValue(),'fixture-model-draft');assert.equal(await editor.locator('[name=name]').inputValue(),'保留的编辑内容');assert.equal(await editor.locator('details.manual-models').getAttribute('open'),'');await key.fill('');await page.screenshot({path:path.join(output,'models-page.png'),fullPage:true});await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(output,'models-mobile.png'),fullPage:true});await nav('connections');assert.equal(await page.locator('#model-services-dialog [data-credential]').count(),0);assert.equal((await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}))).includes('fixture-model-draft'),false);assert.deepEqual(errors,[]);
    const result={passed:true,nativeFragmentsMerged:true,longReplyFullText:true,stableOlderPaginationWithoutDuplicates:true,deletedHistoryExplicitScopedAndReadOnly:true,sourceSnapshotsUnchanged:true,placeholderNoticesHidden:true,noticeHasContextAndDismiss:true,readyToolsFirstAndDistinctColor:true,firstClassModelsPage:true,settingsAndConnectionsSeparated:true,modelDraftAndDisclosureSurviveVisibility:true,explicitLeaveClearsKey:true,mobileNoOverflow:true,pageErrors:errors};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--codearts-custom-only')){
    page.on('dialog',d=>d.accept());const id='00000000-0000-4000-8000-000000000001';app.store.data.toolConfigurations={codearts:{credentialsRef:'fixture-aksk',validation:{state:'verified',models:['huaweicloud-maas/speed'],checkedAt:now},test:{state:'failed',model:'huaweicloud-maas/speed',code:'E_CODEARTS_QUOTA',checkedAt:now}}};app.store.data.modelServices=[{id,name:'opengw',protocol:'openai_compatible',models:['glm-5.3','glm-5.3-flash'],revision:1,credentialsRef:'already-saved'}];app.store.save();await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();const select=page.locator('#tools-codearts-model');assert.deepEqual(await select.locator('optgroup').evaluateAll(xs=>xs.map(x=>x.label)),['码道官方账号','opengw（第三方模型服务）']);assert.equal(await page.locator('#tools-codearts-test-result').isVisible(),true);await select.selectOption('service:'+id+':glm-5.3-flash');assert.equal(await page.locator('#tools-codearts-test-result').isVisible(),false);const sent=page.waitForRequest(r=>r.url().endsWith('/tools/codearts/test')&&r.method()==='POST');await page.getByRole('button',{name:'测试模型调用',exact:true}).click();const body=(await sent).postDataJSON();assert.deepEqual(body,{model:'glm-5.3-flash',serviceId:id,confirmUsage:true});await page.locator('#tools-codearts-test-result').getByText(/opengw.*模型调用已通过/).waitFor();assert.equal(await select.inputValue(),'service:'+id+':glm-5.3-flash');assert.equal(app.store.data.activeProfile.id,profile.id);assert.equal(app.store.data.toolConfigurations.codearts.test.serviceId,id);assert.equal(await page.getByRole('button',{name:'设为新会话默认',exact:true}).count(),0);assert.deepEqual(errors,[]);await page.screenshot({path:path.join(output,'custom-model-selected.png')});const result={passed:true,officialAndCustomGroups:true,reusesSavedService:true,sourceScopedErrors:true,selectedModelRetained:true,doesNotActivate:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--tool-next-step-only')){
    app.store.data.toolConfigurations={codearts:{credentialsRef:'fixture-codearts',validation:{state:'verified',models:['huaweicloud-maas/speed'],checkedAt:now},test:{state:'verified',version:'26.11.1',model:'huaweicloud-maas/speed',checkedAt:now}}};
    const candidate={id:'candidate-qwen',toolId:'qwen',model:'model-a',credentialsRef:'fixture-model'};app.store.data.profiles.push(candidate);app.store.data.profileChecks={[candidate.id]:{ready:true,version:'1.2.3',modelOptions:[candidate.model],model:candidate.model,credentialsRef:candidate.credentialsRef,checkedAt:now}};app.store.save();
    const codeartsProfile={id:'provider-codearts',toolId:'codearts',model:'huaweicloud-maas/speed',credentialsRef:'fixture-codearts'};app.store.data.profiles.push(codeartsProfile);app.store.data.profileChecks[codeartsProfile.id]={ready:true,authorized:true,version:'26.11.1',model:codeartsProfile.model,modelOptions:[codeartsProfile.model],credentialsRef:codeartsProfile.credentialsRef,checkedAt:now};app.store.save();
    await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();assert.match(await page.locator('#tools-next-step').innerText(),/选择模型并启用/);assert.equal(await page.getByRole('button',{name:'设为新会话默认',exact:true}).count(),1);assert(!/尚未接入本项目/.test(await page.locator('#tools-detail').innerText()));await page.locator('#tools-next-step').getByRole('button',{name:'选择要使用的模型',exact:true}).click();assert(await page.locator('#tools-profiles-section').isVisible());assert.equal(app.store.data.activeProfile.id,profile.id);await page.screenshot({path:path.join(output,'codearts-next-step.png')});
    await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();await page.locator('#tools-next-step').getByText('可以开始使用',{exact:true}).waitFor();
    await page.locator('#tools-catalog .tool-item').filter({hasText:'DeepSeek Harness'}).click();await page.locator('#tools-next-step').getByRole('button',{name:'添加模型服务',exact:true}).click();await page.locator('#model-services-dialog').waitFor({state:'visible'});await page.locator('#model-services-dialog').getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('#tools-catalog .tool-item').filter({hasText:'Qwen Code'}).click();await page.locator('#tools-next-step').getByText('选择模型并启用',{exact:true}).waitFor();await page.locator('#tools-next-step').getByRole('button',{name:'选择要使用的模型',exact:true}).click();assert.equal(await page.locator('#tools-profiles-section').isVisible(),true);app.store.data.profileChecks[candidate.id].ready=false;app.store.save();await page.evaluate(()=>HC.controller('tools').load());await page.locator('#tools-next-step').getByText('先测试模型连接',{exact:true}).waitFor();assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));const result={passed:true,codeartsCanEnable:true,viewingDoesNotActivate:true,connectionTestOptional:true,configurationAndTestActions:true,verifiedModelEnableAction:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--validation-feedback-only')){
    page.on('dialog',d=>d.accept());await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();await page.locator('#tools-codearts-form [name=ak]').fill('fixture-ak');await page.locator('#tools-codearts-form [name=sk]').fill('fixture-sk');await page.getByRole('button',{name:'保存码道配置',exact:true}).click();await page.getByText(/模型目录已读取：2 个模型/).waitFor();
    await page.getByRole('button',{name:'测试模型调用',exact:true}).click();const oldError=page.locator('#tools-codearts-test-result');await oldError.getByText(/账号权益或额度已用尽/).waitFor();await page.locator('#tools-codearts-model').selectOption('huaweicloud-maas/other-model');assert.equal(await oldError.isVisible(),false);await page.locator('#tools-codearts-model').selectOption('huaweicloud-maas/speed');assert(await oldError.isVisible());
    let release,started;const held=new Promise(r=>release=r),began=new Promise(r=>started=r);await page.route('**/console/api/v1/tools/codearts/check',async route=>{started();await held;await route.continue();});await page.getByRole('button',{name:'刷新官方模型目录',exact:true}).click();await began;assert.equal(await oldError.isVisible(),false);assert.equal(await page.locator('#tools-codearts-model').isDisabled(),true);await page.locator('#tools-codearts-validation-feedback').getByText('正在读取官方模型目录…',{exact:true}).waitFor();await page.evaluate(()=>HC.controller('tools').load());assert.equal(await page.locator('#tools-codearts-test-result').isVisible(),false);await page.screenshot({path:path.join(output,'codearts-check-pending.png')});release();await page.locator('#tools-codearts-model').waitFor();await page.waitForFunction(()=>!document.querySelector('#tools-codearts-model').disabled);assert.equal(await page.locator('#tools-codearts-test-result').isVisible(),false);assert.equal(app.store.data.toolConfigurations.codearts.test.state,'failed');assert.equal(app.store.data.toolConfigurations.codearts.test.model,'huaweicloud-maas/speed');
    await page.reload();await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();assert.equal(await page.locator('#tools-codearts-test-result').isVisible(),false);
    app.store.data.profileChecks={[profile.id]:{ready:false,version:profile.version,modelOptions:['default'],authorized:null,model:'default',credentialsRef:null,code:'E_FIXTURE_OLD',checkedAt:now}};app.store.save();await page.evaluate(()=>HC.controller('tools').load());await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();await page.getByText('调用未通过 · E_FIXTURE_OLD',{exact:true}).waitFor();let releaseProfile,startProfile;const profileHeld=new Promise(r=>releaseProfile=r),profileBegan=new Promise(r=>startProfile=r);await page.route('**/console/api/v1/profiles/account-codebuddy/test',async route=>{startProfile();await profileHeld;await route.continue();});await page.getByRole('button',{name:'重新验证模型',exact:true}).click();await profileBegan;assert.equal(await page.getByText('调用未通过 · E_FIXTURE_OLD',{exact:true}).isVisible(),false);await page.locator('#tools-profile-feedback').getByText('正在实际调用模型进行验证…',{exact:true}).waitFor();releaseProfile();await page.locator('#tools-profile-feedback').getByText(/模型验证通过/).waitFor();assert.equal(await page.getByText('调用未通过 · E_FIXTURE_OLD',{exact:true}).count(),0);assert.equal(app.store.data.activeProfile.id,profile.id);assert.deepEqual(errors,[]);const result={passed:true,oldErrorHiddenWhilePending:true,modelScopedError:true,pendingSurvivesRefresh:true,staleFailureHiddenAfterReload:true,otherCLIErrorReplaced:true,historyPreserved:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--model-catalog-only')){
    const serviceId='00000000-0000-4000-8000-000000000001';const ids=['glm-5.3','glm-5.3-flash','deepseek-v4-pro-0813','deepseek-v4.1-flash-1017','unlisted-model'];
    app.store.data.modelServices=[{id:serviceId,name:'opengw',protocol:'openai_compatible',baseUrl:'https://model.example/v1',models:ids,revision:1,credentialsRef:'fixture-model'}];require('../src/store.cjs').writePrivate(path.join(dir,'secrets','fixture-model'),'fixture');app.store.save();
    await nav('tools');await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();const dialog=page.locator('#model-services-dialog');
    const values=ids.map(id=>({id,name:id,contextWindow:1048576,multimodal:null}));const {normalizeModel,enrichModel}=require('../src/model-discovery.cjs');app.store.data.modelServices[0].modelCatalog={models:values.map(m=>enrichModel(normalizeModel(m))),checkedAt:now};app.store.save();
    // Open once with no persisted metadata, then show the now-cached result.
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();await dialog.getByRole('button',{name:'查看模型（5）',exact:true}).click();
    const table=dialog.locator('.service-model-table');assert.equal(await table.locator('tbody tr').count(),5);assert.equal(await table.locator('[data-multimodal=yes]').count(),2);assert.equal(await table.locator('[data-multimodal=no]').count(),2);assert.equal(await table.locator('[data-multimodal=unverified]').count(),1);assert.match(await table.innerText(),/1,048,576 tokens/);assert.equal(await table.getByRole('link',{name:'模型官方资料'}).count(),4);
    const search=dialog.getByRole('searchbox',{name:'opengw的模型搜索'});await search.fill('glm-5.3-flash');assert.equal(await table.locator('tbody tr').count(),1);await search.fill('');await dialog.getByRole('button',{name:'收起模型',exact:true}).click();assert.equal(await table.isVisible(),false);await dialog.getByRole('button',{name:'查看模型（5）',exact:true}).click();assert.equal(await dialog.locator('.service-model-table').count(),1);await page.screenshot({path:path.join(output,'models-desktop.png')});
    await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth));await page.screenshot({path:path.join(output,'models-mobile.png')});assert.equal(app.store.data.activeProfile.id,profile.id);assert.deepEqual(errors,[]);const result={passed:true,modelCount:5,multimodalYes:2,multimodalNo:2,unverified:1,search:true,collapse:true,desktopAndMobile:true,activeAccountPreserved:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--cli-validation-only')){
    page.on('dialog',d=>d.accept());await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();
    await page.locator('#tools-codearts-form [name=ak]').fill('fixture-ak');await page.locator('#tools-codearts-form [name=sk]').fill('fixture-sk');await page.getByRole('button',{name:'保存码道配置',exact:true}).click();await page.getByText(/模型目录已读取：1 个模型/).waitFor();assert.equal(await page.locator('#tools-codearts-model').inputValue(),'huaweicloud-maas/speed');await page.getByRole('button',{name:'测试模型调用',exact:true}).click();await page.getByText(/所选模型的账号权益或额度已用尽/).waitFor();
    await page.screenshot({path:path.join(output,'codearts-validation.png')});
    await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();const dialog=page.locator('#model-services-dialog');await dialog.getByRole('button',{name:'添加模型服务',exact:true}).click();await dialog.locator('[name=name]').fill('验证测试服务');await dialog.locator('[name=baseUrl]').fill('https://model.example/v1');await dialog.locator('[name=apiKey]').fill('fixture-model-key');await dialog.getByRole('button',{name:/扫描.*模型/}).click();await dialog.getByText('Model A · model-a',{exact:true}).waitFor();await dialog.locator('input[type=checkbox]').first().check();await dialog.getByRole('button',{name:/保存服务/}).click();await dialog.getByText(/接口模型目录检查通过/).waitFor();await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();const row=page.locator('#tools-detail article').filter({hasText:'验证测试服务'});await row.getByRole('button',{name:'验证模型',exact:true}).click();await row.getByText(/调用测试通过/).waitFor();assert.equal(app.store.data.activeProfile.id,profile.id);assert.deepEqual(errors,[]);await page.screenshot({path:path.join(output,'inactive-model-test.png')});const result={passed:true,automaticDirectoryCheck:true,quotaFailureVisible:true,inactiveProfileTest:true,activeAccountUnchanged:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--view-state-only')){
    await page.evaluate(()=>{window.__fixtureResumes=0;for(const name of ['tools','settings','sessions','applications','logs','guide']){const c=window.HC.controller(name),resume=c.resume||c.load;c.resume=async(...args)=>{try{return await resume.apply(c,args);}finally{window.__fixtureResumes++;}};}});
    const visibility=async value=>page.evaluate(value=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>value});Object.defineProperty(document,'hidden',{configurable:true,get:()=>value==='hidden'});document.dispatchEvent(new Event('visibilitychange'));},value);
    const bounce=async()=>{const before=await page.evaluate(()=>window.__fixtureResumes);await visibility('hidden');await visibility('visible');await page.waitForFunction(n=>window.__fixtureResumes>n,before);};
    await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();
    const facts=page.locator('#tools-detail .tool-facts'),editor=page.locator('#tools-codearts-form').locator('..'),ak=page.locator('#tools-codearts-form [name=ak]');
    await facts.locator('summary').click();await ak.focus();for(let i=0;i<3;i++){await bounce();assert.equal(await facts.getAttribute('open'),'');assert.equal(await editor.getAttribute('open'),'');assert.equal(await ak.inputValue(),'');assert.equal(await ak.evaluate(el=>el===document.activeElement),true);}
    await editor.locator(':scope > summary').click();await bounce();assert.equal(await editor.getAttribute('open'),null);assert.equal(await facts.getAttribute('open'),'');
    await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();const dialog=page.locator('#model-services-dialog');await dialog.getByRole('button',{name:'添加模型服务',exact:true}).click();await dialog.locator('[name=name]').fill('未保存的配置名称');await bounce();assert(await dialog.isVisible());assert.equal(await dialog.locator('[name=name]').inputValue(),'未保存的配置名称');await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await nav('settings');await selectSettings('signing');await page.locator('#settings-agc-credentials summary').click();await bounce();assert.equal(await page.locator('#settings-agc-credentials').getAttribute('open'),'');
    await selectSettings('mcp');await page.locator('#settings-mcp-form [name=name]').fill('尚未提交的客户端名称');await bounce();assert.equal(await page.locator('#settings-mcp-form [name=name]').inputValue(),'尚未提交的客户端名称');
    await nav('applications');const appSearch=page.locator('#applications-root input[type=search]');await appSearch.fill('尚未搜索的内容');await bounce();assert.equal(await appSearch.inputValue(),'尚未搜索的内容');
    await nav('logs');await page.getByLabel('日志级别',{exact:true}).selectOption('info');await page.getByLabel('日志关键词',{exact:true}).fill('尚未提交的日志关键词');await bounce();assert.equal(await page.getByLabel('日志级别',{exact:true}).inputValue(),'info');assert.equal(await page.getByLabel('日志关键词',{exact:true}).inputValue(),'尚未提交的日志关键词');
    await nav('sessions');await page.locator('.session-row').filter({hasText:'界面讨论'}).waitFor();let release;const gate=new Promise(r=>{release=r;});
    await page.route('**/console/api/v1/factory/sessions/chat-layout?**',async route=>{await gate;await route.continue();});await page.locator('.session-row').filter({hasText:'界面讨论'}).click();await visibility('hidden');release();await page.locator('.session-content').getByText(/全文结束标记/).waitFor();await visibility('visible');await page.waitForTimeout(100);assert(await page.locator('.session-content').getByText(/全文结束标记/).isVisible());await page.unroute('**/console/api/v1/factory/sessions/chat-layout?**');
    // Reordering/removing the selected row from the current page must not close its conversation.
    await page.route('**/console/api/v1/factory/sessions?**',route=>route.fulfill({json:{items:[],total:0,page:1,hasMore:false}}));await bounce();assert(await page.locator('.session-content').getByText(/全文结束标记/).isVisible());
    await page.getByLabel('会话范围',{exact:true}).selectOption('archived');await page.locator('.session-content').getByText('当前筛选不包含之前的会话，请从列表重新选择。',{exact:true}).waitFor();await page.unroute('**/console/api/v1/factory/sessions?**');
    await nav('settings');await selectSettings('signing');await page.evaluate(()=>history.replaceState(null,'','?settings=git#settings'));await page.locator('#page-refresh').click();assert.equal(await page.locator('[data-settings-tab=signing]').getAttribute('aria-selected'),'true');
    await page.evaluate(()=>{const c=window.HC.controller('settings');c.resume=()=>new Promise((resolve,reject)=>{window.__fixtureLateReject=reject;});});await visibility('hidden');await visibility('visible');await nav('applications');await page.evaluate(()=>window.__fixtureLateReject(Object.assign(Error('old-settings-error'),{code:'E_FIXTURE_LATE'})));await page.waitForTimeout(50);assert.equal(await page.locator('#page-feedback').textContent(),'');
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));await page.screenshot({path:path.join(output,'view-state.png'),fullPage:true});const result={passed:true,emptyToolEditorAndFocusRetained:true,toolOpenAndClosedDisclosuresRetained:true,emptyModelServiceDialogRetained:true,agcAndMcpDraftsRetained:true,applicationAndLogFiltersRetained:true,pendingConversationCompletesWhileHidden:true,conversationRetainedWhenRowMoves:true,explicitFilterChangeClearsSelection:true,settingsDeepLinkDoesNotOverrideActiveSection:true,lateResumeErrorCannotOverwriteAnotherPage:true,noExternalWrites:true};await fsp.writeFile(path.join(output,'view-state.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--visibility-only')){
    const visibility=async value=>page.evaluate(value=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>value});Object.defineProperty(document,'hidden',{configurable:true,get:()=>value==='hidden'});document.dispatchEvent(new Event('visibilitychange'));},value);
    const bounce=async()=>{await visibility('hidden');await page.waitForTimeout(40);await visibility('visible');await page.waitForTimeout(100);};
    await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();const ak=page.locator('#tools-codearts-form [name=ak]'),sk=page.locator('#tools-codearts-form [name=sk]');await ak.fill('fixture-ak-hidden');await sk.fill('fixture-sk-hidden');for(let i=0;i<3;i++){await bounce();assert.equal(await ak.inputValue(),'fixture-ak-hidden');assert.equal(await sk.inputValue(),'fixture-sk-hidden');}
    await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();const dialog=page.locator('#model-services-dialog');await dialog.getByRole('button',{name:'添加模型服务',exact:true}).click();await dialog.locator('[name=apiKey]').fill('fixture-model-hidden');await bounce();assert(await dialog.isVisible());assert.equal(await dialog.locator('[name=apiKey]').inputValue(),'fixture-model-hidden');await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await nav('settings');await selectSettings('signing');await page.locator('#settings-agc-credentials summary').click();const secret=page.locator('#settings-agc-form [name=clientSecret]');await secret.fill('fixture-agc-hidden');await bounce();assert.equal(await secret.inputValue(),'fixture-agc-hidden');
    await selectSettings('git');const git=page.locator('#git-provider-list .git-provider-card').first();await git.locator('[data-credential]').fill('fixture-git-hidden');await bounce();assert.equal(await git.locator('[data-credential]').inputValue(),'fixture-git-hidden');
    await selectSettings('mcp');await page.locator('#settings-mcp-form [name=name]').fill('窗口切换验证');await page.route('**/console/api/v1/mcp/clients',async route=>{if(route.request().method()==='POST')await page.waitForTimeout(100);await route.continue();});await page.locator('#settings-mcp-form button[type=submit]').click();await visibility('hidden');await page.locator('#settings-mcp-config').waitFor({state:'visible'});const config=await page.locator('#settings-mcp-config').inputValue();assert(config.includes('mcpServers'));await visibility('visible');await page.waitForTimeout(100);assert.equal(await page.locator('#settings-mcp-config').inputValue(),config);await page.unroute('**/console/api/v1/mcp/clients');
    await selectSettings('first');await page.getByRole('button',{name:'打开初始化向导',exact:true}).click();await page.getByRole('button',{name:'3. 连接 AI',exact:true}).click();await page.locator('#tools-choices>summary').click();await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();await ak.fill('fixture-guide-ak');await sk.fill('fixture-guide-sk');await bounce();assert.equal(await ak.inputValue(),'fixture-guide-ak');assert.equal(await sk.inputValue(),'fixture-guide-sk');assert(await page.locator('#guide-root #tools-root').isVisible());await page.getByRole('button',{name:'2. 应用签名',exact:true}).click();await secret.fill('fixture-guide-agc');await bounce();assert.equal(await secret.inputValue(),'fixture-guide-agc');
    assert(!(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}))).includes('fixture-guide-'));await nav('overview');assert.equal(await secret.inputValue(),'');assert.equal(await page.locator('#settings-mcp-config').inputValue(),'');assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')||p.endsWith('/mcp/clients')));const result={passed:true,visibilityEventsVerified:true,akAndSkRetainedAcrossThreeCycles:true,modelServiceEditorRetained:true,agcAndGitRetained:true,mcpResponseWhileHiddenRetained:true,guideAiAndSigningRetained:true,explicitNavigationStillClears:true,noCredentialStorage:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'visibility.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--credential-inputs-only')){
    await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();const ak=page.locator('#tools-codearts-form [name=ak]'),sk=page.locator('#tools-codearts-form [name=sk]');for(const field of [ak,sk]){assert.equal(await field.getAttribute('type'),'text');assert.equal(await field.getAttribute('autocomplete'),'off');assert.equal(await field.getAttribute('readonly'),null);}await ak.fill('fixture-ak-retained');await sk.fill('fixture-sk-retained');await ak.click();await sk.click();await page.evaluate(()=>window.HC.controller('tools').load());assert.equal(await ak.inputValue(),'fixture-ak-retained');assert.equal(await sk.inputValue(),'fixture-sk-retained');assert(!(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}))).includes('fixture-ak-retained'));await nav('overview');await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();assert.equal(await page.locator('#tools-codearts-form [name=ak]').inputValue(),'');assert.equal(await page.locator('#tools-codearts-form [name=sk]').inputValue(),'');
    await nav('settings');await selectSettings('signing');await page.locator('#settings-agc-credentials summary').click();const secret=page.locator('#settings-agc-form [name=clientSecret]');assert.equal(await secret.getAttribute('type'),'text');await secret.fill('fixture-agc-retained');await page.getByRole('button',{name:'刷新状态',exact:true}).click();assert.equal(await secret.inputValue(),'fixture-agc-retained');await selectSettings('security');assert.equal(await secret.inputValue(),'');assert.equal(await page.locator('#settings-security [name=currentPassword]').getAttribute('type'),'password');
    await selectSettings('git');const git=page.locator('#git-provider-list .git-provider-card').first();const token=git.locator('[data-credential]');assert.equal(await token.getAttribute('type'),'text');await token.fill('fixture-git-retained');await page.getByRole('button',{name:'刷新账号状态',exact:true}).click();assert.equal(await token.inputValue(),'fixture-git-retained');await selectSettings('mcp');assert.equal(await token.inputValue(),'');await selectSettings('git');assert.equal(await token.inputValue(),'');
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));const result={passed:true,visibleCredentialInputs:true,noPasswordFieldsInCredentialForms:true,akAndSkRetainedTogether:true,refreshRetainsEditing:true,agcAndGitCovered:true,noStorageDrafts:true,leaveClearsCredentials:true,adminPasswordsStillMasked:true};await fsp.writeFile(path.join(output,'credential-inputs.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--cli-config-audit')){
    await nav('tools');const catalog=await page.evaluate(()=>window.HC.api('/tools')),checked=[];
    for(let index=0;index<catalog.tools.length;index++){
      const tool=catalog.tools[index];await page.locator('#tools-catalog .tool-item').nth(index).click();assert.equal(await page.locator('#tools-detail input[name=model],#tools-detail input[name=apiKey]').count(),0,tool.id+' credential/model mixing');
      const passwords=await page.locator('#tools-detail [data-credential]').count();assert.equal(passwords,tool.id==='codearts'?2:0,tool.id+' unexpected credentials');
      if(!tool.capabilities.profile&&tool.id!=='codearts')assert.equal(await page.locator('#tools-detail').getByRole('heading',{name:'可用模型',exact:true}).count(),0);if(!tool.executionAdapter)assert.match(await page.locator('#tools-detail').innerText(),/尚未接入本项目/);
      assert(!/下方支持的 Web 模型配置/.test(await page.locator('#tools-detail').innerText()));const labels=await page.locator('#tools-detail>section:first-child a').allTextContents();assert.equal(new Set(labels).size,labels.length);checked.push(tool.id);
    }
    const services=require('../src/model-services.cjs');const manager=new services.ModelServices(app.store,{probeExecutor:async()=>({status:'installed_not_authorized',version:'1.2.3'}),codeartsExecutor:async(op,input)=>process.argv.includes('--codearts-custom-only')&&op==='test'&&input.serviceId?{ready:true,authorized:true,version:'26.11.1',model:input.model,serviceId:input.serviceId}:op==='check'?{models:process.argv.includes('--validation-feedback-only')?['huaweicloud-maas/speed','huaweicloud-maas/other-model']:['huaweicloud-maas/speed']}:(()=>{throw Object.assign(Error(),{code:'E_CODEARTS_QUOTA'});})()
  ,aiTestExecutor:async({profileId,model})=>{const p=app.store.data.profiles.find(p=>p.id===profileId);return {...p,profileId,model:model||p.model,version:p.version||'1.2.3',snapshotSha256:'a'.repeat(64),authorized:true,ready:true,checkedAt:new Date().toISOString()};}
  ,profilePrepareExecutor:async({profile:p})=>({active:false,ready:false,profileId:p.id,...p,version:'1.2.3',snapshotSha256:'a'.repeat(64)})});await manager.save(null,{name:'共享 API',protocol:'openai_compatible',baseUrl:'https://model.example/v1',apiKey:'fixture-only',models:['model-a']});const apiProfile=app.store.data.profiles.find(p=>p.toolId==='codebuddy'&&p.credentialsRef);const selected={...apiProfile,version:profile.version,snapshotSha256:'a'.repeat(64)};app.store.data.activeProfile=selected;Object.assign(invocation,selected,{profileId:selected.id});await page.evaluate(()=>window.HC.controller('tools').load());await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();const optional=page.locator('#tools-detail details').filter({has:page.getByText('使用 CodeBuddy 官方账号',{exact:true})});assert.equal(await optional.getAttribute('open'),null);assert.equal(await page.getByRole('button',{name:'连接官方账号',exact:true}).count(),0);await page.screenshot({path:path.join(output,'api-account-alternative.png')});
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));const result={passed:true,tools:checked,allCredentialFormsSeparated:true,noOrphanModelSections:true,apiAccountDoesNotPromptOfficialLogin:true,distinctOfficialLinks:true,realProviderCalls:false};await fsp.writeFile(path.join(output,'cli-config-audit.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--cli-status-only')){
    await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();assert.match(await page.locator('#tools-detail').innerText(),/当前使用 · 最近调用成功/);
    app.store.data.authorizations=[{id:'fixture',toolId:'codebuddy',profileId:profile.id,state:'authorized'}];invocation.authorized=null;invocation.ready=false;invocation.lastOutcome='failed';await page.evaluate(()=>window.HC.controller('tools').load());assert.match(await page.locator('#tools-detail').innerText(),/最近调用失败/);assert.equal(await page.getByRole('button',{name:/连接官方账号|重新登录官方账号/}).count(),0);assert(!/尚未启动|账号或模型尚未验证/.test(await page.locator('#tools-detail').innerText()));
    invocation.authorized=false;await page.evaluate(()=>window.HC.controller('tools').load());await page.getByRole('button',{name:'重新登录官方账号',exact:true}).waitFor();
    invocation.authorized=null;invocation.version='9.9.9';await page.evaluate(()=>window.HC.controller('tools').load());assert.match(await page.locator('#tools-detail').innerText(),/状态待检查/);assert.equal(await page.getByRole('button',{name:/连接官方账号|重新登录官方账号/}).count(),0);
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));const result={passed:true,lastSuccess:true,genericFailurePreservesOfficialLogin:true,explicitAuthFailureAllowsLogin:true,unavailableStatusDoesNotResetLogin:true,unexpectedWrites:0};await fsp.writeFile(path.join(output,'status-browser.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--model-services-only')){
    await nav('tools');await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();const dialog=page.locator('#model-services-dialog');await dialog.getByRole('button',{name:'添加模型服务',exact:true}).click();
    await dialog.getByLabel('服务名称',{exact:true}).fill('共享模型服务');await dialog.getByLabel('HTTPS Base URL',{exact:true}).fill('https://model.example/v1');const key=dialog.locator('[name=apiKey]');await key.click();await key.fill('fixture-shared-api-key');await dialog.getByRole('button',{name:'扫描可用模型',exact:true}).click();await dialog.getByText(/已识别 2 个模型/).waitFor();assert.equal(await dialog.getByRole('checkbox').count(),2);await page.screenshot({path:path.join(output,'model-scan.png')});await dialog.getByRole('button',{name:'保存服务',exact:true}).click();await dialog.getByText(/服务已保存，已自动接入 \d+ 个兼容工具/).waitFor();assert.ok(Object.values(app.store.data.modelServices[0].associations||{}).some(a=>a.state==='linked'));
    assert.equal(app.store.data.activeProfile.id,'account-codebuddy');assert.equal(await dialog.locator('[data-credential]').count(),0);await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();assert.equal(await page.getByRole('button',{name:'关联此服务和模型',exact:true}).count(),0);assert.equal(await page.getByText('使用模型服务',{exact:true}).count(),0);assert.equal(app.store.data.activeProfile.id,'account-codebuddy');assert.deepEqual(app.store.data.profiles.filter(p=>p.id.startsWith('model-')).map(p=>p.toolId).sort(),['codearts','codebuddy']);assert.equal(app.store.data.profiles.find(p=>p.id.startsWith('model-')).models.length,2);await page.getByLabel('共享模型服务的模型').selectOption('model-b');
    await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();await dialog.getByText(/个工作室工具已自动配置/).waitFor();await dialog.getByRole('button',{name:'编辑',exact:true}).click();assert.equal(await dialog.locator('[name=apiKey]').inputValue(),'');await dialog.getByRole('button',{name:'取消',exact:true}).click();await page.screenshot({path:path.join(output,'model-services.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();assert.equal(await page.locator('.codearts-help a').count(),3);if(!await page.locator('.codearts-help').isVisible())await page.getByText('账号配置帮助',{exact:true}).click();assert.match(await page.locator('.codearts-help').innerText(),/credentials.csv/);assert.equal(await page.locator('#tools-codearts-form [name=model]').count(),0);assert.match(await page.locator('.codearts-help').innerText(),/SK 仅能下载获取一次/);await page.screenshot({path:path.join(output,'codearts-help.png')});
    await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'模型与 API Key',exact:true}).click();await dialog.getByRole('button',{name:'添加模型服务',exact:true}).click();const otherKey=dialog.locator('[name=apiKey]');await otherKey.click();await otherKey.fill('fixture-clear-on-close');assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));await page.screenshot({path:path.join(output,'model-services-mobile.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();assert.equal(await dialog.locator('[data-credential]').count(),0);
    assert.deepEqual(errors,[]);const result={passed:true,sharedServiceCreated:true,modelsScanned:true,automaticCliAssociation:true,manualAssociationRemoved:true,activeOfficialAccountPreserved:true,secretNeverEchoed:true,secretClearedOnClose:true,codeartsOfficialGuidance:true,mobileOverflow:false,realProviderCalls:false};await fsp.writeFile(path.join(output,'model-services.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  if(process.argv.includes('--consistency-only')||process.argv.includes('--terminology-only')){
    const audited=[];
    const auditTerms=async()=>{
      if(!process.argv.includes('--terminology-only'))return;
      const text=(await page.locator('#app-view').innerText()).replaceAll('工厂助手','');
      assert(!/节点|工厂/.test(text),'Inconsistent console wording: '+text.match(/.{0,16}(?:节点|工厂).{0,16}/)?.[0]);
    };
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:960});
      for(const name of ['overview','applications','sessions','tasks','logs','tools','settings']){
        await nav(name);await page.waitForTimeout(60);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' overflow');
        await auditTerms();
        if(width===1440){const large=await page.locator('.main-area .button').evaluateAll(bs=>bs.filter(b=>b.getBoundingClientRect().width>0&&b.getBoundingClientRect().height>36).map(b=>b.textContent));assert.deepEqual(large,[],name+' large actions');}
        audited.push(width+':'+name);
      }
      for(const section of ['phone','signing','push','git','mcp','security','first']){
        await selectSettings(section);await page.waitForTimeout(50);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),section+' overflow');
        await auditTerms();
        if(width===1440){const stretched=await page.locator('#settings-'+section+' .form-grid>.button').evaluateAll(bs=>bs.filter(b=>b.getBoundingClientRect().width>320).map(b=>b.textContent));assert.deepEqual(stretched,[],section+' stretched actions');}
        audited.push(width+':settings/'+section);
      }
    }
    await page.setViewportSize({width:1440,height:960});await selectSettings('signing');
    await page.waitForFunction(()=>document.querySelector('#settings-agc-status').closest('.panel').dataset.setupState==='ready');
    assert.equal(await page.locator('#settings-agc-credentials').getAttribute('open'),null);await page.screenshot({path:path.join(output,'signing.png'),fullPage:true});
    await page.locator('#settings-agc-credentials summary').click();const secret=page.locator('#settings-agc-form [name=clientSecret]');assert.equal(await secret.getAttribute('readonly'),null);await secret.click();await secret.fill('fixture-no-send');
    await selectSettings('push');await page.waitForFunction(()=>document.querySelector('#settings-push-status').closest('.panel').dataset.setupState==='configured');assert.equal(await secret.inputValue(),'');
    assert.equal(await page.locator('#settings-push-start').isVisible(),false);assert.equal(await page.locator('#settings-push-configure').isVisible(),false);await page.screenshot({path:path.join(output,'push.png'),fullPage:true});
    await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();assert.equal(await page.getByRole('button',{name:'激活',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'启动官网授权',exact:true}).count(),0);
    await page.screenshot({path:path.join(output,'tools-compact.png'),fullPage:true});
    await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();const sk=page.locator('#tools-codearts-form [name=sk]');assert.equal(await sk.getAttribute('readonly'),null);await sk.click();await sk.fill('fixture-clear-me');await nav('overview');await nav('tools');await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();assert.equal(await page.locator('#tools-codearts-form [name=sk]').inputValue(),'');
    assert.deepEqual(errors,[]);assert(writes.every(p=>p.endsWith('/session')||p.endsWith('/password')));assert.deepEqual(fs.readFileSync(path.join(jobs,'tasks.json')),before);
    const result={passed:true,pages:7,settingsTabs:7,desktopAndMobile:true,checks:audited.length,compactActions:true,stateAwarePushActions:true,agcSecretCleared:true,toolSecretCleared:true,unexpectedWrites:0,errors};await fsp.writeFile(path.join(output,'consistency.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  await nav('applications');await page.getByRole('button',{name:'冒险大转盘',exact:true}).click();await page.locator('#detail-body').getByRole('heading',{name:'版本记录'}).waitFor();assert.match(await page.locator('#detail-body').innerText(),/1\.0\.1/);await page.screenshot({path:path.join(output,'application-detail.png')});await page.locator('#detail-close').click();
  await nav('sessions');await page.locator('.session-row').filter({hasText:'界面讨论'}).click();await page.waitForFunction(()=>document.querySelector('.conversation')?.textContent.includes('全文结束标记'));assert.equal(await page.locator('.conversation script').count(),0);await page.screenshot({path:path.join(output,'session-history.png'),fullPage:true});await page.getByLabel('搜索会话',{exact:true}).fill('no-such-conversation');await page.locator('.session-sidebar').getByRole('button',{name:'搜索',exact:true}).click();await page.locator('.session-list').getByText('没有匹配会话',{exact:true}).waitFor();assert.equal(await page.locator('.session-content .conversation').count(),0);
  await nav('tasks');await page.getByLabel('操作状态',{exact:true}).selectOption('failed');await page.getByRole('button',{name:'故障演示任务',exact:true}).click();await page.locator('#detail-body').getByText('原始指令',{exact:true}).waitFor();await page.locator('#detail-body').getByRole('button',{name:'操作日志',exact:true}).click();await page.locator('#detail-body').getByText('构建与签名输出',{exact:true}).waitFor();await page.locator('#detail-body').getByText('fixture build output: compile failed at page',{exact:true}).waitFor();assert.equal(await page.locator('#detail-body').evaluate(x=>getComputedStyle(x).overflowY),'auto');await page.locator('#detail-body').getByRole('button',{name:'下一页',exact:true}).click();await page.locator('#detail-body').getByText('构建事件 11',{exact:true}).waitFor();assert.match(await page.locator('#detail-body').innerText(),/fixture 编译诊断|E_FIXTURE_BUILD/);assert(!(await page.locator('#detail-body').innerText()).includes('null'));const taskDownload=page.waitForEvent('download');await page.locator('#detail-body').getByRole('button',{name:'下载本页',exact:true}).click();const taskFile=await taskDownload;await taskFile.saveAs(path.join(output,'fixture-task-log.txt'));assert.match(fs.readFileSync(path.join(output,'fixture-task-log.txt'),'utf8'),/fixture 编译诊断/);await page.screenshot({path:path.join(output,'task-logs.png')});await page.locator('#detail-close').click();await page.getByRole('button',{name:'签名结果待确认',exact:true}).click();await page.locator('#detail-body').getByRole('button',{name:'操作日志',exact:true}).click();await page.locator('#detail-body').getByText(/不要直接重试/).first().waitFor();assert.equal(await page.locator('#detail-body .task-log-event.compact').count(),1);assert.equal(await page.locator('#detail-body .task-log-raw p').isVisible(),false);await page.locator('#detail-body').getByRole('button',{name:'刷新本页',exact:true}).click();await page.locator('#detail-body').getByText(/不要直接重试/).first().waitFor();await page.locator('#detail-close').click();
  const exportedTaskLog=fs.readFileSync(path.join(output,'fixture-task-log.txt'),'utf8');assert.match(exportedTaskLog,/338\.5 KB（346,587 字节）/);assert.match(exportedTaskLog,/构建事件 10 · 已结束/);assert.doesNotMatch(exportedTaskLog,/执行中/);
  await page.getByLabel('操作状态',{exact:true}).selectOption('running');await page.getByRole('button',{name:'运行中演示任务',exact:true}).click();await page.locator('#detail-body').getByRole('button',{name:'操作日志',exact:true}).click();await page.locator('#detail-body .task-log-event').first().waitFor();assert.deepEqual(await page.locator('#detail-body .task-log-event .tag').allTextContents(),['已结束','已结束','已结束','过程记录','执行中']);await page.locator('#detail-close').click();
  await page.getByLabel('操作状态',{exact:true}).selectOption('succeeded');await page.getByRole('button',{name:'安装冒险大转盘',exact:true}).click();await page.locator('#detail-body').getByRole('button',{name:'操作日志',exact:true}).click();await page.locator('#detail-body .task-log-event').first().waitFor();assert.deepEqual(await page.locator('#detail-body .task-log-event .tag').allTextContents(),['已结束','已完成']);await page.locator('#detail-close').click();
  await nav('logs');await page.locator('.log-screen').getByText(/构建完成/).waitFor();assert(!(await page.locator('.log-screen').innerText()).includes('test-secret'));const pending=page.waitForEvent('download');await page.getByRole('button',{name:'导出当前页'}).click();const download=await pending;await download.saveAs(path.join(output,'fixture-export.log'));assert(!fs.readFileSync(path.join(output,'fixture-export.log'),'utf8').includes('test-secret'));await page.screenshot({path:path.join(output,'service-logs.png'),fullPage:true});const logPattern='**/console/api/v1/factory/service-logs?**';await page.route(logPattern,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'E_CONSOLE_LOGS',next:'fixture log failure'}})}));await page.getByLabel('日志级别',{exact:true}).selectOption('err');await page.locator('.log-summary').getByText(/不代表当前筛选/).waitFor();assert.equal(await page.getByRole('button',{name:'导出当前页',exact:true}).isDisabled(),true);await page.unroute(logPattern);await page.getByLabel('日志级别',{exact:true}).selectOption('');await page.getByRole('button',{name:'导出当前页',exact:true}).waitFor();await page.waitForFunction(()=>!document.querySelector('#logs-root button[disabled]')||document.querySelector('.log-screen').dataset.stale==='false');
  await nav('tools');await page.locator('#tools-catalog .tool-item').first().waitFor();assert.equal((await page.locator('#tools-catalog .tool-item strong').allTextContents())[0],'CodeBuddy');assert.equal(await page.locator('#tools-catalog .tool-item').first().getAttribute('data-setup-state'),'ready');const filterY=await page.locator('.tool-filters select').evaluateAll(xs=>xs.map(x=>x.getBoundingClientRect().y));assert.equal(filterY[0],filterY[1]);assert.equal(await page.locator('#tools-detail > .panel').count(),0);assert.equal(await page.locator('#tools-detail').evaluate(x=>getComputedStyle(x).overflowY),'auto');await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();assert.equal(await page.getByRole('button',{name:'启动官网授权',exact:true}).count(),0);await page.locator('#tools-catalog .tool-item').filter({hasText:'Qwen Code'}).click();await page.locator('#tools-catalog .tool-item').filter({hasText:'CodeBuddy'}).click();assert.equal(await page.getByRole('button',{name:'启动官网授权',exact:true}).count(),0);await page.screenshot({path:path.join(output,'tools.png'),fullPage:true});const toolsPattern='**/console/api/v1/tools';await page.route(toolsPattern,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'E_EXECUTOR_UNAVAILABLE',next:'fixture tools failure'}})}));await page.locator('#page-refresh').click();await page.locator('#tools-page-feedback').getByText(/暂不可用/).waitFor();assert.equal(await page.locator('#notice').isVisible(),false);await page.unroute(toolsPattern);await page.locator('#page-refresh').click();await page.locator('#notice').getByText('内容已刷新',{exact:true}).waitFor();await page.locator('#tools-catalog .tool-item').filter({hasText:'华为云码道'}).click();const codeartsForm=page.locator('#tools-codearts-form');await codeartsForm.locator('[name=ak]').click();await codeartsForm.locator('[name=ak]').fill('fixture-ak');await codeartsForm.locator('[name=sk]').click();await codeartsForm.locator('[name=sk]').fill('fixture-sk');const configRefreshPattern='**/console/api/v1/tools';await page.route(configRefreshPattern,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'E_EXECUTOR_UNAVAILABLE',next:'fixture refresh failure'}})}));await codeartsForm.locator('button[type=submit]').click();await page.locator('#tools-config-feedback').getByText(/状态刷新失败/).waitFor();assert.match(await page.locator('#tools-config-feedback').innerText(),/保存|成功/);assert.equal(await codeartsForm.locator('[name=sk]').inputValue(),'');await page.unroute(configRefreshPattern);
  await nav('settings');await page.getByRole('tab',{name:'首次配置',exact:true}).click();await page.locator('#settings-first').getByText('准备个人工作室',{exact:true}).waitFor();await page.getByRole('tab',{name:'应用签名',exact:true}).click();await page.screenshot({path:path.join(output,'settings.png'),fullPage:true});
  assert.equal(await page.locator('#settings-agc-status').evaluate(el=>el.closest('.panel').dataset.setupState),'ready');
  assert.equal(await page.locator('#settings-agc-credentials').getAttribute('open'),null);
  await page.locator('#settings-agc-credentials summary').click();const agcSecret=page.locator('#settings-agc-form [name=clientSecret]');assert.equal(await agcSecret.getAttribute('readonly'),null);await agcSecret.click();await agcSecret.fill('fixture-never-submit');
  await selectSettings('push');await page.waitForFunction(()=>document.querySelector('#settings-push-status').closest('.panel').dataset.setupState==='configured');
  assert.equal(await agcSecret.inputValue(),'');assert.equal(await page.locator('#settings-push-start').isVisible(),false);assert.equal(await page.locator('#settings-push-configure').isVisible(),false);
  await page.screenshot({path:path.join(output,'push-configured.png'),fullPage:true});

  await selectSettings('mcp');
  const mcpForm=page.locator('#settings-mcp-form');assert.equal(await mcpForm.locator('[name=permission]').inputValue(),'read');
  await mcpForm.locator('[name=name]').fill('示例电脑 AI');await mcpForm.locator('[type=submit]').click();await page.locator('#settings-mcp-config').waitFor({state:'visible'});
  const mcpConfig=JSON.parse(await page.locator('#settings-mcp-config').inputValue()).mcpServers.hespercraft;
  const listed=await fetch(mcpConfig.url,{method:'POST',headers:{...mcpConfig.headers,Accept:'application/json, text/event-stream','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal((await listed.json()).result.tools.length,10);
  await selectSettings('security');assert.equal(await page.locator('#settings-mcp-config').inputValue(),'');await selectSettings('mcp');assert.equal(await page.locator('#settings-mcp-config').inputValue(),'');
  page.once('dialog',dialog=>dialog.accept());await page.locator('#settings-mcp-clients').getByRole('button',{name:'撤销',exact:true}).click();await page.locator('#settings-mcp-clients').getByText('已撤销',{exact:true}).waitFor();
  assert.equal((await fetch(mcpConfig.url,{method:'POST',headers:{...mcpConfig.headers,Accept:'application/json, text/event-stream','Content-Type':'application/json'},body:'{}'})).status,401);
  const mcpOutput=path.join(output,'mcp');await fsp.mkdir(mcpOutput,{recursive:true});await page.screenshot({path:path.join(mcpOutput,'mcp-access.png'),fullPage:true});
  const buttonAudit=[];
  for(const name of ['overview','applications','sessions','tasks','logs','tools','settings']){await nav(name);const oversized=await page.locator('.main-area .button').evaluateAll(buttons=>buttons.filter(b=>b.getBoundingClientRect().width>0&&b.getBoundingClientRect().height>36).map(b=>b.textContent));assert.deepEqual(oversized,[],name+' oversized buttons');buttonAudit.push(name);}
  for(const section of ['phone','signing','push','mcp','security','first']){await selectSettings(section);const stretched=await page.locator('#settings-'+section+' .form-grid>.button').evaluateAll(buttons=>buttons.filter(b=>b.getBoundingClientRect().width>0&&b.getBoundingClientRect().width>320).map(b=>b.textContent));assert.deepEqual(stretched,[],section+' stretched buttons');}
  await page.setViewportSize({width:390,height:844});for(const name of ['overview','applications','tasks','logs','tools','settings']){await nav(name);await page.waitForTimeout(80);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),name+' horizontal overflow');}assert.equal(await page.locator('#logout-button').isVisible(),true);await page.screenshot({path:path.join(output,'mobile.png'),fullPage:true});
  assert.deepEqual(errors,[]);assert.equal(writes.filter(p=>!p.endsWith('/session')&&!p.endsWith('/password')&&!p.endsWith('/mcp/clients')&&!p.endsWith('/tools/codearts/configuration')).length,0);assert.deepEqual(fs.readFileSync(path.join(jobs,'tasks.json')),before);
  const result={surface:'isolated real Control server/browser',pages:7,firstPasswordGate:true,applicationsAndVersions:true,fullSessionHistory:true,taskEventPagination:true,redactedLogExport:true,toolSelectionNoSideEffects:true,setupSeparated:true,sessionFilterClearsOldContent:true,failedLogFilterBlocksExport:true,failedRefreshNeverClaimsSuccess:true,confirmedWriteSurvivesReadFailure:true,mobileNoOverflow:true,compactButtonsAcrossPages:buttonAudit,configuredPushHidesSetup:true,agcSecretClearedOnTabChange:true,unexpectedWrites:0,errors};await fsp.writeFile(path.join(output,'acceptance.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();await new Promise(r=>app.server.close(r));fs.rmSync(dir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
