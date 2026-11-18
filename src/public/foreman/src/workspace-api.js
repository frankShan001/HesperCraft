'use strict';
const path = require('node:path');
const devices=require('./device-context');
const {Attachments} = require('./attachments');
const crypto = require('node:crypto');
const {checkedChecks} = require('../../catalog/src/source-review');
const {validSourceRef} = require('./tasks');
const {personalSourceChecksPass} = require('./source-provenance');
const {createProductionExternalPipeline} = require('./external-install-pipeline');
const { loadPipelineConfig, createPipeline, execute, PythonHdcDevice } = require('./pipeline-adapters');
const { AppRegistry } = require('./app-registry');
const { SourceService } = require('./source-service');
const { RepositoryBindings } = require('./repository-bindings');
const { RepositoryProvider } = require('./repository-provider');
const { RepositoryService } = require('./repository-service');
const { RepositoryCommunity } = require('./repository-community');
const { CatalogService, assertCollectibleRepository } = require('../../catalog/src');
const { ApplicationDiscovery } = require('../../catalog/src/discovery');
const { SourcePresentationReader } = require('../../catalog/src/presentation');
const { LibraryState } = require('./library-state');
const { RemoteSandboxRunner, PrivateSourceRunner } = require('../../catalog/src/remote');
const { createDeviceGate } = require('./device-gate');
const { developApp } = require('./assistant-actions');
const { createAgcSigningAdapter } = require('./agc-signing');
const REPO = path.resolve(__dirname, '../../../..');
const fail = code => Object.assign(new Error('工作台操作未完成，请检查工作室配置。'), { code });

function compactWireIcons(items, known) {
  const hits=new Set(known||[]),capable=Array.isArray(known);
  return items.map(item=>{
    const value=item.iconDataUri||item.presentation?.iconDataUri;
    if(typeof value!=='string'||!value.startsWith('data:image/'))return item;
    const iconKey=crypto.createHash('sha256').update(value).digest('hex');
    const copy={...item,iconKey};
    if(copy.presentation){copy.presentation={...copy.presentation};delete copy.presentation.iconDataUri;}
    if(capable&&hits.has(iconKey))delete copy.iconDataUri;else copy.iconDataUri=value;
    if(capable)hits.add(iconKey);
    return copy;
  });
}

function createWorkspaceApi({ store, profile, sessionService, notifications = null, provider = null, env = process.env,
  configLoader = loadPipelineConfig, registryFactory = options => new AppRegistry(options),
  sourceFactory = options => new SourceService(options), catalogFactory = options => new CatalogService(options),
  pipelineFactory = createPipeline, command = execute, externalPipeline = null,
  discoveryFactory = options => new ApplicationDiscovery(options), inventoryProvider, repositoryLookup, resolveCredential,repositoryProviderFactory=options=>new RepositoryProvider(options),repositoryGitCommand,conversationRunnerFactory } = {}) {
  let config, registry, source, catalog, discovery, pipeline, productionExternal, packageDelivery, repositoryBindings, repositoryService, repositoryProvider, releaseBindings, releaseService, community, privateBridge, installTail = Promise.resolve();
  const attachments = new Attachments(store.directory);
  let conversations;
  const checkOfficial = require('./official-updates').officialUpdates();
  const environmentReads=new Map();
  const availability=new (require('./session-availability').SessionAvailability)(provider);
  let agentFactoryTools;
  let studio,studioExecutor;
  const executeStudio=(op,input)=>{
    if(!studioExecutor){const {readExecutorConfig,createExecutor}=require('../../control-plane/src/executor.cjs');studioExecutor=createExecutor(readExecutorConfig('/etc/harmony-node/control-executor.json'),{timeoutMs:650000});}
    return studioExecutor(op,input);
  };
  const studioTool=(call,scope,emit)=>{
    if(call.name.startsWith('studio_project_'))return getStudio().capability(call,scope);
    if(scope.studio&&['harmony_project_build','studio_checkpoint'].includes(call.name)){
      if(Object.keys(call.args||{}).length)throw fail('E_STUDIO_INPUT');
      const e=getStudio().store.assertExecution(scope,scope.studio.executionId,scope.studio.fence);
      return executeStudio(call.name==='harmony_project_build'?'studio.build':'studio.checkpoint',{ownerId:scope.ownerId,deviceId:scope.deviceId,sessionId:scope.sessionId,toolId:e.toolId,permissionMode:e.permissionMode,studio:scope.studio});
    }
    if(call.name==='factory_applications')return {ok:true,...getRegistry().agentList(scope)};
    agentFactoryTools ||= new (require('./agent-factory-tools').AgentFactoryTools)({store,registry:getRegistry(),config:getBaseConfig(),pipeline:getExternalPipeline(),packageDelivery:getPackageDelivery(),deviceGate,studioStore:getStudio().store});
    return agentFactoryTools.handle(call,scope,emit);
  };
  const getStudio=()=>studio||(studio=new (require('./studio-service').StudioService)({directory:store.directory,sessions:sessionService,
    capacity:Number(env.STUDIO_MAX_WORKERS||1),runnerFactory:(input,onEvent)=>getConversations().runnerFactory(input,onEvent),toolHandler:studioTool,
    sourceReader:(_scope,source,fn)=>getPrivateBridge().source.withSource(source,fn),
    onEvent:(scope,event)=>{const r=getConversations().get(scope,scope.sessionId);getConversations().append(r,getStudio().projectEvent(scope,event));const done=getStudio().completedGroup(scope,event);if(done)getConversations().append(r,done);}
  }));
  const getConversations=()=>{
    if(conversations)return conversations;
    conversations=new (require('./conversation-service').ConversationService)({directory:store.directory,sessions:sessionService,store,provider,attachments,availability,...(conversationRunnerFactory?{runnerFactory:conversationRunnerFactory}:{}),
    getReference:appId=>{
      const a=getRegistry().get(appId,actor);
      return {appId:a.appId,name:a.name,bundleName:a.bundleName,versionCode:a.versionCode,versionName:a.versionName,
        status:a.status,agentSessionId:a.agentSessionId};
    },
    toolHandler:studioTool});
    conversations.studio=getStudio();return conversations;
  };
  const actor = { ownerId: profile.ownerId, deviceId: profile.deviceId };
  if(notifications){notifications.workspaceDeviceId=actor.deviceId;if(process.platform==='linux')notifications.authorizeDevice=id=>devices.access('devices.resolve',id);}
  const deviceGate = createDeviceGate({store,profile,env});
  const configPath = env.PIPELINE_CONFIG_FILE || path.join(REPO, 'local/config/pipeline.json');
  // Cached services retain the node baseline. Device selection belongs to the
  // current request/task and must never be captured from an earlier client.
  const getBaseConfig = () => config || (config = configLoader(configPath));
  const getConfig = () => devices.configFor(getBaseConfig());
  const getSource=()=>source||(source=sourceFactory({store,nativeSourceReader:(task,scope,fn)=>require('./studio-source').withSource(getStudio().store,task,scope,fn),httpExports:getBaseConfig().packageDelivery,directory:path.join(store.directory,'exports'),workspaceRoot:path.resolve(REPO,getConfig().workspaceRoot),getAppName:(appId,scope)=>getRegistry().get(appId,scope).name,sourceReader:(task,scope,fn)=>{if(task?.ownerId!==scope?.ownerId||task?.deviceId!==scope?.deviceId||scope.ownerId!==actor.ownerId||scope.deviceId!==actor.deviceId||!validSourceRef(task?.sourceRef))throw fail('E_AUTH_IDENTITY');const ref=task.sourceRef;const access=ref.access?{ownerId:scope.ownerId,deviceId:scope.deviceId,platform:ref.access.platform,accountId:ref.access.accountId,repositoryId:ref.access.repositoryId}:undefined;return getPrivateBridge().source.withSource({...ref,...(access?{access}:{})},fn);}}));
  const credential=resolveCredential||(async(input)=>{try{const {readExecutorConfig,createExecutor}=require('../../control-plane/src/executor.cjs');const exec=createExecutor(readExecutorConfig('/etc/harmony-node/control-executor.json'),{timeoutMs:15000});return await exec('git.credential',input);}catch{throw fail('E_REPOSITORY_AUTH');}});
  const getRepositoryProvider=()=>repositoryProvider||(repositoryProvider=repositoryProviderFactory({resolveCredential:credential}));
  const getPrivateBridge=()=>privateBridge||(privateBridge=new PrivateSourceRunner({ownerId:actor.ownerId,deviceId:actor.deviceId,remote:new RemoteSandboxRunner(),authorizeSource:async(access,repository)=>{
    const url=new URL(repository),expected=({github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'})[access.platform],name=url.pathname.replace(/^\//,'').replace(/\/$/,'').replace(/\.git$/,'');
    if(access.ownerId!==actor.ownerId||access.deviceId!==actor.deviceId||url.protocol!=='https:'||url.hostname!==expected||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name))throw fail('E_REPOSITORY_IDENTITY');
    const ctx={ownerId:actor.ownerId,accountId:access.accountId,platform:access.platform,repositoryId:access.repositoryId},repo=await getRepositoryProvider().get(ctx,name);
    if(repo.id!==access.repositoryId||repo.fullName!==name)throw fail('E_REPOSITORY_IDENTITY');
    const account=await getRepositoryProvider().identity(ctx),grant=await getRepositoryProvider().credential(ctx,'read');
    return {repository,authorization:'Basic '+Buffer.from(account.login+':'+grant.token,'utf8').toString('base64')};
  }}));
  const getRepositoryBindings=()=>repositoryBindings||(repositoryBindings=new RepositoryBindings({directory:path.join(store.directory,'repository-bindings'),registry:getRegistry(),repositoryLookup:repositoryLookup||(async({ownerId,accountId,platform,repositoryId,fullName})=>getRepositoryProvider().get({ownerId,accountId,platform,repositoryId},fullName)),resolveHead:(ctx,repo,branch)=>getRepositoryService().remote(ctx,repo,branch)}));
  const getRepositoryService=()=>repositoryService||(repositoryService=new RepositoryService({directory:path.join(store.directory,'repositories'),bindings:getRepositoryBindings(),source:getSource(),store,provider:getRepositoryProvider(),...(repositoryGitCommand?{gitCommand:repositoryGitCommand}:{})}));
  const getReleaseBindings=()=>releaseBindings||(releaseBindings=new RepositoryBindings({directory:path.join(store.directory,'publication-bindings'),registry:getRegistry(),repositoryLookup:async(ctx)=>getRepositoryProvider().get(ctx,ctx.fullName),resolveHead:(ctx,repo,branch)=>getReleaseService().remote(ctx,repo,branch)}));
  const getReleaseService=()=>releaseService||(releaseService=new RepositoryService({directory:path.join(store.directory,'publication-repositories'),bindings:getReleaseBindings(),source:getSource(),store,provider:getRepositoryProvider(),...(repositoryGitCommand?{gitCommand:repositoryGitCommand}:{})}));
  const sourceTarget=async(req)=>{
    const a=req.args||{};
    if(a.appId){const app=getRegistry().get(a.appId,actor);if(!app.sourceRef?.repository)throw fail('E_COMMUNITY_SOURCE');return {repository:app.sourceRef.repository,appId:a.appId,binding:getRepositoryBindings().get(a.appId,actor)};}
    const p=await getCatalog().handle({...req,op:a.projectId?'projects.get':'catalog.get',args:{id:a.projectId||a.id}});
    return {repository:p.repository};
  };
  const publicationTarget=async(req,checkSource)=>{
    const app=getRegistry().get(req.args.appId,actor),release=getReleaseBindings().get(app.appId,actor),binding=release||getRepositoryBindings().get(app.appId,actor);
    if(!binding||binding.platform!=='gitcode')throw fail('E_PUBLICATION_REPOSITORY');
    const ctx={ownerId:actor.ownerId,platform:binding.platform,accountId:binding.accountId,repositoryId:binding.repositoryId},repository=await getRepositoryProvider().get(ctx,binding.fullName);
    if(checkSource){
      if(repository.private||!binding.syncCommit)throw fail('E_PUBLICATION_PUBLIC_SOURCE');
      const service=release?getReleaseService():getRepositoryService();
      const preview=await service.handle({...req,op:'repositories.pushPreview',args:{appId:app.appId,message:'核对公开源码'}});
      if(preview.changeCount!==0||preview.baseCommit!==binding.syncCommit)throw fail('E_PUBLICATION_UNSAVED');
    }
    const repositoryUrl='https://gitcode.com/'+binding.fullName+'.git';
    return {app,binding,ctx,repositoryUrl,subPath:binding.subPath,commit:binding.syncCommit||'',snapshot:{appId:app.appId,versionCode:app.versionCode,repositoryId:binding.repositoryId,accountId:binding.accountId,repositoryUrl,subPath:binding.subPath,commit:binding.syncCommit||''}};
  };
  const getCommunity=()=>community||(community=new RepositoryCommunity({directory:path.join(store.directory,'repository-community'),provider:getRepositoryProvider(),sourceTarget,publicationTarget,catalog:()=>getCatalog().center({force:true})}));
  const library=new LibraryState({store,actor,config:getConfig,command,env,inventoryProvider,canInspect:()=>deviceGate.assertTaskAdmission({kind:'external_install'})});
  function getCatalog() {
    if(!catalog)catalog=catalogFactory({directory:path.join(store.directory,'catalog'),
      centerFile:env.FACTORY_CATALOG_FILE||path.join(REPO,'src/public/catalog/data/center.json'),
      rankingState:(items,force)=>library.decorate(items,'projects',force),
      centerUrl:env.FACTORY_CATALOG_URL,submitUrl:env.FACTORY_CATALOG_SUBMIT_URL,
      presentationLoader:(project,options)=>new SourcePresentationReader().read(project,options),
      updateResolver:(project,options)=>{if(project.access){const u=new URL(project.repository),name=u.pathname.replace(/^\//,'').replace(/\.git$/,'');return getRepositoryProvider().resolve({ownerId:project.access.ownerId,accountId:project.access.accountId,platform:project.access.platform,repositoryId:project.access.repositoryId},name,'HEAD');}return getDiscovery().resolve({...project,ref:'HEAD'},options);},
      addedAtLookup:project=>store.list(actor.ownerId,actor.deviceId).find(t=>t.state==='succeeded'&&t.result?.sourceAdded?.projectId===project.id)?.updatedAt,
      projectBusy:project=>store.list(actor.ownerId,actor.deviceId).some(t=>t.sourceRef?.id===project.id&&['queued','running','waiting_configuration','waiting_download'].includes(t.state)),
      sandbox:['ssh','local-helper'].includes(env.HARMONY_SANDBOX_TRANSPORT)?getPrivateBridge():undefined});
    return catalog;
  }
  const getDiscovery=()=>discovery||(discovery=discoveryFactory({catalog:getCatalog()}));
  function getRegistry() {
    if (!registry) {
      const c = getBaseConfig();
      registry = registryFactory({ directory: path.join(store.directory, 'applications'),
        workspaceRoot: path.join(REPO, 'local/workspaces'), devEcoHome: c.devEcoHome, store,
        prepareSigning:createAgcSigningAdapter(c,{env}),
        legacyIdentities: c.identities, legacyScope: actor });
    }
    return registry;
  }
  function getPackageDelivery(){const c=getBaseConfig();if(!c.packageDelivery)return null;if(!packageDelivery){const {PackageDelivery}=require('./package-delivery');packageDelivery=new PackageDelivery({config:c.packageDelivery,store,actor,device:new PythonHdcDevice(c),getName:t=>getRegistry().get(t.appId,actor).name});}return packageDelivery;}
  function getPipeline() {
    if (!pipeline) {const d=getPackageDelivery();pipeline=pipelineFactory(getBaseConfig(),{registry:getRegistry(),...(d?{device:{install:args=>d.deliver(args)}}:{})});}
    return pipeline;
  }
  async function delivery(op, input = {}) {
    const c = getConfig();
    const args = ['-m', 'harmony_delivery.workspace_bridge', op, '--deveco-home', c.devEcoHome,
      '--manifest', deviceGate.manifestPath,
      '--receipt', deviceGate.receiptPath];
    if(devices.current()&&op.startsWith('courier.')&&op!=='courier.check'){const identity=await createAgcSigningAdapter(c,{env}).hardware();
      args.push('--target',c.deviceTarget||c.hdcTarget);
      if(identity.type!=='emulator')args.push('--device-udid-sha256',crypto.createHash('sha256').update(identity.udid.toLowerCase()).digest('hex'));}
    if (op === 'courier.installUpdate') args.push('--package-id', input.packageId);
    if (op === 'environment.check' && input.appId) {
      const record = getRegistry().scoped(input.appId, actor);
      if (!record.legacy) args.push('--project', path.join(getRegistry().appsRoot, input.appId));
    }
    let response;
    try { response = await command(c.pythonExecutable || (process.platform === 'win32' ? 'py' : 'python3'), args,
      { cwd: path.join(REPO, 'src/public/delivery'), env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        timeout: op === 'courier.installUpdate' ? 1200000 : 120000 }); }
    catch { throw fail('E_WORKSPACE_DELIVERY'); }
    let result;
    try { result = JSON.parse(response.stdout); } catch { throw fail('E_WORKSPACE_DELIVERY'); }
    if (!result.ok) throw fail(/^E_[A-Z0-9_]+$/.test(result.error?.code || '') ? result.error.code : 'E_WORKSPACE_DELIVERY');
    if (op === 'environment.check' && Array.isArray(result.data?.checks)) {
      const configured = provider && ['cli','api'].includes(provider.name);
      result.data.checks.push({code:'AI_PROVIDER',label:'AI 执行引擎',status:configured?'configured':'unavailable',
        next:configured?'首次任务会核验模型响应。':'请在自己的工作室配置 CLI 或 API 引擎，模拟回复不能生成应用。'});
    }
    return result.data;
  }
  async function courierPackage() {
    const d=getPackageDelivery(); if(!d)throw fail('E_PACKAGE_UNAVAILABLE');
    const info=await delivery('courier.preflight');
    if(info.status!=='available'||info.verified!==true||!path.isAbsolute(info.artifactPath)||!Number.isSafeInteger(info.bytes)||info.bytes<1)throw fail('E_UPDATE_STATE');
    const digest=crypto.createHash('sha256').update([actor.ownerId,devices.current()||actor.deviceId,info.sha256,'courier-update'].join('\0')).digest('hex');
    const taskId=digest.slice(0,8)+'-'+digest.slice(8,12)+'-'+digest.slice(12,16)+'-'+digest.slice(16,20)+'-'+digest.slice(20,32);
    const t={...actor,originDeviceId:devices.current()||actor.deviceId,taskId,appId:'courier-update',artifact:{path:info.artifactPath,sha256:info.sha256,bytes:info.bytes,bundleName:info.bundleName,versionName:info.version,versionCode:info.versionCode}};
    const saved=await d.serial(()=>d.publish(t));
    return {package:{purpose:'courier-update',packageId:saved.id,taskId,appId:t.appId,name:'长庚开物',bundleName:info.bundleName,versionName:info.version,versionCode:info.versionCode,sha256:info.sha256,bytes:info.bytes,url:d.config.origin+'/console/api/v1/packages/'+saved.id+'/content',token:saved.token,expiresAt:saved.expiresAt}};
  }
  function getExternalPipeline() {
    if (env.HARMONY_EXTERNAL_INSTALL_ENABLED !== '1') throw fail('E_EXTERNAL_INSTALL_UNAVAILABLE');
    const value=externalPipeline || (productionExternal ||= createProductionExternalPipeline(getBaseConfig(),{registry:getRegistry(),getRepositoryBinding:(appId,scope)=>getRepositoryBindings().get(appId,scope),bridge:getPrivateBridge(),env,...(getPackageDelivery()?{device:{install:args=>getPackageDelivery().deliver(args)}}:{})}));
    if (!value || value.ready!==true || typeof value.run!=='function') throw fail('E_EXTERNAL_INSTALL_UNAVAILABLE');
    return {...value,run:async(task,options)=>{
      await options.emit({stage:'inspecting'});
      let project=await getCatalog().handle({...actor,requestId:'install-check',op:'projects.get',args:{id:task.sourceRef.id,commit:task.sourceRef.commit}},{signal:options.signal});
      if(project.repository!==task.sourceRef.repository||project.commit!==task.sourceRef.commit||(project.subPath||'')!==task.sourceRef.subPath)throw fail('E_SOURCE_VERSION_CHANGED');
      let checks;try{checks=checkedChecks(project.inspection?.checks,project.commit);}catch{}
      if(!checks||!['app','atomicService'].includes(checks.facts.bundleType)||project.inspection?.commit!==project.commit) {
        const result=await getCatalog().handle({...actor,requestId:'install-inspect',op:'projects.inspect',args:{id:project.id,commit:task.sourceRef.commit}},{signal:options.signal});
        try{checks=checkedChecks(result.checks,project.commit);}catch{throw fail('E_SOURCE_INSPECT_REQUIRED');}
      }
      if(!personalSourceChecksPass(checks,task.sourceRef,project,actor))throw fail('E_SOURCE_INSPECT_REQUIRED');
      const app=getRegistry().get(task.appId,actor);
      if((app.bundleType||'app')!==checks.facts.bundleType)throw fail('E_APP_TYPE_MISMATCH');
      return value.run(task,options);
    }};
  }
  function getInstallPipeline(){const {ExistingInstall}=require('./existing-install');return new ExistingInstall({store,registry:getRegistry(),config:getConfig(),delivery:getPackageDelivery(),rebuild:(task,options)=>getExternalPipeline().run(task,options)});}
  return { getPipeline, getRegistry, getExternalPipeline, getRepositoryBindings,getInstallPipeline,
    prepareDevice:async()=>{const config=await devices.prepare(getConfig());if(devices.current())await createAgcSigningAdapter(config,{env}).hardware();return config;},
    resolveAttachments: (req,ids)=>attachments.resolve(req,ids),
    attachmentImages: (req,items)=>attachments.images(req,items),
    discoverApplications(input,options) {return getDiscovery().search(input,options);},
    resolveApplicationSource(input,options) {return getDiscovery().resolve(input,options);},
    addApplicationSource(input,{signal}={}) {
      if(signal?.aborted)throw fail('E_TASK_CANCELLED');
      return getCatalog().handle({...actor,requestId:'chat-source-'+crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex'),
        op:'projects.add',args:input},{signal});
    },
    assistantState() {return {newAppSigningConfigured: registry ? registry.isSigningReady() : undefined};},
    close(){conversations?.close();},
    assertTaskAdmission: deviceGate.assertTaskAdmission,
    setTaskWake: deviceGate.setWake,
    async handle(request) {
      if (!request || request.ownerId !== actor.ownerId || request.deviceId !== actor.deviceId) throw fail('E_AUTH_IDENTITY');
      if(request.args?.experienceTrace!==undefined){if(typeof request.args.experienceTrace!=='boolean'||!['apps.library','apps.installed','apps.get','apps.open','catalog.list','catalog.get','projects.list','projects.get','repositories.communityList','environment.check','conversation.events','conversation.history'].includes(request.op))throw fail('E_REQUEST_FORMAT');const {experienceTrace,...args}=request.args;request={...request,args};}
      let knownIcons;
      if(request.args?.iconKeys!==undefined){
        if(!['apps.library','apps.installed','apps.list','catalog.list','projects.list'].includes(request.op)||
          !Array.isArray(request.args.iconKeys)||request.args.iconKeys.length>48||request.args.iconKeys.some(v=>typeof v!=='string'||! /^[a-f0-9]{64}$/.test(v)))throw fail('E_REQUEST_FORMAT');
        knownIcons=request.args.iconKeys;
        const {iconKeys,...args}=request.args;request={...request,args};
      }
      if(devices.current()&&request.op!=='courier.check'&&!/^(sessions|tasks|attachments|source|conversation|notifications)\./.test(request.op))await devices.prepare(getConfig());
      if(request.op==='apps.install'){
        if(!request.args||Object.keys(request.args).join(',')!=='appId')throw fail('E_REQUEST_FORMAT');
        const app=getRegistry().get(request.args.appId,actor),existing=store.findRequest(actor.ownerId,actor.deviceId,request.requestId);
        if(existing){if(existing.appId!==app.appId||existing.kind!=='workspace_install')throw fail('E_TASK_REQUEST_CONFLICT');return {taskId:existing.taskId,appId:app.appId};}
        const base=store.list(actor.ownerId,actor.deviceId).filter(t=>t.appId===app.appId&&t.artifact&&['succeeded','waiting_download'].includes(t.state)).sort((a,b)=>b.artifact.versionCode-a.artifact.versionCode||b.seq-a.seq)[0];
        if(!base)throw fail('E_PACKAGE_SOURCE_MISSING');
        store.assertExternalAdmission({...actor,appId:app.appId});
        const {task}=store.create({...actor,requestId:request.requestId,text:'安装应用：'+app.name,kind:'workspace_install',appId:app.appId,baseTaskId:base.taskId,...(base.sourceRef?{sourceRef:base.sourceRef}:{})});
        return {taskId:task.taskId,appId:app.appId};
      }
      if(request.op.startsWith('conversation.'))return getConversations().handle(request);
      if(request.op==='sessions.delete'||request.op==='sessions.archive'&&request.args.archived===true)
        conversations?.closeSession(actor,request.args.sessionId);
      if(request.op.startsWith('packages.')){const d=getPackageDelivery();if(!d)throw fail('E_PACKAGE_UNAVAILABLE');const a=request.args||{};if(!a||typeof a!=='object'||Array.isArray(a))throw fail('E_REQUEST_FORMAT');
        if(request.op==='packages.pending'&&Object.keys(a).length===0)return d.pending(actor);
        if(request.op==='packages.prepare'&&Object.keys(a).join(',')==='taskId'&&typeof a.taskId==='string')return d.prepare(actor,a.taskId);
        if(request.op==='packages.ready'&&Object.keys(a).sort().join(',')==='bytes,packageId,sha256,taskId')return d.ready(actor,a);
        if(request.op==='packages.install'&&Object.keys(a).sort().join(',')==='packageId,taskId'){deviceGate.assertTaskAdmission({kind:'create'});const result=await d.install(actor,a);return {task:sessionService.taskProjection(result.task,true)};}
        throw fail('E_REQUEST_FORMAT');}
      if (request.op.startsWith('attachments.')) return attachments.handle(request);
      if (/^repositories\.(community|publicationStatus)/.test(request.op)) return getCommunity().handle(request);
      if (request.op.startsWith('repositories.release')) {
        const suffix=request.op.slice('repositories.release'.length),op=suffix[0]?.toLowerCase()+suffix.slice(1);
        if(!['list','get','binding','bind','preview','task','retry','adoptExisting','checkUpdates','visibilityPreview','pushPreview','create','setVisibility','push'].includes(op))throw fail('E_REPOSITORY_OP');
        if(['create','bind','get','list','visibilityPreview'].includes(op)&&request.args.platform!=='gitcode')throw fail('E_PUBLICATION_REPOSITORY');
        if(op==='create'&&request.args.private!==false)throw fail('E_PUBLICATION_PUBLIC_SOURCE');
        if(op==='visibilityPreview'&&request.args.private!==false)throw fail('E_PUBLICATION_PUBLIC_SOURCE');
        let binding=request.args.appId?getReleaseBindings().get(request.args.appId,actor):null;
        const original=request.args.appId?getRepositoryBindings().get(request.args.appId,actor):null;
        const primaryPreview=request.args.previewId&&getRepositoryService().read().previews.some(p=>p.id===request.args.previewId&&p.ownerId===actor.ownerId&&p.deviceId===actor.deviceId);
        const primaryJob=request.args.requestId&&getRepositoryService().read().jobs.some(j=>j.requestId===request.args.requestId&&j.ownerId===actor.ownerId&&j.deviceId===actor.deviceId);
        const reuse=primaryPreview||primaryJob||!binding&&original?.platform==='gitcode'&&!['bind','create','list','get','task','retry','adoptExisting','visibilityPreview','setVisibility'].includes(op);
        const result=await (reuse?getRepositoryService():getReleaseService()).handle({...request,op:'repositories.'+op});
        return op==='binding'?{...result,separateRelease:!!binding}:result;
      }
      if (request.op==='repositories.import') {
        const a=request.args||{};if(!['github','gitcode','gitee'].includes(a.platform)||typeof a.accountId!=='string'||typeof a.repositoryId!=='string')throw fail('E_REPOSITORY_INPUT');
        const ctx={ownerId:actor.ownerId,accountId:a.accountId,platform:a.platform,repositoryId:a.repositoryId};
        const resolved=await getRepositoryProvider().resolve(ctx,a.fullName,a.ref||'HEAD');
        const repository='https://'+({github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'})[a.platform]+'/'+resolved.repository.fullName+'.git';
        const project=await getCatalog().handle({...request,op:'projects.add',args:{name:resolved.repository.fullName.split('/')[1].slice(0,100),repository,commit:resolved.commit,subPath:a.subPath||'',access:{...actor,platform:a.platform,accountId:a.accountId,repositoryId:a.repositoryId}}});
        return {project};
      }
      if (request.op==='repositories.installUpdate') {
        const action=async()=>{
          const a=request.args||{},b=getRepositoryBindings().get(a.appId,actor);if(!b||!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(a.commit||''))throw fail('E_REPOSITORY_INPUT');
          const previous=store.findRequest(actor.ownerId,actor.deviceId,request.requestId);if(previous){if(previous.kind!=='external_install'||previous.appId!==b.appId||previous.sourceRef?.commit!==a.commit||previous.sourceRef?.access?.repositoryId!==b.repositoryId||previous.sourceRef?.subPath!==b.subPath)throw fail('E_TASK_REQUEST_CONFLICT');return {taskId:previous.taskId,appId:b.appId};}
          deviceGate.assertTaskAdmission({kind:'external_install'});getExternalPipeline();
          const ctx={ownerId:actor.ownerId,accountId:b.accountId,platform:b.platform,repositoryId:b.repositoryId};
          const resolved=await getRepositoryProvider().resolve(ctx,b.fullName,a.commit);if(resolved.commit!==a.commit)throw fail('E_SOURCE_VERSION_CHANGED');
          const repository='https://'+({github:'github.com',gitcode:'gitcode.com',gitee:'gitee.com'})[b.platform]+'/'+resolved.repository.fullName+'.git';
          const project=await getCatalog().handle({...request,op:'projects.add',args:{name:b.fullName.split('/')[1].slice(0,100),repository,commit:a.commit,subPath:b.subPath,access:{...actor,platform:b.platform,accountId:b.accountId,repositoryId:b.repositoryId}}});
          const inspected=await getCatalog().handle({...request,op:'projects.inspect',args:{id:project.id}});let checks;try{checks=checkedChecks(inspected.checks,a.commit);}catch{throw fail('E_SOURCE_INSPECT_REQUIRED');}
          const sourceRef={id:project.id,repository,commit:a.commit,subPath:b.subPath,access:{platform:b.platform,accountId:b.accountId,repositoryId:b.repositoryId,mode:'bound'}};if(!validSourceRef(sourceRef))throw fail('E_SOURCE_INSPECT');
          const app=getRegistry().get(b.appId,actor);if(!personalSourceChecksPass(checks,sourceRef,project,actor)||(app.bundleType||'app')!==checks.facts.bundleType)throw fail('E_SOURCE_INSPECT_REQUIRED');
          store.assertExternalAdmission({...actor,appId:b.appId});const {task}=store.create({...actor,requestId:request.requestId,text:'更新关联源码应用',kind:'external_install',appId:b.appId,sourceRef});return {taskId:task.taskId,appId:b.appId};
        };
        const pending=installTail.then(action,action);installTail=pending.catch(()=>{});return pending;
      }
      if (request.op.startsWith('repositories.')) return getRepositoryService().handle(request);
      if(request.op==='sessions.availability'){
        const ids=request.args?.sessionIds;if(!Array.isArray(ids)||ids.length>20||ids.some(id=>typeof id!=='string'))throw fail('E_REQUEST_FORMAT');
        return {items:await availability.get(ids.map(id=>sessionService.scoped(actor.ownerId,actor.deviceId,id)),{force:request.args.force===true})};
      }
      if(request.op==='sessions.new'&&Object.keys(request.args||{}).some(k=>!['title','excludeSessionIds','toolId','model','profileId'].includes(k)))throw fail('E_REQUEST_FORMAT');
      if (request.op==='assistant.capabilities' || request.op==='sessions.configure' || request.op==='sessions.new'&&request.args?.toolId) {
        const capabilities=typeof provider?.capabilities==='function' ? await provider.capabilities() : {tools:[]};
        if (request.op==='assistant.capabilities') {
          const args=request.args||{},cursor=args.cursor===undefined?0:args.cursor;
          if(Object.keys(args).some(k=>k!=='cursor')||!Number.isSafeInteger(cursor)||cursor<0)throw fail('E_REQUEST_FORMAT');
          const entries=capabilities.tools.flatMap(({toolId,name,available,models})=>models.map(({model,name:modelName,profileId,default:isDefault,images})=>
            ({toolId,name,available,model:{model,name:modelName,profileId,default:isDefault,images:images===true}})));
          if(cursor>entries.length)throw fail('E_REQUEST_FORMAT');
          const tools=[];let next=cursor;
          while(next<entries.length) {
            const entry=entries[next];let tool=tools.find(x=>x.toolId===entry.toolId);
            if(!tool){tool={toolId:entry.toolId,name:entry.name,available:entry.available,models:[]};tools.push(tool);}
            tool.models.push(entry.model);
            if(Buffer.byteLength(JSON.stringify({tools,nextCursor:next+1,hasMore:true}),'utf8')>12000){
              tool.models.pop();if(!tool.models.length)tools.pop();
              if(next===cursor)throw fail('E_WIRE_LIMIT');break;
            }
            next++;
          }
          const selected=capabilities.defaultSelection;
          return {tools,nextCursor:next,hasMore:next<entries.length,...(selected?{defaultSelection:{toolId:selected.toolId,model:selected.model,profileId:selected.profileId}}:{})};
        }
        const {toolId,model,profileId}=request.args||{};
        const tool=capabilities.tools.find(x=>x.available && x.toolId===toolId);
        const matches=(tool?.models||[]).filter(m=>m.model===model && (profileId===undefined||m.profileId===profileId));
        if (matches.length!==1) throw fail('E_AI_NOT_CONFIGURED');
        const selection={toolId,model,profileId:matches[0].profileId,snapshotSha256:matches[0].snapshotSha256};
        if(request.op==='sessions.new')return sessionService.handle({...request,args:{title:request.args.title,excludeSessionIds:request.args.excludeSessionIds,selection}});
        conversations?.assertSelectionChange(actor,request.args.sessionId);
        return sessionService.handle({...request,args:{sessionId:request.args.sessionId,selection}});
      }
      if (request.op.startsWith('notifications.')) {
        if (!notifications) throw fail('E_PUSH_UNAVAILABLE');
        const physical=devices.current()||actor.deviceId;
        const result = await notifications.handle(physical===request.deviceId?request:{...request,deviceId:physical}, {...actor,deviceId:physical});
        if (request.op === 'notifications.register' && typeof notifications.reconcile === 'function')
          void notifications.reconcile(store.list(actor.ownerId,actor.deviceId), {isHidden: task => sessionService.isHiddenTask?.(task) === true}).catch(() => {});
        return result;
      }
      if (request.op === 'tasks.resume') deviceGate.assertTaskAdmission({kind:'create'});
      if (request.op.startsWith('sessions.') || request.op.startsWith('tasks.')) {
        const result=sessionService.handle(request);
        const items=result.session?.sessionId?[result.session]:request.op==='sessions.list'?result.items:[];
        if(items?.length){const checks=await availability.get(items.map(s=>sessionService.scoped(actor.ownerId,actor.deviceId,s.sessionId)));
          for(const s of items)s.availability=checks.find(v=>v.sessionId===s.sessionId)?.availability;}
        return result;
      }
      if (request.op==='apps.develop') {
        const args=request.args;
        if (!args || Object.keys(args).some(k=>!['appId','text'].includes(k))) throw fail('E_REQUEST_FORMAT');
        const result=developApp({scope:actor,appId:args.appId,text:args.text,requestId:request.requestId,
          registry:getRegistry(),store,admit:deviceGate.assertTaskAdmission});
        return {taskId:result.task.taskId,appId:result.task.appId};
      }
      if (request.op==='apps.open') {
        const app=getRegistry().get(request.args.appId,actor);
        const [item]=await library.decorate([app],'apps',true);
        if(!item.library.canOpen)throw fail(item.library.installation.state==='absent'?'E_APP_NOT_INSTALLED':'E_DEVICE_NOT_CHECKED');
        return {bundleName:app.bundleName,abilityName:item.library.installation.abilityName,moduleName:item.library.installation.moduleName};
      }
      if(request.op==='apps.library') {
        await getCatalog().handle({...request,op:'projects.list',args:{limit:1,force:request.args.force===true}});
        const result=await library.libraryPage(request.args,record=>getRegistry().get(record.appId,actor));
        for(const item of result.items)if(item.presentation?.iconDataUri===item.iconDataUri&&item.iconDataUri) {
          const {iconDataUri,...presentation}=item.presentation;item.presentation=presentation;
        }
        result.items=compactWireIcons(result.items,knownIcons);
        while(result.items.length>1&&Buffer.byteLength(JSON.stringify(result))>22*1024) {
          result.items.pop();result.hasMore=true;result.nextCursor=String(Number(request.args.cursor||0)+result.items.length);
        }
        if(Buffer.byteLength(JSON.stringify(result))>22*1024&&result.items.length) {
          // A single persisted record can carry large inspection or artwork data.
          // Detail endpoints supply those; keep the list actionable and bounded.
          const item=result.items[0], fields=['itemType','isCollected','projectId','id','appId','seq','name','status',
            'bundleName','versionCode','versionName','iconKey','repository','subPath','commit','addedAt','library'];
          result.items[0]=Object.fromEntries(fields.filter(k=>item[k]!==undefined).map(k=>[k,item[k]]));
        }
        if(Buffer.byteLength(JSON.stringify(result))>22*1024)throw fail('E_WORKSPACE_RESPONSE_SIZE');
        return result;
      }
      if(request.op==='apps.installed') {
        const result=await library.installedPage(request.args,record=>getRegistry().get(record.appId,actor));
        // Lists already carry the thumbnail at the top level. Do not spend
        // the frame budget twice and unnecessarily hide apps behind pagination.
        for(const item of result.items)if(item.presentation?.iconDataUri===item.iconDataUri&&item.iconDataUri) {
          const {iconDataUri,...presentation}=item.presentation;item.presentation=presentation;
        }
        result.items=compactWireIcons(result.items,knownIcons);
        while(result.items.length>1&&Buffer.byteLength(JSON.stringify(result))>22*1024) {
          result.items.pop();result.hasMore=true;result.nextCursor=result.items.at(-1).seq;
        }
        return result;
      }
      if (request.op.startsWith('apps.')) {
        const result=await getRegistry().handle(request);
        if(request.op==='apps.list'&&Array.isArray(result.items)) {
          result.items=await library.decorate(result.items,'apps',request.args.force===true);
          result.items=compactWireIcons(result.items,knownIcons);
        while(result.items.length>1&&Buffer.byteLength(JSON.stringify(result))>22*1024) {result.items.pop();result.hasMore=true;result.nextCursor=result.items.at(-1).seq;}
        }
        if(request.op==='apps.get'&&result.app){
          // Older applications already belong to a real conversation. Reuse it
          // so the application entry does not silently start another workspace.
          const history=store.list(actor.ownerId,actor.deviceId).filter(t=>t.kind==='chat'&&t.sessionId&&t.result?.operations?.some(o=>o.appId===result.app.appId));
          const sessionId=result.app.agentSessionId||history.at(-1)?.sessionId;
          if(sessionId&&sessionService){try{sessionService.scoped(actor.ownerId,actor.deviceId,sessionId);result.app.agentSessionId=sessionId;}catch{delete result.app.agentSessionId;}}
          [result.app]=await library.decorate([result.app],'apps',request.args.force===true);
        }
        return result;
      }
      if (request.op.startsWith('source.')) {
        return getSource().handle(request);
      }
      if (request.op.startsWith('catalog.') || request.op.startsWith('projects.')) {
        getCatalog();
        if(request.op==='projects.collect') {
          const input=request.args;
          assertCollectibleRepository(input.repository);
          const fixed=await getDiscovery().resolve({repository:input.repository,ref:input.ref||'HEAD',name:input.name,subPath:input.subPath||''});
          return catalog.handle({...request,op:'projects.add',args:fixed});
        }
        if (request.op === 'projects.install') {
          const action = async () => {
            const existing=store.findRequest(actor.ownerId,actor.deviceId,request.requestId);
            if(existing){if(existing.kind!=='external_install'||existing.sourceRef?.id!==request.args.id)throw fail('E_TASK_REQUEST_CONFLICT');return {taskId:existing.taskId,appId:existing.appId};}
            deviceGate.assertTaskAdmission({kind:'external_install'});
            getExternalPipeline();
            const p = await catalog.handle({...request, op:'projects.get',args:{...request.args,force:true}});
            const sourceRef = {id:p.id, repository:p.repository, commit:p.commit, subPath:p.subPath || '',...(p.access?{access:{platform:p.access.platform,accountId:p.access.accountId,repositoryId:p.access.repositoryId,mode:'first'}}:{})};
            if (!validSourceRef(sourceRef)) throw fail('E_SOURCE_INSPECT');
            // Source type is established before selecting an AGC identity.
            // Old inspections without this fact cannot silently default to APP.
            let checks;try{checks=checkedChecks(p.inspection?.checks,p.commit);}catch{}
            if(p.inspection?.commit!==p.commit||!['app','atomicService'].includes(checks?.facts.bundleType)) {
              const inspected=await catalog.handle({...request,op:'projects.inspect',args:{...request.args,commit:p.commit}});
              try{checks=checkedChecks(inspected.checks,p.commit);}catch{throw fail('E_SOURCE_INSPECT_REQUIRED');}
            }
            if(!['app','atomicService'].includes(checks.facts.bundleType)||request.args.prepare!==true&&
                !personalSourceChecksPass(checks,sourceRef,p,actor))throw fail('E_SOURCE_INSPECT_REQUIRED');
            const bundleType=checks.facts.bundleType;
            deviceGate.assertTaskAdmission({kind:'external_install'});
            const identityKey=p.access?[actor.ownerId,actor.deviceId,p.access.platform,p.access.accountId,p.access.repositoryId,p.subPath||'',bundleType]:[actor.ownerId,actor.deviceId,p.repository,p.subPath||''];
            if(!p.access&&bundleType==='atomicService')identityKey.push(bundleType);
            const key=crypto.createHash('sha256').update(JSON.stringify(identityKey)).digest('hex');
            const app=await getRegistry().create({...actor,name:String(p.name).slice(0,60),requestId:'external-'+key,reuseExistingName:true,bundleType});
            deviceGate.assertTaskAdmission({kind:'external_install'});
            store.assertExternalAdmission({...actor,appId:app.appId});
            const {task}=store.create({...actor,requestId:request.requestId,text:'安装开源项目：'+String(p.name).slice(0,60),kind:'external_install',appId:app.appId,sourceRef});
            return {taskId:task.taskId,appId:task.appId};
          };
          const pending=installTail.then(action,action); installTail=pending.catch(()=>{}); return pending;
        }
        if (request.op === 'projects.status') {
          const result=await catalog.handle(request);
          let available=false,reason;
          try {getExternalPipeline();available=true;} catch (error) {reason=/^E_[A-Z0-9_]{1,60}$/.test(error.code||'')?error.code:'E_EXTERNAL_INSTALL_UNAVAILABLE';}
          const latest=store.list(actor.ownerId,actor.deviceId).filter(t=>t.kind==='external_install'&&t.sourceRef?.id===request.args.id).sort((a,b)=>b.seq-a.seq)[0];
          result.delivery={available,mode:'independent-debug',...(reason?{reason}:{}),...(latest?{taskId:latest.taskId,appId:latest.appId}:{})};
          if(available) result.next=result.inspection?.checks?.scope?.complete && !result.inspection.checks.issues.some(x=>x.severity==='blocker') ? '可提交独立身份的签名安装任务，完成后以设备核验结果为准。' : '请先完成固定提交的源码初检并处理阻断问题。';
          return result;
        }
        const result=await catalog.handle(request);
        if(['projects.list','catalog.list'].includes(request.op)&&Array.isArray(result.items)) {
          result.items=await library.decorate(result.items,'projects',request.args.force===true);
          result.items=compactWireIcons(result.items,knownIcons);
        while(result.items.length>1&&Buffer.byteLength(JSON.stringify(result))>22*1024) {result.items.pop();result.hasMore=true;result.nextCursor=String(Number(request.args.cursor||0)+result.items.length);}
        }
        if(['projects.get','projects.refresh','catalog.get'].includes(request.op)&&result.id)return (await library.decorate([result],'projects'))[0];
        return result;
      }
      if(request.op==='courier.prepareUpdate') {
        if(!request.args || Object.keys(request.args).length)throw fail('E_REQUEST_FORMAT');
        return courierPackage();
      }
      if(request.op==='courier.installUpdate') {
        if(!request.args || Object.keys(request.args).join(',')!=='packageId'||!/^[a-f0-9]{64}$/.test(request.args.packageId))throw fail('E_REQUEST_FORMAT');
        return deviceGate.run(request.op, async()=>{const current=await courierPackage();if(current.package.packageId!==request.args.packageId)throw fail('E_PACKAGE_RECEIPT');return delivery(request.op,request.args);});
      }
      if (['courier.status','courier.upgrade','courier.verify'].includes(request.op))
        return deviceGate.run(request.op, () => delivery(request.op, request.args));
      if(request.op==='environment.check') {
        if(!request.args||Object.keys(request.args).some(k=>k!=='appId'))throw fail('E_REQUEST_FORMAT');
        const key=JSON.stringify([devices.current()||actor.deviceId,request.args.appId||'']);
        const old=environmentReads.get(key);
        if(old?.promise)return old.promise;
        if(old?.data&&Date.now()-old.at<30000)return old.data;
        const entry={};environmentReads.set(key,entry);
        const action=async()=>{
          if(devices.current())await createAgcSigningAdapter(getConfig(),{env}).hardware();
          const data=await delivery(request.op,request.args);entry.data=data;entry.at=Date.now();return data;
        };
        entry.promise=action();
        try{return await entry.promise;}finally{delete entry.promise;if(!entry.data)environmentReads.delete(key);
          while(environmentReads.size>20){const first=[...environmentReads].find(([,v])=>!v.promise);if(!first)break;environmentReads.delete(first[0]);}}
      }
      if (request.op==='courier.check') {
        if (!Object.hasOwn(request.args,'version')) return delivery(request.op, request.args);
        if (typeof request.args.version!=='string' || request.args.version.length>64) throw fail('E_REQUEST_FORMAT');
        const [local, official] = await Promise.all([
          delivery(request.op, {}).catch(() => ({status:'unavailable', notes:'工作室更新包暂无法核对。'})),
          checkOfficial(request.args.version,request.args.commit)
        ]);
        return {...local, ...official};
      }
      throw fail('E_WORKSPACE_OP');
    }
  };
}
module.exports = { createWorkspaceApi, compactWireIcons };
