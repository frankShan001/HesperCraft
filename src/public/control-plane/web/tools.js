(() => {
  'use strict';
  const HC=window.HC;
  const $=id=>HC.$(id);
  const el=(tag,className,text)=>HC.el(tag,{className,text});
  const action=(label,callback,className='button secondary')=>{const b=el('button',className,label);b.type='button';b.addEventListener('click',callback);return b;};
  const feedbackState=new Map();
  const note=(target,text,error=false)=>{if(!target)return;target.textContent=text;target.classList.toggle('error',error);if(target.id&&target.id!=='tools-page-feedback')feedbackState.set(`${target.dataset.toolId||selected}:${target.id}`,{text,error});};
  const code=error=>error?.code||'NETWORK';
  const tiers={installed_recipe:'集成安装',manual_guided:'AI 协同安装',not_compatible:'当前工作室不兼容'};
  const classes={open_source:'开源',commercial:'商业',source_available:'可查看源码'};
  const jobStates={queued:'排队中',running:'执行中',succeeded:'安装完成，待配置',failed:'失败',interrupted:'已中断'};
  const authStates={starting:'正在启动',waiting:'等待官网确认',authorized:'已授权',expired:'已过期',cancelled:'已取消',failed:'授权失败',unsupported:'不支持'};
  const authorizationKey='hespercraft-codebuddy-authorization-id';
  let built=false,alive=false,epoch=0,tools=[],setup=null,capabilities=null,jobs=[],profiles=[],profileChecks={},modelServices=[],serviceBindings={};
  let codeartsPending=false,codeartsSelectedModel='',ignoredCodeartsTest='';const pendingProfiles=new Set(),ignoredProfileChecks=new Map(),profileModels=new Map();
  const checkStamp=value=>value?[value.checkedAt,value.model,value.serviceId,value.state,value.code,value.ready].join(':'):'';
  function clearFeedback(tool,id){feedbackState.delete(`${tool}:${id}`);const node=$(id);if(node?.dataset.toolId===tool){node.textContent='';node.classList.remove('error');}}
  function beginCodeArts(){codeartsPending=true;ignoredCodeartsTest=checkStamp(selectedTool()?.configurationTest);clearFeedback('codearts','tools-codearts-validation-feedback');clearFeedback('codearts','tools-config-feedback');for(const node of $('tools-detail').querySelectorAll('[data-codearts-result]'))node.hidden=true;for(const node of $('tools-detail').querySelectorAll('[data-codearts-control]'))node.disabled=true;}
  let selected='',plan=null,auth=null,installKey='',jobTimer=null,authTimer=null,jobPolling=false,authPolling=false,busy=false;
  let guide=null,guideTool='',filterText='',filterClass='',filterInstall='',drafts=new Map();const detailViews=new Map();
  const inWizard=()=>!!$('tools-root').closest('#guide-root');
  const selectedTool=()=>tools.find(t=>t.id===selected);
  const installed=t=>t?.nodeInstalled===true;
  const toolName=t=>t.id==='codearts'?'华为云码道 / CodeArts':t.name||t.id;
  const priority={codearts:0,deepseek_harness:1,codebuddy:2};
  const activeFor=t=>setup?.activeToolId===t?.id;
  const authorized=t=>installed(t)&&t.nodeVersionVerified===true&&(activeFor(t)?setup.authorization:t.authorizationStatus)==='authorized';
  const ready=t=>authorized(t)&&(activeFor(t)?setup.state:t.readiness)==='ready';
  const methods=t=>Array.isArray(t?.authMethods)?t.authMethods:[];

  function build(){
    if(built)return;built=true;
    const root=$('tools-root');const layout=el('div','tool-layout');root.append(layout);
    const left=el('section','panel tool-sidebar');layout.append(left);
    const heading=el('div','section-head'),servicesButton=action('模型与 API Key',openServices,'button primary');servicesButton.id='tools-services-button';servicesButton.disabled=!capabilities;heading.append(el('h2','','AI 工具'),servicesButton);left.append(heading);const shortcut=el('p','help','添加 AI 服务的 API Key 和模型，保存一次供多个工具使用。');left.append(shortcut);
    const selector=el('details','tool-choices');selector.id='tools-choices';selector.open=true;
    selector.append(el('summary','','选择其他 AI 工具'));left.append(selector);
    const search=document.createElement('input');search.type='search';search.placeholder='搜索名称、发行方式…';search.setAttribute('aria-label','搜索工具');search.addEventListener('input',()=>{filterText=search.value.trim().toLowerCase();renderList();});selector.append(search);
    const filters=el('div','tool-filters');selector.append(filters);
    const classification=document.createElement('select');classification.setAttribute('aria-label','工具分类');
    for(const [value,label] of [['','全部类型'],['open_source','开源'],['commercial','商业'],['source_available','可查看源码']]){const option=document.createElement('option');option.value=value;option.textContent=label;classification.append(option);}classification.addEventListener('change',()=>{filterClass=classification.value;renderList();});filters.append(classification);
    const install=document.createElement('select');install.setAttribute('aria-label','安装状态');
    for(const [value,label] of [['','全部状态'],['installed','已安装'],['not_installed','未安装'],['check_failed','检查失败']]){const option=document.createElement('option');option.value=value;option.textContent=label;install.append(option);}install.addEventListener('change',()=>{filterInstall=install.value;renderList();});filters.append(install);
    const list=el('div','tool-list');list.id='tools-catalog';selector.append(list);
    const right=el('section','panel tool-detail');right.id='tools-detail';right.tabIndex=0;right.setAttribute('aria-label','工具详情，可滚动');layout.append(right);
    const status=el('p','feedback');status.id='tools-page-feedback';status.setAttribute('role','status');root.append(status);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&alive){scheduleJob();scheduleAuth();}else{clearTimeout(jobTimer);clearTimeout(authTimer);}});
  }
  async function load(){
    build();
    const guided=inWizard(),selector=$('tools-choices');
    if(selector.dataset.guided!==String(guided)){
      selector.open=!guided;selector.dataset.guided=String(guided);
      const services=$('tools-services-button');
      if(guided)selector.querySelector('summary').after(services);
      else $('tools-root').querySelector('.tool-sidebar .section-head').append(services);
      if(guided){selected='';filterText='';filterClass='';filterInstall='';selector.querySelector('input').value='';for(const field of selector.querySelectorAll('select'))field.value='';}
    }
    alive=true;epoch++;const serial=epoch;
    try{const [toolData,setupData,caps,jobData,profileData]=await Promise.all([HC.api('/tools'),HC.api('/setup'),HC.api('/capabilities'),HC.api('/jobs'),HC.api('/profiles')]);
      if(!alive||serial!==epoch)return;
      $('tools-services-button').disabled=false;tools=Array.isArray(toolData.tools)?toolData.tools.slice().sort((a,b)=>(priority[a.id]??3)-(priority[b.id]??3)):[];setup=setupData;capabilities=caps;
      jobs=Array.isArray(jobData.jobs)?jobData.jobs:[];profiles=Array.isArray(profileData.profiles)?profileData.profiles:[];profileChecks=profileData.checks||{};
      if(caps.modelServices){const data=await HC.api('/model-services');if(!alive||serial!==epoch)return;modelServices=data.services;serviceBindings=data.bindings;}
      if(!auth&&!(setup?.activeToolId==='codebuddy'&&setup?.authorization==='authorized')){
        try{const id=sessionStorage.getItem(authorizationKey);if(/^[0-9a-f-]{36}$/i.test(id||'')){const result=await HC.api('/authorizations/'+encodeURIComponent(id));if(alive&&serial===epoch)auth=result.authorization;}}catch{}
      }
      const preferred=new URLSearchParams(location.search).get('tool');
      if(!selected&&tools.some(t=>t.id===preferred))selected=preferred;
      if(!selected&&tools.some(t=>t.id===setup?.activeToolId))selected=setup.activeToolId;
      if(!selected||!tools.some(t=>t.id===selected))selected=tools[0]?.id||'';
      renderList();renderDetail();note($('tools-page-feedback'),'');scheduleJob();scheduleAuth();
    }catch(error){if(serial===epoch){note($('tools-page-feedback'),`工具状态暂不可用（${code(error)}），请刷新页面重试。`,true);throw error;}}
  }
  function stop(){saveDraft();closeServices();for(const input of $('tools-root').querySelectorAll('[data-credential]'))input.value='';alive=false;epoch++;clearTimeout(jobTimer);clearTimeout(authTimer);jobTimer=null;authTimer=null;}
  function choose(id){if(id===selected)return;saveDraft();HC.clearCredentials($('tools-detail'));selected=id;plan=null;guide=null;guideTool='';renderList();renderDetail();$('tools-detail').scrollTop=0;scheduleJob();scheduleAuth();}
  const canTestProfiles=t=>t.capabilities?.profile===true||t.modelInvocationAdapter===true;
  function currentCodeArtsTest(t){const test=t.configurationTest;if(!test)return null;if(test.serviceId){const service=modelServices.find(s=>s.id===test.serviceId);if(!service||test.serviceRevision!==service.revision||!service.models.includes(test.model))return null;}if(test.state==='verified'&&test.version!==t.nodeVersion)return null;return test;}
  function validProfileCheck(p,t){const c=profileChecks[p.id];return c&&(c.credentialsRef||null)===(p.credentialsRef||null)&&(c.endpoint||null)===(p.endpoint||null)&&c.version===t.nodeVersion&&JSON.stringify(c.modelOptions||[c.model])===JSON.stringify(p.models||[p.model])?c:null;}
  function modelTestPassed(t){if(t.id==='codearts')return currentCodeArtsTest(t)?.state==='verified';return profiles.some(p=>p.toolId===t.id&&validProfileCheck(p,t)?.ready===true)||activeFor(t)&&(setup?.modelState||setup?.state)==='ready';}
  const limited=t=>installed(t)&&t.nodeVersionVerified!==false&&t.executionAdapter!==true;
  function testedProfiles(t){return profiles.filter(p=>p.toolId===t.id&&validProfileCheck(p,t)?.ready===true);}
  function statusLabel(t){if(!installed(t))return t.nodeInstalled===false?'未安装':'检查失败';if(t.nodeVersionVerified===false)return '安装验证未通过';if(limited(t))return modelTestPassed(t)?'模型调用已通过':t.configurationSaved?'模型已配置 · 待测试':t.capabilities?.modelTest?'尚未配置模型':'暂未接入本项目';if(ready(t))return '新会话默认 · 最近调用成功';if(activeFor(t)){if(setup?.authorization==='unauthorized')return '新会话默认 · 授权已失效';if(authorized(t))return setup?.lastOutcome==='failed'?'新会话默认 · 最近调用失败':'新会话默认 · 已授权';return '新会话默认 · 状态待检查';}if(testedProfiles(t).length)return '可启用';if(t.configurationSaved||profiles.some(p=>p.toolId===t.id))return '模型待验证';return '尚未连接账号或模型';}
  function jumpToTool(id){const target=$(id);if(!target)return;const details=target.closest('details');if(details)details.open=true;target.scrollIntoView({block:'start'});const focus=target.matches('input,select,button')?target:target.querySelector('select,input,button');if(focus)focus.focus({preventScroll:true});}
  function nextStep(t){
    if(t.nodeInstalled==null||installed(t)&&t.nodeVersionVerified===false)return {title:'先检查工具安装',hint:'下一步：重新检查安装',text:'安装状态尚未确认。先重新检查，再继续配置账号和模型。',label:'重新检查安装',run:refreshState};
    if(!installed(t)){if(t.supportTier==='not_compatible')return {title:'当前环境无法安装此工具',hint:'当前环境不兼容',text:'请从列表选择兼容当前环境的工具。'};return {title:'先安装工具',hint:t.supportTier==='manual_guided'?'下一步：获取协同安装说明':'下一步：安装工具',text:t.supportTier==='manual_guided'?'先获取安装说明，交给服务器上的 AI CLI 协助安装；完成后回到这里检查。':'安装完成后，再连接账号或模型服务并测试。',label:t.supportTier==='manual_guided'?'查看安装说明':'前往安装',run:()=>jumpToTool('tools-install-section')};}
    if(activeFor(t) && setup?.modelState==='status_unavailable')return {title:'当前 AI 状态待核对',hint:'下一步：重新检查状态',text:setup.next,label:'重新检查状态',run:refreshState};
    if(limited(t)){
      const available=tools.find(x=>activeFor(x)&&ready(x)&&x.executionAdapter===true)||tools.find(x=>ready(x)&&x.executionAdapter===true),alternative=available||tools.find(x=>installed(x)&&x.executionAdapter===true)||tools.find(x=>x.executionAdapter===true);
      return {title:'模型测试与工厂助手是两项能力',hint:'工厂助手：尚未接入',text:(t.capabilities?.modelTest?'当前支持模型连接测试，尚未接入本项目的工厂助手。测试通过后仍不能用于手机连续会话和应用创作。':'当前只提供安装管理，尚未接入本项目的模型测试和工厂助手。')+(available?`请先使用当前可用的 ${toolName(available)}。`:alternative?`请先配置 ${toolName(alternative)}，按提示测试模型后使用。`:'请先选择已支持工作室任务的其他工具。'),label:available?'查看当前可用工具':alternative?'配置 '+toolName(alternative):null,run:alternative?()=>choose(alternative.id):null,secondary:t.id==='codearts'?{label:t.configurationSaved?'查看连接测试（可选）':'查看账号配置（可选）',run:()=>jumpToTool(t.configurationSaved?'tools-codearts-validation':'tools-codearts-form')}:canTestProfiles(t)?(profiles.some(p=>p.toolId===t.id)?{label:'查看模型测试',run:()=>jumpToTool('tools-profiles-section')}:{label:'添加模型服务',run:openServices}):null};
    }
    if(ready(t)&&activeFor(t))return {title:'可以开始使用',hint:'打开手机工厂助手新建对话；已有对话继续使用原 CLI',text:'打开手机上的“工厂助手”，发送需求即可使用此工具。这里用于管理账号、模型和运行环境。'};
    if(activeFor(t)&&setup?.authorization==='unauthorized')return {title:'先恢复账号连接',hint:'下一步：重新连接账号或更换模型服务',text:'当前授权已失效。请在下方重新连接账号，或选择其他可用模型。',label:'前往账号配置',run:()=>jumpToTool('tools-account-section')};
    if(activeFor(t))return {title:'先验证当前模型',hint:'下一步：验证当前模型',text:'请先测试当前模型连接，验证通过后即可打开手机工厂助手使用。',label:'前往模型测试',run:()=>jumpToTool('tools-profiles-section')};
    if(testedProfiles(t).length)return {title:'选择模型并启用',hint:'下一步：选择新会话默认模型',text:'已有模型通过测试。到下方选择模型，点击“设为新会话默认”，即可作为新会话的默认配置；已有会话保持原 CLI。',label:'选择要使用的模型',run:()=>jumpToTool('tools-profiles-section')};
    if(t.id==='codearts'&&!t.configurationSaved)return {title:'连接华为云码道账号',hint:'下一步：配置码道凭据',text:'填写已开通码道服务的华为云账号 AK 和 SK。保存后，工作室会读取这个账号可以使用的模型。',label:'配置码道凭据',run:()=>jumpToTool('tools-codearts-form')};
    if(t.id==='codearts'&&t.configurationSaved&&!modelTestPassed(t)&&!(inWizard()&&profiles.some(p=>p.id==='provider-codearts')))return {title:'测试码道模型',hint:'下一步：测试模型调用',text:'选择码道账号下的模型，确认用量后测试一次调用。',label:'前往模型测试',run:()=>jumpToTool('tools-codearts-validation')};
    if(profiles.some(p=>p.toolId===t.id))return {title:'先测试模型连接',hint:'下一步：测试模型连接',text:'账号或模型配置已保存。请在下方选择模型并验证；通过后可设为新会话默认。测试会产生实际模型用量。',label:'前往模型测试',run:()=>jumpToTool('tools-profiles-section')};
    return {title:'先连接账号或模型服务',hint:'下一步：连接账号或添加模型服务',text:t.id==='codebuddy'?'可以在下方连接官方账号，也可以添加自己的模型服务。完成后测试模型连接。':'先添加模型服务，保存后会自动接入此工具；然后测试并启用模型。',label:'添加模型服务',run:openServices,secondary:t.id==='codebuddy'?{label:'查看官方账号连接',run:()=>jumpToTool('tools-account-section')}:null};
  }
  function renderNextStep(wrap,t){const next=nextStep(t),box=el('div','tool-next-step');box.id='tools-next-step';box.dataset.state=limited(t)?'limited':ready(t)?'ready':'action';box.append(el('h4','',next.title),el('p','help',next.text));const bar=el('div','toolbar');if(next.label)bar.append(action(next.label,next.run,'button primary'));if(next.secondary)bar.append(action(next.secondary.label,next.secondary.run));if(bar.children.length)box.append(bar);wrap.append(box);}
  const toolRank=t=>!limited(t)&&ready(t)?0:!limited(t)&&testedProfiles(t).length?1:authorized(t)?2:installed(t)?3:t.nodeInstalled==null?4:5;
  const toolState=t=>!limited(t)&&ready(t)?'ready':!limited(t)&&testedProfiles(t).length?'available':t.nodeInstalled==null?'error':!installed(t)?'missing':limited(t)?'limited':authorized(t)?'configured':'installed';
  function renderList(){
    const target=$('tools-catalog');target.replaceChildren();
    const visible=tools.filter(t=>(!filterText||[toolName(t),t.name,t.id,t.packageName,t.distribution,t.region].some(v=>String(v||'').toLowerCase().includes(filterText)))&&(!filterClass||t.classification===filterClass)&&(!filterInstall||(filterInstall==='installed'?installed(t):filterInstall==='not_installed'?t.nodeInstalled===false:t.nodeInstalled==null)));
    if(!visible.length){target.append(el('p','empty-state','没有匹配的工具。'));return;}
    for(const t of visible.sort((a,b)=>toolRank(a)-toolRank(b)||(priority[a.id]??3)-(priority[b.id]??3))){const row=action('',()=>choose(t.id),'tool-item');row.classList.toggle('active',t.id===selected);row.setAttribute('aria-pressed',String(t.id===selected));row.dataset.setupState=toolState(t);
      row.append(el('strong','',toolName(t)),el('span','tag '+(toolState(t)==='ready'?'good':toolState(t)==='available'?'available':t.nodeInstalled==null?'error':installed(t)?'warning':'missing'),statusLabel(t)),el('small','tool-next-hint',nextStep(t).hint));target.append(row);}
  }
  function section(title,description){const wrap=el('section','tool-section');const head=el('div','section-head');head.append(el('h3','',title));wrap.append(head);if(description)wrap.append(el('p','help',description));$('tools-detail').append(wrap);return wrap;}
  function feedback(wrap,id){const value=el('p','feedback');value.id=id;value.dataset.toolId=selected;value.setAttribute('role','status');wrap.append(value);const previous=feedbackState.get(`${selected}:${id}`);if(previous)note(value,previous.text,previous.error);return value;}
  function detailRows(wrap,entries){const grid=el('dl','detail-grid');for(const [name,value] of entries){grid.append(el('dt','',name),el('dd','',String(value??'未提供')));}wrap.append(grid);}
  function saveToolView(){const root=$('tools-detail');if(root?.dataset.toolId)detailViews.set(root.dataset.toolId,HC.captureView(root));}
  function renderDetail(){
    if([...$('tools-detail').querySelectorAll('[data-credential]')].some(input=>input.value))return;
    saveDraft();saveToolView();const root=$('tools-detail'),sameTool=root.dataset.toolId===selected,scroll=window.scrollY;root.replaceChildren();root.dataset.toolId=selected;const t=selectedTool();if(!t){root.append(el('p','empty-state','没有可用工具。'));return;}
    const summary=section(toolName(t),t.nodeInstalled===true?'已安装'+(t.nodeVersion?' · '+t.nodeVersion:''):t.nodeInstalled===false?'未安装':'安装状态检查未完成');
    renderNextStep(summary,t);
    const facts=el('details','tool-facts'),factsTitle=el('summary','','工具来源与安装信息');facts.append(factsTitle);detailRows(facts,[['支持方式',tiers[t.supportTier]||'查看安装说明'],['发行方式',t.distribution||'按官方说明'],['分类',classes[t.classification]||t.classification||'未分类'],...(t.nodeVersion?[['安装版本',t.nodeVersion]]:[])]);facts.dataset.viewKey='tool-facts';summary.append(facts);
    if(t.nodeInstalled==null){const bar=el('div','toolbar');summary.append(el('p','feedback error',`安装检查失败（${t.installationCode||'E_PROBE_UNAVAILABLE'}），请重试或查看工作室日志。`));bar.append(action('重新检查',refreshState));summary.append(bar);}
    const sources=el('div','toolbar');for(const source of t.sources||[]){try{const url=new URL(source);if(url.protocol!=='https:')continue;const a=document.createElement('a');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=`官方参考 ${sources.children.length+1} · ${url.hostname}`; sources.append(a);}catch{}}facts.append(sources);
    if(t.nodeInstalled===false)renderInstall(t);if(installed(t)){renderAccount(t);if(canTestProfiles(t))renderProfiles(t);}renderInstallHistory(t);HC.restoreView(root,detailViews.get(selected),{focus:sameTool});if(sameTool)window.scrollTo(0,scroll);
  }
  function renderInstall(t){
    const firstInstall=inWizard()&&t.id==='codearts';
    const wrap=section('安装工具',firstInstall?'先查看这台工作室能安装的码道版本，再确认安装。安装完成后就可以连接华为云账号。':'安装完成后，请连接账号并验证模型。');wrap.id='tools-install-section';
    if(installed(t)){wrap.append(el('p','tag','工作室已安装；无需重复安装。'));return;}
    if(t.supportTier==='not_compatible'){wrap.append(el('p','feedback error','当前工作室不兼容；不能发起安装。'));return;}
    if(t.supportTier==='manual_guided'){
      wrap.append(el('p','help','暂无集成安装配方。可下载协同安装说明，完成后刷新工作室状态。'));
      const bar=el('div','toolbar');bar.append(action('获取协同安装说明',()=>getGuide(t)),action('复制说明',()=>shareGuide(t,false)),action('下载说明',()=>shareGuide(t,true)),action('重新检查安装状态',refreshState));wrap.append(bar);
      const out=document.createElement('textarea');out.id='tools-guide';out.readOnly=true;out.rows=7;out.hidden=guideTool!==t.id||!guide;out.value=guideTool===t.id?guide||'':'';wrap.append(out);feedback(wrap,'tools-install-feedback');return;
    }
    if(t.supportTier!=='installed_recipe'){wrap.append(el('p','feedback error','当前工具没有可用的集成安装配方。'));return;}
    if(t.installationPolicy?.hostReuse){
      const details=el('details','tool-section');
      details.dataset.viewKey='reuse-host-tool';
      details.append(el('summary','','使用服务器已有工具'),el('p','help','工作室会检查 /usr/local/bin 和 /usr/bin 中的系统级安装，并在隔离环境中验证版本。'));
      const reuse=action('检查并接入',()=>reuseHostTool(t,reuse));reuse.disabled=!capabilities?.hostReuse;
      details.append(reuse);
      if(!capabilities?.hostReuse)details.append(el('p','help','此工作室尚未配置接入服务，可使用下方的安装计划。'));
      wrap.append(details);
    }
    if(capabilities?.toolInstallation!==true){wrap.append(el('p','help','工作室安装执行器不可用；可查看计划，但当前不能提交安装。'));}
    const bar=el('div','toolbar');bar.append(action(firstInstall?'查看可安装的码道版本':'生成固定版本安装计划',()=>createPlan(t)));
    const install=action(firstInstall?'安装这个版本':'确认安装此版本',()=>installPlan(t),'button primary');install.disabled=!plan||plan.toolId!==t.id||capabilities?.toolInstallation!==true;bar.append(install);wrap.append(bar);
    if(plan?.toolId===t.id){
      detailRows(wrap,[['即将安装的版本',plan.version]]);
      const details=el('details','tool-facts');details.append(el('summary','','安装包信息'));
      detailRows(details,[['平台',plan.platform+' '+plan.arch],['软件包',plan.packageName||toolName(t)],['计划有效至',HC.time(plan.expiresAt)],['完整性摘要',plan.integrity]]);wrap.append(details);
    }
    const recent=jobs.find(j=>j.toolId===t.id);if(recent)wrap.append(el('p','help',`最近作业：${recent.id} · ${jobStates[recent.state]||recent.state}${recent.error?.code?' · '+recent.error.code:''}`));
    feedback(wrap,'tools-install-feedback');
  }
  function renderInstallHistory(t){
    const records=jobs.filter(j=>j.toolId===t.id).slice(0,5);if(!records.length)return;
    const box=el('details','tool-section');box.dataset.viewKey='installation-history';box.append(el('summary','','CLI 安装作业记录'));
    for(const item of records)box.append(el('p','help',`${jobStates[item.state]||item.state} · ${HC.time(item.updatedAt||item.createdAt)} · ${item.id}`));
    $('tools-detail').append(box);
  }
  async function reuseHostTool(t,button){
    if(busy)return;
    busy=true;button.disabled=true;
    const target=$('tools-install-feedback');note(target,'正在检查系统中的工具并验证安装…');
    try{
      await HC.api('/tools/reuse',{method:'POST',body:JSON.stringify({toolId:t.id})});
      if(alive&&selected===t.id){await load();note($('tools-page-feedback'),'已接入服务器上的工具，可继续配置账号。');}
    }catch(error){
      const reason={E_HOST_TOOL_MISSING:'系统命令目录中没有找到这款工具。请在下方查看可安装的版本。',E_HOST_TOOL_LAYOUT:'此安装位置或程序布局不支持直接接入。请在下方查看可安装的版本。',E_HOST_TOOL_VERIFY:'程序未通过接入检查。请刷新安装状态，或使用固定版本安装计划。',E_NODE_BUSY:'工作室有操作正在进行，请稍后重试。'};
      const failure=code(error);note(target,reason[failure]||(['E_OFFLINE_HASH','E_OFFLINE_ARCHIVE'].includes(failure)?'服务器上的程序与工作室支持的版本不符。请在下方查看可安装的版本。':'接入结果待核对，请刷新安装状态。'),true);
    }finally{busy=false;button.disabled=false;}
  }
  async function createPlan(t){
    const target=$('tools-install-feedback');note(target,'正在请求固定版本计划…');
    try{const result=await HC.api('/tools/plan',{method:'POST',body:JSON.stringify({toolId:t.id})});if(selected!==t.id)return;plan=result;installKey=crypto.randomUUID();renderDetail();note($('tools-install-feedback'),'计划已生成；请核对版本后明确确认安装。');}
    catch(error){
      const reason=code(error)==='E_OFFLINE_UNAVAILABLE'&&t.id==='codearts'?'这台工作室没有可用的码道安装包。已在服务器装过码道时，可以展开「使用服务器已有工具」；也可以展开「选择其他 AI 工具」。':null;
      note(target,reason||('暂时无法读取可安装版本（'+code(error)+'）。请重新检查工作室状态。'),true);
    }
  }
  async function installPlan(t){
    if(busy||plan?.toolId!==t.id||capabilities?.toolInstallation!==true)return;
    if(!await HC.confirm(`确认安装 ${t.name||t.id} ${plan.version}？安装会在工作室创建持久作业。`))return;
    busy=true;const target=$('tools-install-feedback');note(target,'正在提交安装作业…');
    try{const result=await HC.api('/tools/install',{method:'POST',headers:{'Idempotency-Key':installKey||(installKey=crypto.randomUUID())},body:JSON.stringify({planId:plan.planId})});jobs=[result.job,...jobs.filter(j=>j.id!==result.job.id)];plan=null;renderList();renderDetail();note($('tools-install-feedback'),'安装作业已创建。完成后仍需授权与模型验证。');scheduleJob();}
    catch(error){note(target,`安装提交未确认（${code(error)}）。先查询作业，避免重复提交。`,true);}
    finally{busy=false;}
  }
  async function getGuide(t){
    const target=$('tools-install-feedback');note(target,'正在获取协同安装说明…');
    try{const data=await HC.api('/tools/'+encodeURIComponent(t.id)+'/installation-guide');
      const content=typeof data.document==='string'?data.document:typeof data.markdown==='string'?data.markdown:typeof data.text==='string'?data.text:typeof data.guide==='string'?data.guide:'';
      if(!content)throw Object.assign(Error(),{code:'E_GUIDE_FORMAT'});guide=content;guideTool=t.id;if(selected===t.id){const output=$('tools-guide');output.value=content;output.hidden=false;note(target,'说明已生成。');}
    }catch(error){note(target,`说明不可用（${code(error)}）。`,true);}
  }
  async function shareGuide(t,download){
    if(guideTool!==t.id||!guide)await getGuide(t);if(guideTool!==t.id||!guide)return;
    try{if(download)HC.download(`${t.id}-ai-installation.md`,guide,'text/markdown');else await navigator.clipboard.writeText(guide);note($('tools-install-feedback'),download?'说明已下载。':'说明已复制。');}
    catch{const out=$('tools-guide');out.hidden=false;out.select();note($('tools-install-feedback'),'复制失败，请手动复制已选中的说明。',true);}
  }
  function renderAccount(t){
    if(!canTestProfiles(t)&&t.id!=='codearts'){
      section('接入说明','此工具可按官方文档安装和配置，工作室执行适配尚未接入。当前不提供账号录入或模型激活操作。');return;
    }
    const wrap=section(t.id==='codearts'?'华为云码道账号':'账号与模型服务',t.id==='codearts'?'使用已开通码道服务的华为云账号。':'选择账号或模型服务后，测试一次模型连接。');wrap.id='tools-account-section';
    if(t.id==='codearts'){renderCodeArts(wrap);return;}
    if(installed(t)&&['codebuddy','gemini','qwen','codex'].includes(t.id)){
      wrap.append(action('验证服务器已有登录',async()=>{
        if(busy)return;
        busy=true;
        let profile;
        try {
          ({profile}=await HC.api('/tools/'+t.id+'/existing-account',{method:'POST',body:'{}'}));
          profiles=(await HC.api('/profiles')).profiles;
          if(!alive||selected!==t.id)return;
          renderDetail();
        } catch(error){note($('tools-profile-feedback'),`已有账号配置尚未就绪（${code(error)}）。`,true);return;}
        finally{busy=false;}
        await testProfile(profile,profile.model);
      }));
    }
    if(t.id==='codebuddy'&&methods(t).includes('official_account'))renderCodeBuddy(wrap,t);
    if(t.id!=='codebuddy'||!authorized(t))wrap.append(el('p','help','API Key 在“模型与 API Key”统一配置，保存后自动接入兼容工具；此处不需要重复填写凭据或模型 ID。'));
    if(t.id!=='codebuddy'&&methods(t).includes('official_account')){
      const official=el('details','advanced-provider');official.dataset.viewKey='official-account-help';official.append(el('summary','','使用官方账号'),el('p','help','本管理台尚未接入该工具的官网扫码。使用官方账号时，请按上方官方参考在服务端完成登录；模型选择独立于登录配置。'));wrap.append(official);
    }
  }
  function safeAuthUrl(value){try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='copilot.tencent.com'&&!url.port&&!url.username&&!url.password&&!url.hash?url:null;}catch{return null;}}
  function renderCodeBuddy(wrap,t){
    const usingApi=activeFor(t)&&!!profiles.find(p=>p.id===setup?.activeProfileId)?.credentialsRef;const box=el(usingApi?'details':'div',usingApi?'advanced-provider':'stack');if(usingApi){box.dataset.viewKey='codebuddy-official:'+(auth?.id||'idle');box.append(el('summary','','使用 CodeBuddy 官方账号'));box.open=!!auth&&['starting','waiting'].includes(auth.state);}else box.append(el('h4','','CodeBuddy 官网授权'));wrap.append(box);
    const officialAuthorized=t.officialAuthorization==='authorized'||activeFor(t)&&setup?.activeProfileId==='account-'+t.id&&setup?.authorization==='authorized';
    const hasOfficialProfile=profiles.some(p=>p.id==='account-'+t.id);
    const current=officialAuthorized?'authorized':activeFor(t)&&setup?.activeProfileId==='account-'+t.id&&setup.authorization==='unauthorized'?'unauthorized':auth?.toolId===t.id?auth.state:hasOfficialProfile?'check_needed':'not_started';
    box.append(el('p','help',current==='check_needed'?'已有官方账号配置，当前授权状态未读回。请刷新状态，无需重新启动登录。':current==='unauthorized'?'账号授权已失效，请重新登录。':authStates[current]||'尚未连接官方账号'));
    const bar=el('div','toolbar');box.append(bar);
    if(capabilities?.officialAccountAuthorization===true&& !['starting','waiting','authorized','check_needed'].includes(current))bar.append(action(current==='unauthorized'?'重新登录官方账号':'连接官方账号',startAuthorization,'button primary'));
    if(current==='check_needed'){
      bar.append(action('刷新授权状态',refreshState));
      if(capabilities?.officialAccountAuthorization===true)bar.append(action('重新连接官方账号',startAuthorization));
    }
    if(auth?.id&&['starting','waiting'].includes(current)){bar.append(action('刷新授权状态',pollAuth),action('取消本次授权',cancelAuthorization));}
    if(auth&&current!=='authorized'){
      const facts=[];if(auth.expiresAt)facts.push(['有效至',HC.time(auth.expiresAt)]);if(auth.userCode)facts.push(['用户代码',auth.userCode]);if(auth.next)facts.push(['下一步',auth.next]);if(auth.error)facts.push(['错误',typeof auth.error==='string'?auth.error:auth.error.code]);if(facts.length)detailRows(box,facts);
      const url=safeAuthUrl(auth.authorizationUrl);if(url&&['starting','waiting'].includes(current)){const link=document.createElement('a');link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';link.textContent='打开 CodeBuddy 官网授权页面';box.append(link);const canvas=document.createElement('canvas');canvas.setAttribute('aria-label','CodeBuddy 官网授权二维码');box.append(canvas);HC.qr(canvas,url.href);}
    }
    feedback(box,'tools-auth-feedback');
  }
  async function startAuthorization(){
    if(busy||selected!=='codebuddy')return;busy=true;const target=$('tools-auth-feedback');note(target,'正在检查现有授权…');
    try{setup=await HC.api('/setup');if(setup.activeToolId==='codebuddy'&&setup.authorization==='authorized'){renderDetail();note($('tools-auth-feedback'),'当前已授权，无需重新登录。');return;}
      if(auth?.id&&['starting','waiting'].includes(auth.state)){await pollAuth();return;}
      const result=await HC.api('/tools/codebuddy/authorization',{method:'POST',body:'{}'});auth=result.authorization;try{sessionStorage.setItem(authorizationKey,auth.id);}catch{}renderDetail();note($('tools-auth-feedback'),'已启动官网授权，请按页面提示完成。');scheduleAuth();
    }catch(error){note(target,`无法启动授权（${code(error)}）。不会自动重试。`,true);}finally{busy=false;}
  }
  async function pollAuth(){
    if(authPolling||!auth?.id)return;authPolling=true;clearTimeout(authTimer);
    try{const result=await HC.api('/authorizations/'+encodeURIComponent(auth.id));if(!alive)return;auth=result.authorization;let refreshError=null;try{setup=await HC.api('/setup');}catch(error){refreshError=error;}renderList();renderDetail();if(selected==='codebuddy'&&$('tools-auth-feedback'))note($('tools-auth-feedback'),refreshError?`授权状态已读取；工具状态刷新失败（${code(refreshError)}），请刷新核对。`:'授权状态已更新。',Boolean(refreshError));scheduleAuth();}
    catch(error){if(alive&&selected==='codebuddy')note($('tools-auth-feedback'),`授权状态暂不可读（${code(error)}），请手动刷新。`,true);}
    finally{authPolling=false;}
  }
  async function cancelAuthorization(){
    if(!auth?.id)return;const id=auth.id;
    try{const result=await HC.api('/authorizations/'+encodeURIComponent(id),{method:'DELETE'});auth=result.authorization||{...auth,state:'cancelled'};renderDetail();note($('tools-auth-feedback'),'本次授权已取消。');}
    catch(error){note($('tools-auth-feedback'),`取消未确认（${code(error)}），请刷新核对。`,true);}
  }
  function scheduleAuth(){clearTimeout(authTimer);if(!alive||document.visibilityState!=='visible'||selected!=='codebuddy'||!auth?.id||!['starting','waiting'].includes(auth.state)||activeFor(selectedTool())&&setup?.authorization==='authorized')return;
    authTimer=setTimeout(pollAuth,3000);
  }
  function input(label,type='text',name,required=true){const wrap=el('label','field');wrap.append(el('span','',label));const value=document.createElement('input');value.type=type==='password'?'text':type;value.name=name;value.required=required;value.autocomplete='off';
    if(type==='password')HC.credentialInput(value);
    wrap.append(value);return wrap;}
  function saveDraft(){const form=$('tools-provider-form')||$('tools-codearts-form');const id=form?.dataset.toolId;if(!form||!id)return;const values=Object.fromEntries(new FormData(form));for(const input of form.querySelectorAll('[data-credential]'))delete values[input.name];drafts.set(id,values);}
  function restoreDraft(form,t){const draft=drafts.get(t.id);if(!draft)return;for(const [key,value] of Object.entries(draft))if(form.elements[key]&&!form.elements[key].hasAttribute('data-credential'))form.elements[key].value=value;}
  const protocols={openai_compatible:'OpenAI 兼容接口（CodeBuddy / Qwen / DSH / 码道）',openai:'OpenAI 原生服务（Codex）',anthropic:'Anthropic 接口（Claude / 码道）',gemini:'Google 原生服务（Gemini）'};
  function serviceMessage(error){return `${error.message}（${code(error)}）`;}
  function closeServices(){const d=$('model-services-dialog');if(d){for(const s of d.querySelectorAll('[data-credential]'))s.value='';d.close?.();d.replaceChildren();if(d.dataset.inline==='true')d.remove();}}
  async function openServices({inline=false}={}){
    if(!capabilities){note($('tools-page-feedback'),'工具资料尚未加载，请稍后刷新。',true);return;}if(!capabilities.modelServices){note($('tools-page-feedback'),'此工作室需要更新模型服务管理接口。',true);return;}
    let dialog=$('model-services-dialog');if(dialog&&(dialog.dataset.inline==='true')!==inline){closeServices();dialog=null;}
    if(!dialog){dialog=el(inline?'section':'dialog',inline?'panel model-services-page':'detail-dialog model-services-dialog');dialog.id='model-services-dialog';dialog.dataset.inline=String(inline);dialog.setAttribute('aria-labelledby','model-services-title');$(inline?'models-root':'tools-root').append(dialog);dialog.addEventListener('close',()=>{if(!dialog.open)dialog.replaceChildren();});dialog.addEventListener('cancel',event=>{event.preventDefault();closeServices();});}
    dialog.replaceChildren();const head=el('div','dialog-head'),title=el('h2','','模型与 API Key');title.id='model-services-title';head.append(title,inline?action('查看 AI 工具',()=>HC.navigate('tools')):action('关闭',closeServices));const body=el('div','dialog-body');dialog.append(head,body);
    body.append(el('p','help','在这里添加 AI 服务地址、API Key 并选择模型。保存一次，自动接入兼容的已安装 AI 工具；当前使用的工具和模型保持不变。'));
    const list=el('div','stack'),editor=el('div','stack'),status=el('p','feedback'),addService=action('添加模型服务',()=>editService(null));status.setAttribute('role','status');body.append(list,addService,editor,status);
    const finishEditor=()=>{for(const secret of editor.querySelectorAll('[data-credential]'))secret.value='';editor.replaceChildren();list.hidden=false;addService.hidden=false;};
    const expanded=new Set(),filters=new Map(),serviceChecks=new Set();
    const tokenText=value=>Number.isSafeInteger(value)?value.toLocaleString('zh-CN')+' tokens':'未提供';
    const modalityText=value=>value?.length?value.map(x=>({text:'文本',image:'图片',audio:'音频',video:'视频',file:'文件'})[x]||x).join('、'):'未提供';
    async function checkService(s){if(busy)return;busy=true;serviceChecks.add(s.id);for(const node of dialog.querySelectorAll('[data-service-validation]'))if(node.dataset.serviceValidation===s.id)node.hidden=true;note(status,'正在刷新模型目录与能力资料…');try{await HC.api('/model-services/'+s.id+'/check',{method:'POST',body:'{}'});serviceChecks.delete(s.id);await refresh();note(status,'资料已刷新，已启用的模型和当前 AI 保持不变。');}catch(e){note(status,serviceMessage(e),true);}finally{busy=false;serviceChecks.delete(s.id);}}
    function renderModelCatalog(s,container){
      container.replaceChildren();container.className='service-model-catalog';container.id='service-models-'+s.id;
      const catalog=s.modelCatalog,records=new Map((catalog?.models||[]).map(m=>[m.id,m]));
      const ids=[...new Set([...s.models,...records.keys()])],enabled=new Set(s.models);
      const toolbar=el('div','toolbar'),search=document.createElement('input');search.type='search';search.placeholder='搜索模型名称或 ID';search.setAttribute('aria-label',s.name+'的模型搜索');search.id='service-model-search-'+s.id;search.value=filters.get(s.id)||'';
      const update=action(catalog?'刷新模型资料':'获取模型资料',()=>checkService(s));toolbar.append(search,update);container.append(toolbar);
      const source=el('p','help',catalog?`目录更新于 ${HC.time(catalog.checkedAt)} · 已启用 ${enabled.size} 个${catalog.truncated?' · 目录较大，仅缓存部分条目':''}`:'已显示保存的模型；点击“获取模型资料”补齐参数。');container.append(source);
      if(s.validation?.state==='failed'&&catalog){const warning=el('p','feedback error','本次刷新未成功，以下保留上次资料。');warning.dataset.serviceValidation=s.id;warning.hidden=serviceChecks.has(s.id);container.append(warning);}
      const tableWrap=el('div','table-wrap'),table=document.createElement('table');table.className='service-model-table';const caption=el('caption','sr-only',s.name+'模型列表');const thead=document.createElement('thead'),head=document.createElement('tr');for(const text of ['模型','上下文 / 输出上限','多模态支持','输入 / 输出类型','资料来源']){const th=el('th','',text);th.scope='col';head.append(th);}thead.append(head);const tbody=document.createElement('tbody');table.append(caption,thead,tbody);tableWrap.append(table);container.append(tableWrap);
      function paintRows(){tbody.replaceChildren();const query=search.value.trim().toLowerCase();filters.set(s.id,search.value);let count=0;
        for(const id of ids){const m=records.get(id)||{id,name:id,multimodal:null};if(!(id+' '+m.name).toLowerCase().includes(query))continue;count++;const tr=document.createElement('tr');tr.dataset.modelId=id;
          const identity=el('td','model-identity');identity.append(el('strong','',m.name||id));if(m.name!==id)identity.append(el('code','',id));identity.append(el('span','tag',enabled.has(id)?'已启用':'可选'));if(catalog&&!records.has(id))identity.append(el('small','feedback error','本次目录未列出'));
          const limits=el('td','model-limits');limits.append(el('span','','上下文：'+tokenText(m.contextWindow)),el('span','','最大输出：'+tokenText(m.maxOutputTokens)));if(m.maxInputTokens)limits.append(el('span','','最大输入：'+tokenText(m.maxInputTokens)));if(m.providerTokenLimit)limits.append(el('small','muted','接口 max_tokens：'+m.providerTokenLimit.toLocaleString('zh-CN')));
          const modalities=el('td','model-modalities'),support=el('span','tag '+(m.multimodal===true?'good':m.multimodal===false?'':'warning'),m.multimodal===true?'支持':m.multimodal===false?'不支持':'待核实');support.dataset.multimodal=m.multimodal===true?'yes':m.multimodal===false?'no':'unverified';modalities.append(support);if(m.multimodal===null||m.multimodal===undefined)modalities.append(el('small','muted','接口未声明，暂无对应官方资料'));
          const io=el('td','model-io');io.append(el('span','','输入：'+modalityText(m.inputModalities)),el('span','','输出：'+modalityText(m.outputModalities)));const caps=m.capabilities;if(caps)for(const [key,label] of [['tools','工具调用'],['reasoning','推理']])if(typeof caps[key]==='boolean')io.append(el('small','muted',label+'：'+(caps[key]?'支持':'不支持')));
          const provenance=el('td','model-provenance');provenance.append(el('span','',records.has(id)?'服务商模型目录':'尚未获取'));if(m.reference){const link=el('a','','模型官方资料');link.href=m.reference.url;link.target='_blank';link.rel='noopener noreferrer';provenance.append(link,el('small','muted','补充模态信息 · '+m.reference.checkedAt));}
          for(const [cell,label] of [[identity,'模型'],[limits,'上下文 / 输出上限'],[modalities,'多模态支持'],[io,'输入 / 输出类型'],[provenance,'资料来源']])cell.dataset.label=label;tr.append(identity,limits,modalities,io,provenance);tbody.append(tr);
        }
        if(!count){const row=document.createElement('tr'),cell=el('td','empty-state','没有匹配的模型');cell.colSpan=5;row.append(cell);tbody.append(row);}
      }
      search.addEventListener('input',paintRows);paintRows();container.append(el('p','help','能力来自服务商目录；缺失时补充模型官方资料。服务和 CLI 是否接通对应能力，以实际调用验证为准。'));
    }
    const paint=()=>{
      const view=HC.captureView(dialog),pageScroll=window.scrollY,bodyScroll=body.scrollTop,tableScroll=[...dialog.querySelectorAll('.service-model-catalog')].map(el=>({id:el.id,left:el.querySelector('.table-wrap')?.scrollLeft||0,top:el.querySelector('.table-wrap')?.scrollTop||0}));
      list.replaceChildren();for(const s of modelServices){
      const row=el('article','model-service-card configuration-row');row.dataset.setupState=s.validation?.state==='verified'?'ready':'configured';const header=el('div','list-row'),info=el('div','stack');
      info.append(el('strong','',s.name),el('span','help',`${protocols[s.protocol]} · Key 已保存 · ${s.references.filter(r=>r.factory!==false).length} 个工作室工具已自动配置`),el('span','help',s.baseUrl||'CLI 原生服务地址'));
      info.append(el('small',s.validation?.state==='failed'?'feedback error':'help',s.validation?.state==='verified'?`接口模型目录检查通过 · ${s.validation.count} 个模型 · ${HC.time(s.validation.checkedAt)}（实际调用需单独测试）`:s.validation?.state==='failed'?`接口检查未通过（${s.validation.code}），已保留配置，可修正后重试。`:'配置已保存，尚未检查接口。'));
      for(const [toolId,a] of Object.entries(s.associations||{})){if(a.state==='test_available')info.append(el('span','help',`${toolName(tools.find(t=>t.id===toolId)||{id:toolId})}：可测试本服务，尚未接入工厂助手。`));if(a.state==='pending'){row.dataset.setupState='configured';info.append(el('span','help',`${toolName(tools.find(t=>t.id===toolId)||{id:toolId})}：工具尚未就绪（${a.code}）`));}}
      const bar=el('div','toolbar'),models=el('div',''),toggle=action(`查看模型（${s.models.length}）`,()=>{const open=!expanded.has(s.id);if(open)expanded.add(s.id);else expanded.delete(s.id);models.hidden=!open;toggle.setAttribute('aria-expanded',String(open));toggle.textContent=open?'收起模型':`查看模型（${s.models.length}）`;if(open){renderModelCatalog(s,models);models.scrollIntoView({block:'nearest'});if(!s.modelCatalog)void checkService(s);}});
      toggle.setAttribute('aria-controls','service-models-'+s.id);toggle.setAttribute('aria-expanded',String(expanded.has(s.id)));models.id='service-models-'+s.id;models.hidden=!expanded.has(s.id);if(expanded.has(s.id)){toggle.textContent='收起模型';renderModelCatalog(s,models);}
      bar.append(toggle,action('编辑',()=>editService(s)),action('检查接口',()=>checkService(s)));
      const remove=action('删除',async()=>{if(busy||!await HC.confirm('删除此模型服务？'))return;busy=true;try{await HC.api('/model-services/'+s.id,{method:'DELETE'});await refresh();note(status,'服务已删除。');}catch(e){note(status,serviceMessage(e),true);}finally{busy=false;}});remove.disabled=s.references.length>0;remove.title=remove.disabled?'已被工具引用，不能删除':'';bar.append(remove);for(const node of info.querySelectorAll('small')){node.dataset.serviceValidation=s.id;node.hidden=serviceChecks.has(s.id);}header.append(info,bar);row.append(header,models);list.append(row);
    }if(!modelServices.length)list.append(el('p','empty-state','尚未添加模型服务。'));
      HC.restoreView(dialog,view);body.scrollTop=bodyScroll;for(const saved of tableScroll){const wrap=$(saved.id)?.querySelector('.table-wrap');if(wrap){wrap.scrollLeft=saved.left;wrap.scrollTop=saved.top;}}window.scrollTo(0,pageScroll);
    };
    const refresh=async()=>{const data=await HC.api('/model-services');modelServices=data.services;serviceBindings=data.bindings;if(dialog.isConnected)paint();};dialog.refreshData=refresh;
    function editService(s){
      editor.replaceChildren();list.hidden=true;addService.hidden=true;const form=el('form','service-editor');form.autocomplete='off';form.append(el('h3','',s?'编辑模型服务':'添加模型服务'),input('服务名称','text','name'));
      const field=el('label','field'),select=document.createElement('select');select.name='protocol';field.append(el('span','','接口类型'),select);for(const [id,label] of Object.entries(protocols)){const o=el('option','',label);o.value=id;select.append(o);}form.append(field,input('HTTPS Base URL','url','baseUrl'),input(s?'API Key（留空保留原值）':'API Key','password','apiKey',!s));
      const scanBar=el('div','toolbar'),scan=action('扫描可用模型',scanModels),scanStatus=el('p','feedback'),resultList=el('div','scanned-models');scanStatus.setAttribute('role','status');scanBar.append(scan);form.append(scanBar,scanStatus,resultList);
      const manual=el('details','manual-models');manual.append(el('summary','','手动填写模型 ID'));
      const models=el('label','field'),area=document.createElement('textarea');area.name='models';area.rows=3;models.append(el('span','','模型 ID（每行一个，最多 32 个）'),area);manual.append(models);form.append(manual);
      const selectedIds=()=>area.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);let availableModels=[],scanning=false;
      function paintModels(){resultList.replaceChildren();if(!availableModels.length)return;
        const search=document.createElement('input');search.type='search';search.placeholder='搜索模型名称或 ID';search.setAttribute('aria-label','搜索扫描结果');const rows=el('div','scanned-model-list');resultList.append(search,rows);
        const paint=()=>{rows.replaceChildren();const selected=new Set(selectedIds()),filter=search.value.trim().toLowerCase();for(const item of availableModels.filter(x=>(x.id+' '+x.name).toLowerCase().includes(filter))){const label=el('label','scanned-model-row'),check=document.createElement('input');check.type='checkbox';check.value=item.id;check.checked=selected.has(item.id);check.addEventListener('change',()=>{const ids=new Set(selectedIds());if(check.checked&&ids.size>=32){check.checked=false;note(scanStatus,'最多启用 32 个模型，请先取消不需要的模型。',true);return;}if(check.checked)ids.add(item.id);else ids.delete(item.id);area.value=[...ids].join('\n');});label.append(check,el('span','',item.name===item.id?item.id:item.name+' · '+item.id));rows.append(label);}};search.addEventListener('input',paint);paint();
      }
      area.addEventListener('input',paintModels);
      async function scanModels(){if(scanning||busy)return;scanning=true;scan.disabled=true;save.disabled=true;note(scanStatus,'正在读取服务提供的模型目录…');
        const key=form.elements.apiKey,request={protocol:select.value,...(select.value==='openai_compatible'?{baseUrl:form.elements.baseUrl.value.trim()}:{}),...(s?{serviceId:s.id,revision:s.revision}:{}),...(!key.readOnly&&key.value?{apiKey:key.value}:{})};
        const original=JSON.stringify([select.value,form.elements.baseUrl.value,key.value]);
        try{const result=await HC.api('/model-services/discover',{method:'POST',body:JSON.stringify(request)});if(!form.isConnected)return;
          if(original!==JSON.stringify([select.value,form.elements.baseUrl.value,key.value])){note(scanStatus,'连接信息已变化，请重新扫描。',true);return;}
          availableModels=result.models;if(!selectedIds().length)area.value=availableModels.length<=32?availableModels.map(x=>x.id).join('\n'):'';paintModels();note(scanStatus,`已识别 ${availableModels.length} 个模型${result.truncated?'（目录较大，展示部分结果）':''}，可勾选需要使用的模型。目录可读取不代表模型调用已验证。`);resultList.scrollIntoView({block:'nearest'});
        }catch(e){if(form.isConnected){note(scanStatus,serviceMessage(e)+' 也可手动填写模型 ID。',true);manual.open=true;}}finally{scanning=false;scan.disabled=false;save.disabled=false;}
      }
      const endpoint=()=>{const f=form.elements.baseUrl;f.required=select.value==='openai_compatible';f.disabled=!f.required;f.closest('label').hidden=f.disabled;if(f.disabled)f.value='';};select.addEventListener('change',endpoint);
      if(s){form.elements.name.value=s.name;select.value=s.protocol;form.elements.baseUrl.value=s.baseUrl||'';area.value=s.models.join('\n');availableModels=s.models.map(id=>({id,name:id}));paintModels();}endpoint();
      const bar=el('div','toolbar'),save=el('button','button primary','保存服务');save.type='submit';bar.append(save,action('取消',finishEditor));form.append(bar);editor.append(form);
      form.addEventListener('submit',async event=>{event.preventDefault();if(busy||scanning)return;if(!selectedIds().length){manual.open=true;note(scanStatus,'请先扫描并选择模型，或手动填写模型 ID。',true);return;}const key=form.elements.apiKey,value={name:form.elements.name.value.trim(),protocol:select.value,models:selectedIds(),...(select.value==='openai_compatible'?{baseUrl:form.elements.baseUrl.value.trim()}:{}),...(s?{revision:s.revision}:{}),...(!key.readOnly&&key.value?{apiKey:key.value}:{})};key.value='';key.readOnly=false;busy=true;save.disabled=true;note(status,'正在保存并检查模型接口…');
        try{const result=await HC.api('/model-services'+(s?'/'+s.id:''),{method:s?'PUT':'POST',body:JSON.stringify(value)});finishEditor();await load();await refresh();const linked=Object.values(result.service.associations||{}).filter(a=>a.state==='linked').length,pending=Object.values(result.service.associations||{}).filter(a=>a.state==='pending').length;note(status,`服务已保存，${linked?'已自动接入 '+linked+' 个兼容工具':'安装兼容工具后将自动接入'}。${pending?'部分工具尚未就绪，可查看服务状态。':''}${result.updatedReferences?'当前模型需重新验证。':''}`);}
        catch(e){note(status,serviceMessage(e)+' 密钥输入已清除。',true);}finally{busy=false;save.disabled=false;}
      });editor.scrollIntoView({block:'nearest'});form.elements.name.focus();
    }
    if(!inline&&!dialog.open)dialog.showModal();try{await refresh();}catch(e){note(status,serviceMessage(e),true);}
  }
  function renderCodeArts(wrap){

    const help=el('div','codearts-help');help.append(el('h4','','如何获取并填写'));
    const steps=el('ol','help');for(const text of ['登录开通码道服务的华为云账号，确认该账号有对应服务权限。','进入华为云控制台 → 右上角账号 → 我的凭证 → 访问密钥。已有 AK/SK 可复用；新建后立即下载 credentials.csv，SK 仅能下载获取一次。','将文件中的 Access Key Id 填入 AK、Secret Access Key 填入 SK；账号凭据配置只需要这两项。','保存后自动验证并读取模型目录，选择模型后测试一次调用。不会切换当前使用的 AI。'])steps.append(el('li','',text));help.append(steps);
    const links=el('div','source-links');for(const [label,url] of [['官方授权说明','https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0026.html'],['创建和下载 AK/SK','https://support.huaweicloud.com/usermanual-ca/ca_05_0003.html'],['模型查询与 CLI 命令','https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_0034.html']]){const a=el('a','',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';links.append(a);}help.append(links,el('p','help','凭据自动用于连接测试；无需手工配置环境变量。'));{const guidance=el('details','advanced-provider');guidance.dataset.viewKey='codearts-account-help';guidance.append(el('summary','','如何获取华为云 AK/SK'),help);wrap.append(guidance);}
    if(selectedTool()?.configurationSaved){
      const current=selectedTool(),check=current.configurationValidation,test=currentCodeArtsTest(current);
      const directory=el('p',check?.state==='failed'?'feedback error':'help',check?.state==='verified'?`码道官方模型目录已读取：${check.models.length} 个模型。第三方模型按服务名称分组显示。`:check?.state==='failed'?validationError(check.code):'凭据已保存，尚未验证。');directory.dataset.codeartsResult='directory';directory.hidden=codeartsPending;const heading=el('h4','',inWizard()?'账号可用的模型':'验证与测试');heading.id='tools-codearts-validation';wrap.append(heading,directory);
      const bar=el('div','toolbar'),checkButton=action(check?.state==='verified'?'刷新官方模型目录':'读取官方模型目录',()=>checkCodeArts(false));checkButton.dataset.codeartsControl='';checkButton.disabled=codeartsPending;bar.append(checkButton);
      const sourceName=test?.serviceId?modelServices.find(s=>s.id===test.serviceId)?.name||'第三方服务':'码道官方账号';
      const result=el('p',test?.state==='verified'?'feedback':'feedback error',test?.state==='verified'?`${sourceName} · 模型调用已通过（${test.model}，${HC.time(test.checkedAt)}）。`:test?`${sourceName}：${validationError(test.code)}`:'');result.id='tools-codearts-test-result';result.dataset.codeartsResult='test';
      const choiceKey=(serviceId,model)=>serviceId?'service:'+serviceId+':'+encodeURIComponent(model):model;
      const updateResult=()=>{result.hidden=codeartsPending||!test?.model||choiceKey(test.serviceId,test.model)!==codeartsSelectedModel||checkStamp(test)===ignoredCodeartsTest||(!test.serviceId&&test.state==='failed'&&Date.parse(test.checkedAt)<Date.parse(check?.checkedAt));};
      const customServices=modelServices.filter(s=>['openai_compatible','anthropic'].includes(s.protocol));
      if((check?.state==='verified'||customServices.length)&&!(inWizard()&&profiles.some(p=>p.id==='provider-codearts'))){
        const select=document.createElement('select');select.id='tools-codearts-model';select.dataset.codeartsControl='';select.disabled=codeartsPending;select.setAttribute('aria-label','码道测试模型');
        if(check?.state==='verified'){const group=document.createElement('optgroup');group.label='码道官方账号';for(const model of check.models){const option=el('option','',model);option.value=model;option.dataset.model=model;group.append(option);}select.append(group);}
        for(const service of customServices){const group=document.createElement('optgroup');group.label=service.name+'（第三方模型服务）';for(const model of service.models){const option=el('option','',service.name+' · '+model);option.value=choiceKey(service.id,model);option.dataset.serviceId=service.id;option.dataset.model=model;group.append(option);}select.append(group);}
        const choices=[...select.options].map(o=>o.value),previous=choiceKey(test?.serviceId,test?.model);codeartsSelectedModel=choices.includes(codeartsSelectedModel)?codeartsSelectedModel:choices.includes(previous)?previous:choices[0];select.value=codeartsSelectedModel;
        select.addEventListener('change',()=>{codeartsSelectedModel=select.value;clearFeedback('codearts','tools-codearts-validation-feedback');updateResult();});const testButton=action('测试模型调用',()=>checkCodeArts(true));testButton.dataset.codeartsControl='';testButton.disabled=codeartsPending;bar.append(select,testButton);
      }
      updateResult();wrap.append(bar,result);
      const other=el('details','advanced-provider');other.dataset.viewKey='codearts-custom-services';other.append(el('summary','','使用第三方模型服务'),el('p','help','使用已保存的 API Key 调用第三方模型。企业账号的权限以码道设置为准。'));
      const docs=el('a','','码道自定义模型官方说明');docs.href='https://support.huaweicloud.com/usermanual-cli/codeartsagent_cli_00022.html';docs.target='_blank';docs.rel='noopener noreferrer';other.append(docs,action(customServices.length?'管理第三方模型服务':'添加第三方模型服务',openServices));wrap.append(other);feedback(wrap,'tools-codearts-validation-feedback');
    }
    const form=el('form','form-grid');form.id='tools-codearts-form';form.autocomplete='off';form.dataset.toolId='codearts';const ak=input('访问密钥 ID（AK）','password','ak'),sk=input('私有访问密钥（SK）','password','sk');
    form.append(ak,sk);
    const picker=document.createElement('input');picker.type='file';picker.accept='.csv,text/csv';picker.hidden=true;form.append(picker);
    const pick=action('从华为云密钥文件填写',()=>picker.click());form.prepend(pick);
    picker.addEventListener('change',async()=>{
      const file=picker.files[0];picker.value='';if(!file)return;
      try{
        if(file.size>65536)throw Error();
        const lines=(await file.text()).replace(/^\uFEFF/,'').trim().split(/\r?\n/);
        if(lines.length!==2)throw Error();
        // Credentials contain no CSV separators. Accept a quoted username and plain or quoted key fields.
        const cells=line=>line.match(/(?:^|,)(?:"(?:[^"]|"")*"|[^",]*)(?=,|$)/g)?.map(c=>c.replace(/^,/,'').replace(/^"(.*)"$/,'$1').trim());
        const header=cells(lines[0]),values=cells(lines[1]);
        const key=name=>values[header.findIndex(col=>col.replace(/\s+/g,'').toLowerCase()===name)];
        const id=key('accesskeyid'),secret=key('secretaccesskey');
        if(!id||!secret||header.length!==values.length||/[,"\s]/.test(id+secret))throw Error();
        if(!form.isConnected||!alive||!form.closest('details').open)return;
        form.elements.ak.value=id;form.elements.sk.value=secret;
        note($('tools-config-feedback'),'两栏已填好，点「保存码道配置」连接账号。');
      }catch{if(form.isConnected)note($('tools-config-feedback'),'请选择华为云下载的访问密钥 CSV 文件，或手动填写下面两栏。',true);}
    });
    const submit=el('button','button secondary','保存码道配置');submit.type='submit';form.append(submit);form.addEventListener('submit',saveCodeArts);const editor=el('details','advanced-provider');editor.dataset.viewKey=selectedTool()?.configurationSaved?'codearts-saved-credentials':'codearts-credentials';editor.append(el('summary','',selectedTool()?.configurationSaved?'更换码道凭据':'配置码道凭据'),form);editor.open=!selectedTool()?.configurationSaved;editor.addEventListener('toggle',()=>{if(!editor.open)for(const secret of form.querySelectorAll('[data-credential]')){secret.value='';secret.readOnly=false;}});wrap.append(editor);restoreDraft(form,{id:'codearts'});feedback(wrap,'tools-config-feedback');
  }
  function validationError(code){return ({E_CODEARTS_RUNTIME:'码道原生运行时在当前隔离环境中异常退出，模型调用未通过；凭据和当前 AI 保持不变。',E_CODEARTS_QUOTA:'所选模型的账号权益或额度已用尽，请选择其他可用模型，或按官方说明补充权益。',E_CODEARTS_AUTH_INVALID:'AK/SK 鉴权未通过，请检查凭据。',E_CODEARTS_ACCESS_DENIED:'账号权限不足，请检查码道服务权限。',E_CODEARTS_SUBSCRIPTION:'账号未开通对应码道套餐或席位，请按官方说明开通。',E_CODEARTS_NETWORK:'模型服务网络不可达，请检查网络后重试。',E_CODEARTS_TIMEOUT:'验证超时，可重试；不会重新授权。',E_CODEARTS_MODELS:'未能读取可用模型，请检查账号服务状态。'})[code]||`验证未通过（${code||'E_CHECK'}），可检查凭据、服务权限或重试。`;}
  async function checkCodeArts(test){
    if(busy)return;if(test&&!await HC.confirm('将用所选模型发送一次简短测试，可能产生用量或费用。是否继续？'))return;if(busy)return;
    const choice=$('tools-codearts-model')?.selectedOptions[0],model=choice?.dataset.model||choice?.value,serviceId=choice?.dataset.serviceId;busy=true;beginCodeArts();note($('tools-codearts-validation-feedback'),test?'正在实际调用模型…':'正在读取官方模型目录…');
    try{await HC.api('/tools/codearts/'+(test?'test':'check'),{method:'POST',body:JSON.stringify(test?{model,...(serviceId?{serviceId}:{}),confirmUsage:true}:{})});const [data,profileData]=await Promise.all([HC.api('/tools'),HC.api('/profiles')]);tools=data.tools;profiles=profileData.profiles;profileChecks=profileData.checks||{};codeartsPending=false;clearFeedback('codearts','tools-codearts-validation-feedback');if(alive&&selected==='codearts'){renderList();renderDetail();}}
    catch(e){if(alive&&selected==='codearts')note($('tools-codearts-validation-feedback'),validationError(code(e)),true);}
    finally{busy=false;codeartsPending=false;if(selected==='codearts')for(const node of $('tools-detail').querySelectorAll('[data-codearts-control]'))node.disabled=false;}
  }
  async function saveCodeArts(event){
    event.preventDefault();if(busy)return;const form=event.currentTarget,target=$('tools-config-feedback');if(form.elements.ak.readOnly||form.elements.sk.readOnly){note(target,'请主动填写 AK 和 SK 后保存。',true);return;}busy=true;beginCodeArts();const serial=epoch,ak=form.elements.ak.value,sk=form.elements.sk.value;form.elements.ak.value='';form.elements.sk.value='';saveDraft();note(target,'正在保存凭据并验证、读取模型目录…');
    try{const result=await HC.api('/tools/codearts/configuration',{method:'POST',body:JSON.stringify({ak,sk})});const success=result.next||'已保存，自动执行适配尚未验证。';note(target,success);let toolData,profileData;
      try{[toolData,profileData]=await Promise.all([HC.api('/tools'),HC.api('/profiles')]);}catch(error){note(target,`${success} 状态刷新失败（${code(error)}），请刷新核对，不要重复提交。`,true);return;}
      if(!alive||serial!==epoch)return;drafts.delete('codearts');tools=toolData.tools||tools;profiles=profileData.profiles;profileChecks=profileData.checks||{};codeartsPending=false;renderList();renderDetail();note($('tools-config-feedback'),success);}
    catch(error){form.elements.ak.value='';form.elements.sk.value='';note(target,`保存未确认（${code(error)}）。凭据输入已清除。`,true);}
    finally{busy=false;codeartsPending=false;if(selected==='codearts')for(const node of $('tools-detail').querySelectorAll('[data-codearts-control]'))node.disabled=false;}
  }
  function renderProfiles(t){
    const wrap=section('可用模型',inWizard()?'先选模型，点「验证模型」发送一条测试消息。通过后点「设为新会话默认」，手机上的新对话就会使用这个模型。':'选择要使用的模型。验证模型会产生实际调用。');wrap.id='tools-profiles-section';
    const list=el('div','stack');wrap.append(list);const relevant=profiles.filter(p=>p.toolId===t.id);
    if(!relevant.length){list.append(el('p','empty-state','尚未添加模型配置。'));return;}
    for(const p of relevant){const row=el('article','list-row configuration-row');row.dataset.profileId=p.id;const details=el('div','stack');const service=modelServices.find(s=>s.id===serviceBindings[p.id]);details.append(el('strong','',service?.name||(p.id==='account-'+t.id?'官方账号':p.id==='provider-'+t.id?(t.id==='codearts'?'码道官方账号':'已有独立配置'):p.id)),el('span','help',p.model));
      const active=setup?.activeProfileId===p.id,verified=active&&setup?.state==='ready';row.dataset.setupState=verified?'ready':active?'configured':'missing';details.append(el('span','tag '+(verified?'good':active?'warning':''),active?statusLabel(t):'非默认'));if(verified&&setup.checkedAt)details.append(el('small','muted','最近成功调用：'+HC.time(setup.checkedAt)));row.append(details);
      const controls=el('div','toolbar');const choices=p.models||[p.model];let modelSelect;if(choices.length>1){modelSelect=document.createElement('select');modelSelect.setAttribute('aria-label',(service?.name||'模型配置')+'的模型');for(const model of choices){const option=el('option','',model);option.value=model;modelSelect.append(option);}modelSelect.value=choices.includes(profileModels.get(p.id))?profileModels.get(p.id):active?setup.activeModel:p.model;modelSelect.addEventListener('change',()=>{profileModels.set(p.id,modelSelect.value);clearFeedback(t.id,'tools-profile-feedback');});controls.append(modelSelect);}if(t.executionAdapter===true){const choose=action('设为新会话默认',()=>activateProfile(p,modelSelect?.value));choose.hidden=active&&ready(t)&&(!modelSelect||modelSelect.value===setup.activeModel);modelSelect?.addEventListener('change',()=>{choose.hidden=active&&ready(t)&&modelSelect.value===setup.activeModel;});if(inWizard()){
        const updateDefault=()=>{const check=validProfileCheck(p,t);choose.disabled=!check?.ready||check.model!==(modelSelect?.value||p.model);choose.dataset.needsTest=String(choose.disabled);};
        updateDefault();modelSelect?.addEventListener('change',updateDefault);
      }controls.append(choose);}
      if(canTestProfiles(t)){const test=action(verified?'重新验证模型':'验证模型',()=>testProfile(p,modelSelect?.value),verified?'button secondary':'button primary');if(inWizard())controls.insertBefore(test,controls.querySelector('button'));else controls.append(test);}row.append(controls);const check=validProfileCheck(p,t);if(check){const result=el('small',check.ready?'help':'feedback error',check.ready?`调用测试通过 · ${check.model} · ${HC.time(check.checkedAt)}`:`调用未通过 · ${check.code||'E_NOT_READY'}`);result.dataset.profileResult=p.id;const visibility=()=>{result.hidden=pendingProfiles.has(p.id)||ignoredProfileChecks.get(p.id)===checkStamp(check)||check.model!==(modelSelect?.value||p.model);};modelSelect?.addEventListener('change',visibility);visibility();details.append(result);}if(pendingProfiles.has(p.id))for(const node of controls.querySelectorAll('button,select'))node.disabled=true;list.append(row);}
    if(!inWizard())wrap.append(el('p','help','这里设置新会话的默认 CLI 与模型；已有会话保持原 CLI。更换已有会话的模型请在该会话内操作，换用其他 CLI 则新建对话。'));feedback(wrap,'tools-profile-feedback');
  }
  async function activateProfile(p,model){
    if(busy)return;busy=true;const target=$('tools-profile-feedback');note(target,'正在启用所选模型…');
    try{const result=await HC.api('/profiles/'+encodeURIComponent(p.id)+'/activate',{method:'POST',body:JSON.stringify(model?{model}:{})});const success=result.ready?`已设为新会话默认。已有对话继续使用各自绑定的 CLI 和模型。`:`已设为新会话默认（${result.toolVersion||'版本未提供'}），请验证所选模型。`;note(target,success);let nextSetup;
      try{nextSetup=await HC.api('/setup');}catch(error){note(target,`${success} 状态刷新失败（${code(error)}），请刷新核对，不要重复提交。`,true);return;}
      if(!alive)return;setup=nextSetup;renderList();renderDetail();note($('tools-profile-feedback'),success);if(inWizard())await HC.controller('guide').refresh();}
    catch(error){note(target,`激活失败（${code(error)}）。`,true);}finally{busy=false;}
  }
  async function testProfile(p,model){
    if(busy||!await HC.confirm('将实际调用此配置的模型，不切换当前 AI，可能产生用量或费用。是否继续？'))return;
    busy=true;pendingProfiles.add(p.id);for(const row of $('tools-detail').querySelectorAll('[data-profile-id]'))if(row.dataset.profileId===p.id)for(const node of row.querySelectorAll('button,select'))node.disabled=true;ignoredProfileChecks.set(p.id,checkStamp(profileChecks[p.id]));for(const node of $('tools-detail').querySelectorAll('[data-profile-result]'))if(node.dataset.profileResult===p.id)node.hidden=true;const target=$('tools-profile-feedback');note(target,'正在实际调用模型进行验证…');
    try{const result=await HC.api('/profiles/'+encodeURIComponent(p.id)+'/test',{method:'POST',body:JSON.stringify({confirmUsage:true,...(model?{model}:{})})});const success=result.ready?`模型验证通过（${HC.time(result.checkedAt)}）。`:`验证未通过（${result.code||'E_NOT_READY'}）。`;note(target,success,!result.ready);let nextSetup;
      try{nextSetup=await HC.api('/setup');}catch(error){note(target,`${success} 状态刷新失败（${code(error)}），请刷新核对，不要重复验证。`,true);return;}
      profileChecks=(await HC.api('/profiles')).checks||{};setup=nextSetup;pendingProfiles.delete(p.id);if(!alive||selected!==p.toolId)return;renderList();renderDetail();note($('tools-profile-feedback'),success,!result.ready);}
    catch(error){note(target,`验证未完成（${code(error)}）。不会自动重试。`,true);}finally{busy=false;pendingProfiles.delete(p.id);for(const row of $('tools-detail').querySelectorAll('[data-profile-id]'))if(row.dataset.profileId===p.id)for(const node of row.querySelectorAll('button,select'))node.disabled=node.dataset.needsTest==='true';}
  }
  async function refreshState(){saveDraft();try{await load();}catch{}}
  function scheduleJob(){clearTimeout(jobTimer);if(!alive||document.visibilityState!=='visible')return;const running=jobs.find(j=>j.toolId===selected&&['queued','running'].includes(j.state));if(running)jobTimer=setTimeout(()=>pollJob(running.id),2000);}
  async function pollJob(id){if(jobPolling||!alive)return;jobPolling=true;clearTimeout(jobTimer);
    try{const result=await HC.api('/jobs/'+encodeURIComponent(id));if(!alive)return;jobs=[result.job,...jobs.filter(j=>j.id!==id)];if(!['queued','running'].includes(result.job.state)){const data=await HC.api('/tools');tools=Array.isArray(data.tools)?data.tools:tools;setup=await HC.api('/setup');}
      renderList();renderDetail();scheduleJob();}
    catch(error){if(alive)note($('tools-page-feedback'),`作业状态暂不可读（${code(error)}）。作业 ID 已保留，可重新进入本页查询。`,true);}
    finally{jobPolling=false;}
  }
  window.addEventListener('hc:logout',()=>{detailViews.clear();drafts.clear();feedbackState.clear();pendingProfiles.clear();ignoredProfileChecks.clear();profileModels.clear();codeartsSelectedModel='';ignoredCodeartsTest='';auth=null;try{sessionStorage.removeItem(authorizationKey);}catch{}});
  function pause(){clearTimeout(jobTimer);clearTimeout(authTimer);jobTimer=null;authTimer=null;}
  async function resume(){if(busy){scheduleJob();scheduleAuth();return;}return load();}
  async function loadModels(){
    build();alive=true;const turn=++epoch;const [data,caps]=await Promise.all([HC.api('/tools'),HC.api('/capabilities')]);if(!alive||turn!==epoch)return {ok:false};tools=data.tools||[];capabilities=caps;
    const current=$('model-services-dialog');if(current?.dataset.inline==='true')await current.refreshData?.();else await openServices({inline:true});return {ok:true};
  }
  HC.register('models',{load:loadModels,stop,pause,resume:loadModels});
  HC.register('tools',{load,stop,pause,resume});
})();
