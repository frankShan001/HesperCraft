const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {Store,writePrivate}=require('./store.cjs');
const {Auth}=require('./auth.cjs');
const {Jobs}=require('./jobs.cjs');
const {DeviceRequests}=require('./device-requests.cjs');
const {Authorizations}=require('./authorizations.cjs');
const {SigningAuthorizations}=require('./signing-authorizations.cjs');
const {McpAccess}=require('./mcp-access.cjs');
const {createMcp,PROTOCOL}=require('./mcp.cjs');
const {createArtifactDownloads}=require('./artifact-downloads.cjs');
const {Readable}=require('node:stream');
const {GitAccounts}=require('./git-accounts.cjs');
const {gitAuthReturn}=require('./git-auth-return.cjs');
const {ModelServices}=require('./model-services.cjs');
const onboarding=require('./onboarding.cjs');
const tools=require('./tools/index.cjs');
const {supportedAgentTools}=require('./agent-cli.cjs');
const {capabilities:toolCapabilities}=require('./tool-capabilities.cjs');
const {createInstallationGuide}=require('./installation-guide.cjs');
const BASE='/console/api/v1';
function mobileRouteAllowed(route,method) {
  if(method==='GET' && (route==='/git/status'||/^\/git\/authorizations\/[A-Za-z0-9._:-]{1,128}$/.test(route)||/^\/git\/accounts\/[0-9a-f-]{36}\/installations$/.test(route)))return true;
  if(method==='POST' && route==='/git/authorizations')return true;
  if(method==='DELETE' && (/^\/git\/accounts\/[0-9a-f-]{36}$/.test(route)||/^\/git\/authorizations\/[0-9a-f-]{36}$/.test(route)))return true;
  if(method==='POST' && ['/device-requests','/device-requests/claim','/device-requests/relay-claim','/tools/plan','/tools/install','/tools/codebuddy/authorization','/signing/authorization'].includes(route))return true;
  if(method==='GET' && ['/health','/capabilities','/setup','/status','/tools','/jobs','/signing/agc','/onboarding','/onboarding/descriptor'].includes(route))return true;
  if(method==='GET' && /^\/jobs\/[0-9a-f-]{36}$/.test(route))return true;
  if(['GET','DELETE'].includes(method) && /^\/authorizations\/[0-9a-f-]{36}$/.test(route))return true;
  if(['GET','DELETE'].includes(method) && /^\/signing\/authorization\/[0-9a-f-]{36}$/.test(route))return true;
  if(method==='POST' && /^\/signing\/authorization\/[0-9a-f-]{36}\/callback$/.test(route))return true;
  if(method==='POST' && /^\/profiles\/[A-Za-z0-9_-]{1,48}\/test$/.test(route))return true;
  return false;
}
function send(res,status,value,headers={}) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}); res.end(JSON.stringify(value)); }
function fail(res,status,code,next='请检查请求并重试。') {send(res,status,{error:{code,next}});}
async function body(req) { if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')) throw Object.assign(new Error(),{status:415,code:'E_CONTENT_TYPE'}); let chunks=[],size=0; for await(const chunk of req) {size+=chunk.length;if(size>16384)throw Object.assign(new Error(),{status:413,code:'E_TOO_LARGE'});chunks.push(chunk);} try {const value=JSON.parse(Buffer.concat(chunks).toString('utf8')); if(!value || typeof value!=='object' || Array.isArray(value))throw Error(); return value;}catch {throw Object.assign(new Error(),{status:400,code:'E_JSON'});} }
function publicJob(j) { const {key,fingerprint,...rest}=j;return rest; }
function pushAuthorization(value) {
  if(!value || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id||'') || !['waiting_scan','waiting_confirmation','authorized','expired','failed'].includes(value.state) || typeof value.expiresAt!=='string' || !Number.isFinite(Date.parse(value.expiresAt))) throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});
  const result={id:value.id,state:value.state,expiresAt:value.expiresAt};
  if(value.qrContent!==undefined) { let url; try {url=new URL(value.qrContent);}catch {throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});} if(url.protocol!=='https:' || !url.hostname.endsWith('.huawei.com') || url.username || url.password || (url.port && url.port!=='443') || value.qrContent.length>4096)throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});result.qrContent=url.href; }
  if(typeof value.errorCode==='string' && /^E_[A-Z0-9_]{1,60}$/.test(value.errorCode))result.errorCode=value.errorCode;
  return result;
}
function pushStatus(value) {
  if(!value || typeof value.configured!=='boolean' || value.mode!=='test' || value.category!=='MARKETING')throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});
  const result={configured:value.configured,mode:'test',category:'MARKETING'};
  if(typeof value.code==='string' && /^E_[A-Z0-9_]{1,60}$/.test(value.code))result.code=value.code;
  if(typeof value.projectId==='string' && /^[A-Za-z0-9_-]{1,256}$/.test(value.projectId))result.projectId=value.projectId;
  if(value.authorization)result.authorization=pushAuthorization(value.authorization);
  if(typeof value.activationRequired==='boolean')result.activationRequired=value.activationRequired;
  if(typeof value.profileRefreshRequired==='boolean')result.profileRefreshRequired=value.profileRefreshRequired;
  return result;
}
function createServer(config, overrides={}) {
  const browserOrigin=new URL(config.browserOrigin||config.origin).origin;
  const mobileOrigin=new URL(config.mobileOrigin||config.origin).origin;
  const store=overrides.store || new Store(config.stateDir), auth=new Auth(config.token,browserOrigin,store), registry=overrides.tools||tools, plans=new Map();
  // Remember the guide for a fresh owner even if the browser closes during password change.
  if(auth.mustChangePassword() && store.data.guideStep === undefined) {
    store.data.guideStep='node';
    store.save();
  }
  const guideState=()=>({guideStep:store.data.guideStep ?? null});
  const installRoot=config.installRoot||path.join(config.stateDir,'tools');
  if(!path.isAbsolute(installRoot))throw Error('Install root must be absolute');
  const devices=new DeviceRequests(store,mobileOrigin,overrides.relayEnrollmentExecutor); let activePlans=0, profileBusy=false, agcChecking=false, agcSaving=false, pushBusy=false, discoveryBusy=false, codeartsBusy=false;
  const authorizations=new Authorizations(store,overrides.authorizationExecutor);
  const gitAccounts=overrides.gitAccounts||new GitAccounts(config.stateDir);
  const modelServices=new ModelServices(store,overrides);
  const signingAuthorizations=new SigningAuthorizations(store,overrides.signingExecutor);
  const mcpAccess=new McpAccess(config.stateDir);
  const packageDownloads=config.artifactRoot?createArtifactDownloads({artifactRoot:config.artifactRoot,authorizeDevice:overrides.deviceAccessExecutor,nodeId:store.data.nodeId}):null;
  const sourceDownloads=config.artifactRoot?createArtifactDownloads({artifactRoot:path.join(config.artifactRoot,'source-exports'),authorizeDevice:overrides.deviceAccessExecutor,nodeId:store.data.nodeId,kind:'source'}):null;
  // A private in-process adapter reuses the validated management routes and locks.
  // Only the fixed MCP tool definitions choose a route; clients cannot submit URLs.
  async function invokeMcp(method,route,value,extraHeaders={}){
    const sessionToken=crypto.randomBytes(32).toString('base64url'),csrf=crypto.randomBytes(32).toString('base64url');
    auth.sessions.set(sessionToken,{csrf,expires:Date.now()+180000});
    try{
      const req=Readable.from(value===undefined?[]:[Buffer.from(JSON.stringify(value))]);
      Object.assign(req,{method,url:BASE+route,socket:{remoteAddress:'mcp-internal'},headers:{host:new URL(browserOrigin).host,origin:browserOrigin,'content-type':'application/json','x-node-session':sessionToken,'x-csrf-token':csrf,...extraHeaders}});
      let status=500,result;
      await handle(req,{writeHead(code){status=code;},end(bytes){result=bytes?JSON.parse(String(bytes)):{};}},'private');
      if(status>=400)throw Object.assign(Error(),{code:result.error?.code||'E_MCP_OPERATION',status});
      return result;
    }finally{auth.sessions.delete(sessionToken);}
  }
  const mcp=createMcp({access:mcpAccess,invoke:invokeMcp,mustChangePassword:()=>auth.mustChangePassword(),origin:browserOrigin});
  async function registerCodeArtsOfficial(prepare=true){
    const models=store.data.toolConfigurations?.codearts?.validation?.models;if(!toolCapabilities('codearts').profile||!models?.length)return;
    const existing=store.data.profiles.find(p=>p.id==='provider-codearts');if(!existing&&store.data.profiles.length>=128)return;
    const profile={id:'provider-codearts',toolId:'codearts',model:existing&&models.includes(existing.model)?existing.model:models[0],models,credentialsRef:'provider-codearts'};
    store.data.profiles=store.data.profiles.filter(p=>p.id!==profile.id);store.data.profiles.push(profile);store.save();
    if(prepare&&typeof overrides.profilePrepareExecutor==='function')try{await overrides.profilePrepareExecutor({profile});}catch{}
  }
  async function syncProfiles() {
    if(typeof overrides.profilePrepareExecutor!=='function'||profileBusy)return;
    profileBusy=true;
    try {await registerCodeArtsOfficial(false);
    for(const profile of store.data.profiles.slice(0,128)) {
      if(!supportedAgentTools.includes(profile.toolId))continue;
      try {await overrides.profilePrepareExecutor({profile:{...profile}});} catch {}
    }await modelServices.reconcile();} finally {profileBusy=false;}
  }
  async function readSetup() {
    const active=store.data.activeProfile;
    const ai=await onboarding.readAiStatus(store,overrides.aiStatusExecutor,active,()=>profileBusy);
    let {state,next}=ai;
    const {authorization,checkedAt=null,lastOutcome=null}=ai;
    const modelState=state;if(active&&!toolCapabilities(active.toolId).factory){state='model_test_only';next='此工具可以测试模型，但尚未接入工厂助手。配置已保留，请选择支持会话的工具。';}
    return {initialized:true,state,modelState,factorySupported:!!active&&toolCapabilities(active.toolId).factory,authorization,lastOutcome,activeProfileId:active?.id||null,activeToolId:active?.toolId||null,activeModel:active?.model||null,toolVersion:active?.version||null,checkedAt,toolInstallation:'user-selection-required',executionMode:active?'cloud':'not-configured',next};
  }
  let toolsReadFlight=null;
  function localCodeArtsConfig() {
    const saved=store.data.toolConfigurations?.codearts;
    if(saved)return saved;
    const stat=fs.lstatSync(path.join(config.stateDir,'secrets','provider-codearts'),{throwIfNoEntry:false});
    if(stat?.isFile()&&stat.nlink===1&&!(stat.mode&0o077)&&stat.uid===process.getuid?.())
      return {credentialsRef:'provider-codearts'};
    return null;
  }
  async function readTools() {
    const catalog=await registry.listTools(), entries=new Array(catalog.length), setup=await readSetup();
    let cursor=0;
    async function worker() {
      while(cursor<catalog.length) {
        const index=cursor++, tool=catalog[index];
        let probe={status:'check_failed',code:'E_PROBE_UNAVAILABLE'};
        if(typeof overrides.probeExecutor==='function') {
          try {probe=await overrides.probeExecutor({toolId:tool.id,installRoot,registry});} catch(e) {probe={status:'check_failed',code:/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_PROBE_FAILED'};}
        }
        if(!probe||typeof probe!=='object')probe={status:'check_failed',code:'E_PROBE_FAILED'};
        const installationKnown=['installed_not_authorized','installed_unverified','absent'].includes(probe.status);
        const matches=probe.status==='installed_not_authorized'&&setup.activeToolId===tool.id&&setup.toolVersion===probe.version;
        const authorizationStatus=matches?setup.authorization:'unknown';
        const readiness=matches&&setup.state==='ready'?'ready':authorizationStatus==='authorized'?'authorized':installationKnown&&probe.status==='installed_not_authorized'?'installed':'not_ready';
        const installed=['installed_not_authorized','installed_unverified'].includes(probe.status);
        const installationStatus=installed?'installed':probe.status==='absent'?'absent':'check_failed';
        const installationCode=typeof probe.code==='string'&&/^(?:E_)?[A-Z][A-Z0-9_]{1,60}$/.test(probe.code)?probe.code:installationStatus==='check_failed'?'E_PROBE_FAILED':null;
        const officialAuthorization=setup.activeProfileId==='account-'+tool.id?authorizationStatus:store.data.authorizations?.some(a=>a.toolId===tool.id&&a.profileId==='account-'+tool.id&&a.state==='authorized')?'authorized':'unknown';
        let configurationTest=tool.id==='codearts'?store.data.toolConfigurations?.codearts?.test||null:null;
        if(configurationTest){const service=configurationTest.serviceId?store.data.modelServices.find(s=>s.id===configurationTest.serviceId):null;if(configurationTest.serviceId&&(!service||service.revision!==configurationTest.serviceRevision||!service.models.includes(configurationTest.model))||configurationTest.state==='verified'&&configurationTest.version!==probe.version)configurationTest=null;}
        entries[index]={...tool,configurationValidation:tool.id==='codearts'?store.data.toolConfigurations?.codearts?.validation||null:null,configurationTest,configurationCheckSupported:tool.id==='codearts'&&typeof overrides.codeartsExecutor==='function',configurationSaved:!!(tool.id==='codearts'?localCodeArtsConfig():store.data.toolConfigurations?.[tool.id])||store.data.profiles.some(p=>p.toolId===tool.id),installationStatus,installationCode,installationScope:'managed_directory',officialAuthorization,mobileSetup:tool.id==='codebuddy'&&typeof overrides.authorizationExecutor==='function',authorizationStatus,recipeVerified:tool.supportTier==='installed_recipe' && typeof tool.verifiedAt==='string',capabilities:toolCapabilities(tool.id),modelInvocationAdapter:toolCapabilities(tool.id).profile,executionAdapter:toolCapabilities(tool.id).factory,nodeInstalled:installationKnown?installed:null,nodeVersionVerified:probe.status==='installed_not_authorized',nodeVersion:typeof probe.version==='string' && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(probe.version)?probe.version:null,readiness};
      }
    }
    await Promise.all(Array.from({length:Math.min(2,catalog.length)},()=>worker()));
    const preferred=['codearts','deepseek_harness','codebuddy'];
    const rank=id=>{const index=preferred.indexOf(id);return index<0?preferred.length:index;};
    return entries.sort((a,b)=>rank(a.id)-rank(b.id));
  }
  function toolsRound() {
    if(toolsReadFlight)return toolsReadFlight;
    const round=readTools();toolsReadFlight=round;
    const clear=()=>{if(toolsReadFlight===round)toolsReadFlight=null;};
    round.then(clear,clear);
    return round;
  }
  // Installation is isolated from existing tools; activating defaults or restarting services requires a separate coordinator.
  const jobs=new Jobs(store, async plan=>{
    // The injected executor must enforce an independent identity and resource boundary.
    if (typeof overrides.installExecutor !== 'function') throw Object.assign(new Error('Installer executor not configured'),{code:'E_EXECUTOR_UNAVAILABLE'});
    if (process.platform !== 'win32' && process.getuid?.() === 0) throw Object.assign(new Error('Root installation is prohibited'),{code:'E_ROOT_INSTALL'});
    const result=await overrides.installExecutor({plan,installRoot,registry});
    if(result?.status!=='installed_not_authorized'||result?.version!==plan.version) throw Object.assign(new Error('Installer result invalid'),{code:'E_EXECUTOR_OUTPUT'});
    profileBusy=true;try{await modelServices.reconcile(null,plan.toolId);}finally{profileBusy=false;}
    return {toolId:plan.toolId,version:plan.version,installed:true,activation:'not_configured',versionVerified:result?.status==='installed_not_authorized' && result?.version===plan.version};
  });
  const handle=async(req,res,ingress)=>{
    try {
      const url=new URL(req.url,'http://localhost'); const pathname=url.pathname;
      const expected=new URL(ingress==='private'?browserOrigin:mobileOrigin);
      const publicGitCallback=ingress==='private'&&req.method==='GET'&&/^\/console\/api\/v1\/git\/callback\/(github|gitcode)$/.test(pathname)&&req.headers.host===new URL(mobileOrigin).host;
      if((ingress==='mobile'||config.browserOrigin) && req.headers.host!==expected.host&&!publicGitCallback)return fail(res,403,'E_INGRESS');
      if(ingress==='mobile' && (req.headers['x-node-session']||req.headers.cookie))return fail(res,403,'E_INGRESS');
      if(ingress==='private' && (pathname===BASE||pathname.startsWith(BASE+'/')) && !/^\/console\/api\/v1\/git\/callback\/(github|gitcode)$/.test(pathname)) {
        if(req.headers.origin && req.headers.origin!==browserOrigin)return fail(res,403,'E_ORIGIN');
        if(req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')return fail(res,403,'E_ORIGIN');
      }
      if(!pathname.startsWith(BASE+'/') && pathname!==BASE) {
        if(ingress==='mobile' && req.method==='GET' && pathname==='/console/') {
          const target=browserOrigin+'/console/';
          res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"});
          return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>管理入口已迁移</title><body><h1>工作室管理入口已迁移</h1><p>请在浏览器打开私有管理入口。</p><p><a href="${target}">${target}</a></p></body></html>`);
        }
        if(ingress==='mobile')return fail(res,404,'E_NOT_FOUND');
        if(req.method==='GET' && (pathname==='/console/' || /^\/console\/[a-zA-Z0-9._-]+$/.test(pathname))) {
          const file=pathname==='/console/'?'index.html':pathname.slice('/console/'.length); const full=path.join(__dirname,'..','web',file);
          try {const data=fs.readFileSync(full); const type=file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'application/octet-stream';res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",...(file==='index.html'?{'Set-Cookie':auth.clearCookies()}:{})});return res.end(data);}catch {return fail(res,404,'E_NOT_FOUND');}
        } return fail(res,404,'E_NOT_FOUND');
      }
      const route=pathname.slice(BASE.length); const write=!['GET','HEAD'].includes(req.method);
      const gitCallback=/^\/git\/callback\/(github|gitcode)$/.exec(route);
      if(gitCallback && ingress==='private' && req.method==='GET') {
        const state=url.searchParams.get('state');
        const pending=url.searchParams.getAll('state').length===1?gitAccounts.callbackRequest(gitCallback[1],state):null;
        if(!pending)return fail(res,400,'E_GIT_CALLBACK','授权请求无效或已使用，请回到工作室重新连接。');
        let success=false;
        try {await gitAccounts.callback(gitCallback[1],{state,code:url.searchParams.get('code'),error:url.searchParams.get('error')});success=true;}
        catch {}
        const page=gitAuthReturn(pending,{success});res.writeHead(200,page.headers);return res.end(page.body);
      }
      const sourceRoute=/^\/packages\/source\/([a-f0-9]{64})\/content$/.exec(route);
      if(sourceRoute){if(sourceDownloads)return sourceDownloads(req,res,sourceRoute[1]);return fail(res,404,'E_NOT_FOUND');}
      const packageRoute=/^\/packages\/([a-f0-9]{64})\/content$/.exec(route);
      if(packageRoute){if(packageDownloads)return packageDownloads(req,res,packageRoute[1]);return fail(res,404,'E_NOT_FOUND');}
      if(ingress==='mobile' && !mobileRouteAllowed(route,req.method))return fail(res,404,'E_NOT_FOUND');
      if(route==='/mcp')return await mcp(req,res);
      if(route==='/authentication' && req.method==='GET')return send(res,200,{loginMethod:auth.loginMethod(),mustChangePassword:auth.mustChangePassword()});
      if(route==='/session' && req.method==='POST') {if(!auth.sameOrigin(req))return fail(res,403,'E_ORIGIN'); const v=await body(req), s=auth.login(v.password ?? v.token,req.socket.remoteAddress);return s?send(res,200,{authenticated:true,...s,...guideState()}):fail(res,401,'E_AUTH');}
      if(route==='/session' && req.method==='GET') {const session=auth.session(req);if(session)return send(res,200,{authenticated:true,csrf:session.csrf,mustChangePassword:auth.mustChangePassword(),...guideState()});return auth.authorize(req)?fail(res,403,'E_SCOPE'):fail(res,401,'E_AUTH');}
      if(route==='/session' && req.method==='DELETE') {const session=auth.session(req);if(!session||!auth.sameOrigin(req)||req.headers['x-csrf-token']!==session.csrf)return fail(res,401,'E_AUTH');auth.logout(req);return send(res,200,{authenticated:false},{'Set-Cookie':auth.clearCookies()});}
      if(route==='/password' && req.method==='POST') {const v=await body(req), session=auth.changePassword(req,v.newPassword,v.currentPassword);return send(res,200,{authenticated:true,...session,...guideState()});}
      if(auth.mustChangePassword())return fail(res,403,'E_PASSWORD_CHANGE_REQUIRED','请先修改初始管理密码。');
      if(route==='/device-requests' && req.method==='POST') return send(res,201,devices.create(await body(req),req.socket.remoteAddress));
      if(route==='/device-requests/claim' && req.method==='POST') return send(res,200,devices.claim(await body(req),req.socket.remoteAddress));
      if(route==='/device-requests/relay-claim' && req.method==='POST') return send(res,200,await devices.relayClaim(await body(req),req.socket.remoteAddress));
      if(route==='/onboarding/descriptor' && req.method==='GET') {
        const value=onboarding.connection(config,store.data.nodeId);
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':value.bytes.length,
          'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        return res.end(value.bytes);
      }
      const scope=write?'manage':'read', principal=auth.authorize(req,write,scope,ingress==='private');
      if(!principal)return fail(res,401,'E_AUTH','请重新登录或检查管理授权。');
      if(principal==='grant'&&typeof overrides.deviceAccessExecutor==='function'){const grant=auth.deviceGrant(req);if(grant?.deviceRequestId){const record=store.data.deviceRequests.find(r=>r.requestId===grant.deviceRequestId);if(!record)return fail(res,401,'E_AUTH');try{await overrides.deviceAccessExecutor({clientDeviceId:record.clientDeviceId||'legacy'});}catch{return fail(res,401,'E_AUTH_REVOKED');}}}
      if(route==='/onboarding/guide' && ['GET','PUT'].includes(req.method)) {
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_SCOPE');
        const input=req.method==='PUT'?await body(req):null;
        if(req.method==='PUT'&&(!input||!Object.hasOwn(input,'step')||
          ![null,...onboarding.guideOrder].includes(input.step)||Object.keys(input).some(k=>!['step','skipPush'].includes(k))||
          (Object.hasOwn(input,'skipPush')&&(input.skipPush!==true||input.step!=='first-app'))))return fail(res,400,'E_GUIDE_STEP');
        const progress=await onboarding.guideProgress({config,store,overrides,isProfileBusy:()=>profileBusy});
        if(req.method==='GET')return send(res,200,progress);
        const {step,skipPush}=input;
        const push=progress.steps.find(s=>s.id==='push');
        const skip=skipPush&&progress.guideStep==='push'&&push.allowed;
        const allowed=step===null?progress.complete:progress.steps.find(s=>s.id===step).allowed;
        if(!allowed&&!skip)return fail(res,409,'E_GUIDE_STEP_LOCKED','请先完成前面的必填步骤。');
        const previous=store.data.guideStep,oldSkip=store.data.guidePushSkipped;
        store.data.guideStep=step;
        if(skip&&push.state!=='done')store.data.guidePushSkipped=true;
        try {store.save();} catch(error){store.data.guideStep=previous;store.data.guidePushSkipped=oldSkip;throw error;}
        return send(res,200,guideState());
      }
      if(route==='/mcp/clients'||/^\/mcp\/clients\/[a-f0-9-]{36}$/.test(route)){
        if(principal!=='owner')return fail(res,403,'E_SCOPE');
        const endpoint=browserOrigin+BASE+'/mcp';
        if(route==='/mcp/clients'&&req.method==='GET')return send(res,200,{endpoint,protocolVersion:PROTOCOL,clients:mcpAccess.list(),audit:mcpAccess.data.audit.slice().reverse()});
        if(route==='/mcp/clients'&&req.method==='POST'){
          const result=mcpAccess.create(await body(req));return send(res,201,{...result,endpoint,config:{mcpServers:{hespercraft:{type:'http',url:endpoint,headers:{Authorization:'Bearer '+result.token}}}}});
        }
        if(req.method==='DELETE'&&route!=='/mcp/clients')return send(res,200,mcpAccess.revoke(route.slice('/mcp/clients/'.length)));
        return fail(res,405,'E_METHOD');
      }
      if(route.startsWith('/git/')) {
        if(typeof overrides.gitIdentityExecutor!=='function')return fail(res,503,'E_GIT_IDENTITY');
        const ownerId=(await overrides.gitIdentityExecutor())?.ownerId;
        if(typeof ownerId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(ownerId))return fail(res,503,'E_GIT_IDENTITY');
        if(route==='/git/status'&&req.method==='GET'){const status=gitAccounts.status(ownerId);if(ingress==='mobile'&&url.searchParams.get('includeGitee')!=='1')status.providers=status.providers.filter(p=>p.platform!=='gitee');return send(res,200,{...status,callbackOrigin:mobileOrigin});}
        const tokenAccount=/^\/git\/accounts\/(gitcode|github|gitee)\/token$/.exec(route);
        if(tokenAccount&&req.method==='POST'){if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_SCOPE');const input=await body(req);if(!input||Array.isArray(input)||!Object.hasOwn(input,'token')||Object.keys(input).some(key=>!['token','accountId'].includes(key)))return fail(res,400,'E_GIT_INPUT');return send(res,200,await gitAccounts.connectToken(tokenAccount[1],ownerId,input.token,{accountId:input.accountId}));}
        const permissionCheck=/^\/git\/accounts\/([0-9a-f-]{36})\/permissions\/check$/.exec(route);
        if(permissionCheck&&req.method==='POST'){if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_SCOPE');const input=await body(req);if(!input||Array.isArray(input)||Object.keys(input).length)return fail(res,400,'E_GIT_INPUT');return send(res,200,await gitAccounts.checkPermissions(ownerId,permissionCheck[1]));}
        const installations=/^\/git\/accounts\/([0-9a-f-]{36})\/installations$/.exec(route);
        if(installations&&req.method==='GET')return send(res,200,await gitAccounts.installations(ownerId,installations[1]));
        const configure=/^\/git\/config\/(github|gitcode)$/.exec(route);
        if(configure&&req.method==='PUT'){if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_SCOPE');return send(res,200,gitAccounts.configure(configure[1],await body(req),[mobileOrigin,browserOrigin]));}
        if(route==='/git/authorizations'&&req.method==='POST'){const input=await body(req);if(Object.keys(input).some(k=>!['platform','requestId','accountId','returnTo'].includes(k)))return fail(res,400,'E_GIT_INPUT');return send(res,201,gitAccounts.start({...input,ownerId}));}
        const request=/^\/git\/authorizations\/([A-Za-z0-9._:-]{1,128})$/.exec(route);
        if(request&&req.method==='DELETE')return send(res,200,gitAccounts.cancel(ownerId,request[1]));
        if(request&&req.method==='GET'){if(!auth.authorize(req,false,'manage',ingress==='private'))return fail(res,403,'E_SCOPE');return send(res,200,gitAccounts.query(ownerId,request[1]));}
        const account=/^\/git\/accounts\/([0-9a-f-]{36})$/.exec(route);
        if(account&&req.method==='DELETE')return send(res,200,gitAccounts.unlink(ownerId,account[1]));
        return fail(res,404,'E_NOT_FOUND');
      }
      if(route.startsWith('/factory/')) {
        if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(req.method!=='GET')return fail(res,405,'E_METHOD');
        if(typeof overrides.consoleExecutor!=='function')return fail(res,503,'E_CONSOLE_UNAVAILABLE','工作室业务读取服务尚未配置。');
        const paths={'/factory/summary':'summary','/factory/applications':'applications','/factory/sessions':'sessions','/factory/tasks':'tasks','/factory/service-logs':'service-logs'};
        const match=route.match(/^\/factory\/(applications|sessions|tasks)\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})(\/logs)?$/);
        const input={kind:paths[route]};
        if(match){input.kind=match[3]&&match[1]==='tasks'?'task-log':({applications:'application',sessions:'session',tasks:'task'})[match[1]];input.id=match[2];if(match[3]&&match[1]!=='tasks')return fail(res,404,'E_NOT_FOUND');}
        if(!input.kind)return fail(res,404,'E_NOT_FOUND');
        const numbers=new Set(['page','pageSize','offset','textLimit','beforeSeq','eventSeq']);
        const strings=new Set(['query','state','taskKind','appId','sessionId','service','level','from','to','field','ownerId','deviceId','archived','toolId','deleted']);
        for(const [key,value] of url.searchParams){if(Object.hasOwn(input,key)||(!numbers.has(key)&&!strings.has(key)))return fail(res,400,'E_CONSOLE_INPUT');if(numbers.has(key)){if(!/^\d{1,7}$/.test(value))return fail(res,400,'E_CONSOLE_INPUT');input[key]=Number(value);}else input[key]=value;}
        try{return send(res,200,await overrides.consoleExecutor(input));}catch(e){e.status=({E_CONSOLE_NOT_FOUND:404,E_CONSOLE_SCOPE:409,E_CONSOLE_DATA:503,E_CONSOLE_LOGS:503,E_CONSOLE_PAGE_SIZE:413})[e.code]||e.status;throw e;}
      }
      if(route==='/onboarding' && req.method==='GET') return send(res,200,await onboarding.summary({config,store,overrides,isProfileBusy:()=>profileBusy}));
      if(route==='/onboarding/phone-install' || route==='/onboarding/phone-install/invitation') {
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_SCOPE');
        const invite=route.endsWith('/invitation');
        if(req.method!=='POST'&&(invite||req.method!=='GET'))return fail(res,405,'E_METHOD');
        if(req.method==='POST'){
          const input=await body(req);
          if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).length)return fail(res,400,'E_PHONE_INPUT');
        }
        if(!overrides.phoneInstallExecutor)return send(res,200,{state:'unavailable'});
        const {descriptor}=onboarding.connection(config,store.data.nodeId);
        const result=await overrides.phoneInstallExecutor(invite?'issue':req.method==='GET'?'status':'start',{descriptor});
        const states=['available','preparing','signing','network','tools','conflict','service','failed','ready','scanned','installed'];
        if(states.includes(result?.state))return send(res,200,{state:result.state,...(result.state==='failed'&&
          ['E_PHONE_VPN_PACKAGES','E_PHONE_VPN_SETUP','E_PHONE_PREPARE'].includes(result.code)?{code:result.code}:{})});
        if(invite&&result?.state==='issued'&&Number.isSafeInteger(result.expiresAt)&&result.expiresAt>Date.now()/1000){
          const url=new URL(result.url);
          if(url.origin===new URL(descriptor.apiBase).origin&&url.pathname==='/first-connect/'&&
              !url.username&&!url.password&&!url.search&&/^#token=[A-Za-z0-9_-]{43}$/.test(url.hash))
            return send(res,200,{state:'issued',url:url.href,expiresAt:result.expiresAt});
        }
        return fail(res,503,'E_PHONE_SETUP');
      }
      if(route==='/onboarding/connection' && req.method==='GET') {
        if(principal!=='owner')return fail(res,403,'E_SCOPE');
        const {bytes,...value}=onboarding.connection(config,store.data.nodeId);return send(res,200,value);
      }
      if(route.startsWith('/push/')) {
        if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(typeof overrides.pushExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        if(route==='/push/status' && req.method==='GET')return send(res,200,pushStatus(await overrides.pushExecutor('status',{})));
        const match=route.match(/^\/push\/authorization\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
        if(match && req.method==='GET')return send(res,200,{authorization:pushAuthorization((await overrides.pushExecutor('poll',{id:match[1]}))?.authorization)});
        if((route==='/push/authorization'||route==='/push/configure') && req.method==='POST') {
          const input=await body(req);if(Object.keys(input).length)return fail(res,400,'E_PUSH_INPUT');
          if(pushBusy)return fail(res,409,'E_PUSH_BUSY');pushBusy=true;
          try {
            if(route==='/push/authorization')return send(res,200,{authorization:pushAuthorization((await overrides.pushExecutor('start',{}))?.authorization)});
            return send(res,200,pushStatus(await overrides.pushExecutor('configure',{})));
          } finally {pushBusy=false;}
        }
      }
      if(route==='/signing/agc' && req.method==='GET') {
        const webUrl=browserOrigin+'/console/#overview';
        const {allowDeviceRegistration,...status}=await onboarding.readSigningStatus(overrides.agcExecutor);
        return send(res,200,{...status,webUrl,...(principal==='owner'&&allowDeviceRegistration!==undefined?{allowDeviceRegistration}:{})});
      }
      if(route==='/signing/agc' && req.method==='PUT') {
        if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(agcChecking||agcSaving)return fail(res,409,'E_AGC_BUSY');
        if(typeof overrides.agcExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        const input=await body(req);
        const selecting=Object.keys(input).length===1&&typeof input.projectId==='string';
        const selectingDevice=Object.keys(input).length===1&&typeof input.allowDeviceRegistration==='boolean';
        if(!selecting&&!selectingDevice&&(input.version!==1||typeof input.clientId!=='string'||typeof input.clientSecret!=='string'||typeof input.projectId!=='string'||Object.keys(input).some(key=>!['version','clientId','clientSecret','projectId','allowDeviceRegistration'].includes(key))))return fail(res,400,'E_AGC_CONFIG');
        agcSaving=true;
        try {
          const result=await overrides.agcExecutor('save',{config:input});
          store.audit('agc.config.saved',{projectSelected:result?.projectSelected===true});store.save();
          return send(res,200,{configured:true,state:'configured_unchecked',projectSelected:result?.projectSelected===true,allowDeviceRegistration:result?.allowDeviceRegistration===true});
        } finally {agcSaving=false;}
      }
      if(route==='/signing/agc/check' && req.method==='POST') {
        if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        const input=await body(req);if(Object.keys(input).length)return fail(res,400,'E_AGC_CHECK_INPUT');
        if(typeof overrides.agcExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        if(agcChecking||agcSaving)return fail(res,409,'E_AGC_BUSY');
        agcChecking=true;
        try{const result=await overrides.agcExecutor('check',{});
          if(!result||!['ready','selection_required'].includes(result.status)||!Array.isArray(result.projects)||result.projects.length>100||result.projects.some(p=>typeof p?.projectId!=='string'||p.projectId.length>256||typeof p.name!=='string'||p.name.length>256))return fail(res,502,'E_EXECUTOR_OUTPUT');
          const projects=result.projects.map(p=>({projectId:p.projectId,name:p.name}));
          store.audit('agc.config.checked',{status:result.status,projectCount:projects.length});store.save();
          return send(res,200,{status:result.status,projects});
        }finally{agcChecking=false;}
      }
      if(route==='/signing/status' && req.method==='GET') {
        if(typeof overrides.signingExecutor!=='function')return send(res,200,{cliInstalled:false,account:'unknown',next:'请先安装并配置官方签名 CLI。'});
        return send(res,200,await overrides.signingExecutor('account',{}));
      }
      if(route==='/signing/authorization' && req.method==='POST') {
        if(profileBusy||jobs.active)return fail(res,409,'E_NODE_BUSY');
        const input=await body(req);if(Object.keys(input).length)return fail(res,400,'E_SIGNING_AUTH_INPUT');
        return send(res,202,{authorization:await signingAuthorizations.start()});
      }
      if(/^\/signing\/authorization\/[0-9a-f-]{36}(?:\/callback)?$/.test(route)) {
        if(!auth.authorize(req,write,'manage',ingress==='private'))return fail(res,403,'E_SCOPE');
        const id=route.split('/')[3];
        if(req.method==='POST'&&route.endsWith('/callback'))return send(res,200,{authorization:await signingAuthorizations.callback(id,await body(req))});
        if(!route.endsWith('/callback')&&['GET','DELETE'].includes(req.method))return send(res,200,{authorization:req.method==='GET'?await signingAuthorizations.status(id):await signingAuthorizations.cancel(id)});
      }
      if(route==='/device-requests' && req.method==='GET') {if(principal!=='owner')return fail(res,403,'E_SCOPE');return send(res,200,{requests:devices.list()});}
      if(/^\/device-requests\/[0-9a-f-]{36}\/approve$/.test(route) && req.method==='POST') {if(principal!=='owner')return fail(res,403,'E_SCOPE');return send(res,200,{request:devices.approve(route.split('/')[2])});}
      if(route==='/grants' && req.method==='GET') {if(principal!=='owner')return fail(res,403,'E_SCOPE');return send(res,200,{grants:store.data.grants.map(({hash,...g})=>g)});}
      if(/^\/tools\/codearts\/(check|test)$/.test(route)&&req.method==='POST'){
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(codeartsBusy||profileBusy||jobs.active||authorizations.busy())return fail(res,409,'E_NODE_BUSY');
        if(typeof overrides.codeartsExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        const v=await body(req),operation=route.endsWith('/test')?'test':'check';if(Object.keys(v).some(k=>!(operation==='test'?['model','serviceId','confirmUsage']:[]).includes(k)))return fail(res,400,'E_CONFIGURATION');if(codeartsBusy||profileBusy||jobs.active||authorizations.busy())return fail(res,409,'E_NODE_BUSY');
        if(operation==='test'&&(v.confirmUsage!==true||typeof v.model!=='string'))return fail(res,400,'E_CONFIRM_USAGE');
        const config=localCodeArtsConfig();if(!config)return fail(res,409,'E_CODEARTS_CREDENTIALS');
        if(v.serviceId!==undefined&&(typeof v.serviceId!=='string'||!/^[0-9a-f-]{36}$/.test(v.serviceId)))return fail(res,400,'E_CONFIGURATION');
        const service=v.serviceId?store.data.modelServices.find(s=>s.id===v.serviceId):null;if(v.serviceId&&(!service||!['openai_compatible','anthropic'].includes(service.protocol)||!service.models.includes(v.model)))return fail(res,400,'E_CODEARTS_MODEL');
        if(operation==='test'&&!v.serviceId&&!config.validation?.models?.includes(v.model))return fail(res,409,'E_CODEARTS_MODEL','请先验证凭据并读取可用模型。');
        store.data.toolConfigurations??={};store.data.toolConfigurations.codearts=config;
        codeartsBusy=true;try{const result=await overrides.codeartsExecutor(operation,operation==='test'?{model:v.model,...(v.serviceId?{serviceId:v.serviceId}:{})}:{});
          if(operation==='check'){if(!Array.isArray(result.models)||!result.models.length||result.models.length>64||result.models.some(m=>typeof m!=='string'||!/^huaweicloud-maas\/[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(m)))throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});config.validation={state:'verified',models:result.models,accountVerified:false,checkedAt:new Date().toISOString()};}
          else {if(result.ready!==true||result.authorized!==true||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(result.version||'')||result.model!==v.model||(result.serviceId||null)!==(v.serviceId||null))throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});config.test={state:'verified',model:v.model,version:result.version,...(v.serviceId?{serviceId:v.serviceId,serviceRevision:service.revision}:{}),authorized:true,ready:true,checkedAt:new Date().toISOString()};}
          store.save();if(operation==='check')await registerCodeArtsOfficial();return send(res,200,operation==='check'?{validation:config.validation}:{test:config.test});
        }catch(e){const value={state:'failed',...(operation==='test'?{model:v.model,...(v.serviceId?{serviceId:v.serviceId,serviceRevision:service.revision}:{})}:{}),code:/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_CODEARTS_CHECK',checkedAt:new Date().toISOString()};config[operation==='check'?'validation':'test']=value;store.save();return send(res,200,operation==='check'?{validation:value}:{test:value});}finally{codeartsBusy=false;}
      }
      if(route==='/model-services/discover'&&req.method==='POST'){
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(discoveryBusy)return fail(res,409,'E_MODEL_DISCOVERY_BUSY','已有模型扫描进行中，请稍候。');discoveryBusy=true;
        try{return send(res,200,await modelServices.discover(await body(req)));}finally{discoveryBusy=false;}
      }
      if(route==='/model-services'||/^\/model-services\/[0-9a-f-]{36}(?:\/check)?$/.test(route)){
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(req.method==='GET'&&route==='/model-services')return send(res,200,modelServices.list());
        if(!['POST','PUT','DELETE'].includes(req.method))return fail(res,405,'E_METHOD');
        if(codeartsBusy||profileBusy||jobs.active||authorizations.busy()||store.data.jobs.some(j=>j.state==='queued'))return fail(res,409,'E_NODE_BUSY');
        const parts=route.split('/');profileBusy=true;
        try{
          if(req.method==='POST'&&parts[3]==='check')return send(res,200,await modelServices.check(parts[2]));
          if(req.method==='POST'&&parts.length===2)return send(res,201,await modelServices.save(null,await body(req)));
          if(req.method==='PUT'&&parts.length===3)return send(res,200,await modelServices.save(parts[2],await body(req)));
          if(req.method==='DELETE'&&parts.length===3)return send(res,200,modelServices.remove(parts[2]));
          return fail(res,405,'E_METHOD');
        }finally{profileBusy=false;}
      }
      if(/^\/tools\/(codebuddy|qwen|gemini|codex)\/existing-account$/.test(route) && req.method==='POST'){
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(profileBusy||jobs.active||authorizations.busy())return fail(res,409,'E_NODE_BUSY');
        if(typeof overrides.profilePrepareExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        const toolId=route.split('/')[2], id='account-'+toolId;
        const existing=store.data.profiles.find(p=>p.id===id);
        if(existing&&(existing.toolId!==toolId||existing.credentialsRef||existing.endpoint))return fail(res,409,'E_PROFILE');
        if(!existing&&store.data.profiles.length>=128)return fail(res,429,'E_PROFILE_LIMIT');
        const profile=existing||{id,toolId,model:'default',credentialsRef:null};
        profileBusy=true;
        try {
          const prepared=await overrides.profilePrepareExecutor({profile});
          if(prepared?.profileId!==id||prepared.toolId!==toolId||prepared.model!==profile.model||prepared.active!==false||!/^[a-f0-9]{64}$/.test(prepared.snapshotSha256||''))return fail(res,502,'E_EXECUTOR_OUTPUT');
          if(!existing){store.data.profiles.push(profile);store.audit('profile.saved',{profileId:id});store.save();}
          return send(res,200,{profile});
        }finally{profileBusy=false;}
      }
      if(/^\/tools\/[a-z0-9_-]+\/configuration$/.test(route) && req.method==='POST'){
        if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        if(codeartsBusy||profileBusy||jobs.active||authorizations.busy())return fail(res,409,'E_NODE_BUSY');
        const toolId=route.split('/')[2];if(!supportedAgentTools.includes(toolId)&&toolId!=='codearts')return fail(res,400,'E_CONFIGURATION_ADAPTER_UNAVAILABLE','此工具当前需按 Web 中的官方指引配置。');
        const v=await body(req);if(Object.keys(v).some(k=>!['model','baseUrl','apiKey','ak','sk'].includes(k)))return fail(res,400,'E_CONFIGURATION');
        if(toolId==='codearts'){
          if(v.model!==undefined||v.baseUrl!==undefined||v.apiKey!==undefined||typeof v.ak!=='string'||typeof v.sk!=='string'||
            !v.ak||!v.sk||Buffer.byteLength(v.ak)>512||Buffer.byteLength(v.sk)>8192||/[\r\n\0]/.test(v.ak+v.sk))
            return fail(res,400,'E_CODEARTS_CREDENTIALS','码道需分别填写 AK 和 SK；不接受 API Key 或自定义端点。');
          if(codeartsBusy)return fail(res,409,'E_NODE_BUSY');const id='provider-codearts';
          writePrivate(path.join(config.stateDir,'secrets',id),JSON.stringify({ak:v.ak,sk:v.sk}));
          store.data.toolConfigurations??={};store.data.toolConfigurations.codearts={credentialsRef:id,updatedAt:new Date().toISOString()};if(store.data.profileChecks)delete store.data.profileChecks[id];
          store.audit('configuration.saved',{toolId});store.save();
          if(typeof overrides.codeartsExecutor==='function'){codeartsBusy=true;try{const result=await overrides.codeartsExecutor('check',{});if(!Array.isArray(result.models)||!result.models.length||result.models.length>64||result.models.some(m=>typeof m!=='string'||!/^huaweicloud-maas\/[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(m)))throw Object.assign(Error(),{code:'E_CODEARTS_MODELS'});store.data.toolConfigurations.codearts.validation={state:'verified',models:result.models,accountVerified:false,checkedAt:new Date().toISOString()};}catch(e){store.data.toolConfigurations.codearts.validation={state:'failed',code:/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_CODEARTS_CHECK',checkedAt:new Date().toISOString()};}finally{codeartsBusy=false;store.save();}}
          await registerCodeArtsOfficial();await modelServices.reconcile(null,'codearts');return send(res,200,{configured:true,active:false,validation:store.data.toolConfigurations.codearts.validation||null,
            next:'码道凭据已保存，请查看下方验证结果并测试模型调用。'});
        }
        if(typeof v.model!=='string'||!/^[-A-Za-z0-9._/:]{1,120}$/.test(v.model))return fail(res,400,'E_CONFIGURATION');
        if(v.ak!==undefined||v.sk!==undefined)return fail(res,400,'E_CONFIGURATION');
        if(toolId==='deepseek_harness' && (v.model.toLowerCase()==='default'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(v.model)||typeof v.baseUrl!=='string'||!v.baseUrl))return fail(res,400,'E_CONFIGURATION','请明确填写模型名和 HTTPS Base URL。');
        let endpoint;try{if(v.baseUrl){const u=new URL(v.baseUrl);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.href.length>500||(u.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error();endpoint=u.href;}}catch{return fail(res,400,'E_MODEL_ENDPOINT','请输入 HTTPS 模型服务地址，或工作室本机 HTTP 地址。');}
        if(toolId==='deepseek_harness'&&(!endpoint||new URL(endpoint).protocol!=='https:'))return fail(res,400,'E_MODEL_ENDPOINT','DSH 必须使用 HTTPS 模型服务地址。');
        if(endpoint&&!['codebuddy','qwen','deepseek_harness'].includes(toolId))return fail(res,400,'E_MODEL_ENDPOINT','该 CLI 的自定义端点尚未完成受控接入，请留空。');
        const id='provider-'+toolId,secretFile=path.join(config.stateDir,'secrets',id);
        if(v.apiKey!==undefined&&(typeof v.apiKey!=='string'||!v.apiKey||Buffer.byteLength(v.apiKey)>8192||/[\r\n\0]/.test(v.apiKey)))return fail(res,400,'E_SECRET');
        if(v.apiKey===undefined&&!fs.existsSync(secretFile))return fail(res,400,'E_CREDENTIALS_REQUIRED','请填写模型服务需要的 API Key。');
        if(v.apiKey!==undefined)writePrivate(secretFile,v.apiKey);
        const profile={id,toolId,model:v.model,credentialsRef:id,...(endpoint?{endpoint}:{})};
        store.data.profiles=store.data.profiles.filter(p=>p.id!==id);store.data.profiles.push(profile);store.audit('configuration.saved',{toolId});store.save();
        if(typeof overrides.profilePrepareExecutor!=='function')return send(res,200,{configured:true,active:false,profileId:id,next:'配置已保存，工作室执行器仍需安装配置。'});
        profileBusy=true;try{const result=await overrides.profilePrepareExecutor({profile});if(result.active!==false||result.profileId!==id||result.model!==profile.model||result.toolId!==toolId||!/^[0-9a-f]{64}$/.test(result.snapshotSha256||''))throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});return send(res,200,{configured:true,active:false,profileId:id,ready:false,next:toolCapabilities(toolId).factory?'配置已保存，请测试模型连接，通过后可设为当前。':'配置已保存，可测试模型连接；此工具尚未接入工厂助手。'});}finally{profileBusy=false;}
      }
      if(/^\/tools\/[a-z0-9_-]+\/authorization$/.test(route) && req.method==='POST') {
        if(profileBusy||jobs.active)return fail(res,409,'E_NODE_BUSY');
        await body(req);const toolId=route.split('/')[2],setup=await readSetup();
        if(setup.activeToolId===toolId&&setup.authorization==='authorized')return fail(res,409,'E_AI_ALREADY_AUTHORIZED','该工具已授权，无需重新登录，请刷新状态。');
        return send(res,202,{authorization:authorizations.start(toolId)});
      }
      if(/^\/authorizations\/[0-9a-f-]{36}$/.test(route) && ['GET','DELETE'].includes(req.method)) {
        if(!auth.authorize(req,write,'manage',ingress==='private'))return fail(res,403,'E_SCOPE');
        const id=route.split('/')[2];const value=req.method==='GET'?await authorizations.status(id):await authorizations.cancel(id);
        if(req.method==='GET'&&value.state==='authorized'&&!value.profileId&&!profileBusy&&!jobs.active&&typeof overrides.profileExecutor==='function'){
          profileBusy=true;try{
            const profile={id:'account-'+value.toolId,toolId:value.toolId,model:'default',credentialsRef:null};
            const result=await overrides.profileExecutor({profile});
            if(result.active!==true||result.profileId!==profile.id||result.toolId!==profile.toolId||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(result.version||'')||!/^[0-9a-f]{64}$/.test(result.snapshotSha256||''))throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});
            store.data.profiles=store.data.profiles.filter(p=>p.id!==profile.id);store.data.profiles.push(profile);
            store.data.activeProfile={...profile,version:result.version,snapshotSha256:result.snapshotSha256};authorizations.find(id).profileId=profile.id;store.save();value.profileId=profile.id;
          }finally{profileBusy=false;}
        }
        return send(res,200,{authorization:value});
      }
      if(route==='/health' && req.method==='GET') return send(res,200,{status:'ok',checkedAt:new Date().toISOString(),scope:'control-plane-only'});
      if(route==='/capabilities' && req.method==='GET') return send(res,200,{apiVersion:1,hostReuse:principal==='owner'&&ingress==='private'&&typeof overrides.hostReuseExecutor==='function',toolPlanning:true,toolInstallation:typeof overrides.installExecutor==='function',profiles:true,modelServices:principal==='owner'&&ingress==='private',secretWrite:principal==='owner',providerConfiguration:principal==='owner',officialAccountAuthorization:typeof overrides.authorizationExecutor==='function',serviceControl:false,agentIntegration:false,deviceManagement:false});
      if(route==='/setup' && req.method==='GET') return send(res,200,await readSetup());
      if(route==='/status' && req.method==='GET') {
        const summary={checkedAt:new Date().toISOString(),controlPlane:'running',foreman:'unknown',relay:'unknown',device:'unknown',activeJob:store.data.jobs.find(j=>j.state==='running')?.id||null};
        if(typeof overrides.statusExecutor==='function') {try {const v=await overrides.statusExecutor();const state=x=>['active','inactive','failed','unknown'].includes(x?.state)?x.state:'unknown';summary.foreman=state(v?.services?.foreman);summary.relay=state(v?.services?.relay);summary.device=['unknown','verified'].includes(v?.device?.status)?v.device.status:'unknown';summary.executionMode=v?.executionMode==='cloud'?'cloud':'unknown';summary.aiStatus=['not_configured','configured','ready','unavailable'].includes(v?.ai?.status)?v.ai.status:'unavailable';if(typeof v?.build?.configured==='boolean')summary.buildConfigured=v.build.configured;if(typeof v?.signing?.configured==='boolean')summary.signingConfigured=v.signing.configured;}catch {summary.nodeStatus='unavailable';}}
        return send(res,200,summary);
      }
      if(route==='/tools' && req.method==='GET') {
        return send(res,200,{tools:await toolsRound()});
      }
      if(/^\/tools\/[a-z0-9_-]+\/installation-guide$/.test(route) && req.method==='GET') {
        if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        const id=route.split('/')[2],catalog=await registry.listTools();
        const tool=catalog.find(item=>item.id===id);
        if(!tool)return fail(res,404,'E_TOOL');
        if(tool.supportTier==='not_compatible')return fail(res,409,'E_TOOL_NOT_COMPATIBLE');
        return send(res,200,createInstallationGuide({...tool,executionAdapter:toolCapabilities(id).factory}));
      }
      if(route==='/tools/reuse' && req.method==='POST') {
        if(principal!=='owner'||ingress!=='private')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');
        const input=await body(req);
        const tool=(await registry.listTools()).find(t=>t.id===input?.toolId);
        if(Object.keys(input||{}).length!==1||!tool?.installationPolicy?.hostReuse||tool.supportTier!=='installed_recipe')return fail(res,400,'E_TOOL');
        if(typeof overrides.hostReuseExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        if(profileBusy||codeartsBusy||jobs.active||authorizations.busy())return fail(res,409,'E_NODE_BUSY');
        profileBusy=true;
        try {
          const result=await overrides.hostReuseExecutor({toolId:tool.id});
          if(result?.toolId!==tool.id||result.status!=='installed_not_authorized'||!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(result.version||''))return fail(res,502,'E_EXECUTOR_OUTPUT');
          store.audit('tool.reused',{toolId:tool.id,version:result.version});store.save();
          await modelServices.reconcile(null,tool.id);
          return send(res,200,{toolId:tool.id,version:result.version});
        } finally { profileBusy=false; }
      }
      if(route==='/tools/plan' && req.method==='POST') {
        const v=await body(req);
        if(Object.keys(v).some(key=>!['toolId','version'].includes(key))||typeof v.toolId!=='string'||
          (v.version!==undefined && typeof v.version!=='string'))return fail(res,400,'E_TOOL');
        for(const [key,value] of plans)if(value.expires<=Date.now())plans.delete(key);
        if(plans.size+activePlans>=64||activePlans>=4)return fail(res,429,'E_PLAN_LIMIT');
        activePlans++;let plan;
        try {plan=typeof overrides.planExecutor==='function'
          ? await overrides.planExecutor({toolId:v.toolId,version:v.version})
          : await registry.planInstall({toolId:v.toolId,version:v.version},{trustedNodeBin:config.trustedNodeBin||path.dirname(process.execPath)});
        } finally {activePlans--;}
        if(typeof overrides.planExecutor==='function'){
          const catalog=await registry.listTools();const tool=catalog.find(item=>item.id===v.toolId);
          if(!tool||tool.supportTier!=='installed_recipe'||plan?.toolId!==v.toolId||
            (v.version!==undefined&&plan.version!==v.version)||
            !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/.test(plan.version||'')||
            plan.packageName!==tool.packageName||plan.executable!==tool.executable||
            !/^sha(?:256|512)-[A-Za-z0-9+/]+={0,2}$/.test(plan.integrity||'')||
            plan.platform!=='linux'||!['x64','arm64'].includes(plan.arch)||
            !Array.isArray(plan.sources)||plan.sources.some(source=>typeof source!=='string'||!source.startsWith('https://')))
            return fail(res,502,'E_EXECUTOR_OUTPUT');
        }
        const id=crypto.randomUUID();plans.set(id,{plan,expires:Date.now()+15*60000});
        return send(res,200,{planId:id,toolId:plan.toolId,version:plan.version,packageName:plan.packageName,
          executable:plan.executable,integrity:plan.integrity,sources:plan.sources,platform:plan.platform,
          arch:plan.arch,offline:plan.offline===true,expiresAt:new Date(Date.now()+15*60000).toISOString()});
      }
      if(route==='/tools/install' && req.method==='POST') {
        const v=await body(req),key=req.headers['idempotency-key'];
        const previous=typeof key==='string'?store.data.jobs.find(j=>j.key===key):null;
        if(previous?.planId){if(previous.planId!==v.planId)return fail(res,409,'E_IDEMPOTENCY_CONFLICT');return send(res,202,{job:publicJob(previous)});}
        if(profileBusy)return fail(res,409,'E_NODE_BUSY');const item=plans.get(v.planId);
        if(!item||item.expires<Date.now())return fail(res,400,'E_PLAN_EXPIRED','先查询已有作业；新安装需重新生成计划并明确发起。');
        const job=jobs.submit(key,item.plan,v.planId);return send(res,202,{job:publicJob(job)});
      }
      if(route==='/jobs' && req.method==='GET')return send(res,200,{jobs:store.data.jobs.slice(-100).reverse().map(publicJob)});
      if(/^\/jobs\/[0-9a-f-]{36}$/.test(route) && req.method==='GET') {const j=store.data.jobs.find(x=>x.id===route.slice(6));return j?send(res,200,{job:publicJob(j)}):fail(res,404,'E_NOT_FOUND');}
      if(route==='/profiles' && req.method==='GET') {const checks={...(store.data.profileChecks||{})};if(typeof overrides.aiChecksExecutor==='function')try{const result=await overrides.aiChecksExecutor();for(const p of store.data.profiles){const v=result.checks?.[p.id];if(v&&typeof v.ready==='boolean'&&[true,false,null].includes(v.authorized)&&typeof v.checkedAt==='string'&&Number.isFinite(Date.parse(v.checkedAt))&&v.toolId===p.toolId&&(v.credentialsRef||null)===(p.credentialsRef||null)&&(v.endpoint||null)===(p.endpoint||null)&&(!checks[p.id]||Date.parse(v.checkedAt)>=Date.parse(checks[p.id].checkedAt))){checks[p.id]={ready:v.ready,authorized:v.authorized,checkedAt:v.checkedAt,model:v.model,version:v.version,modelOptions:v.modelOptions,credentialsRef:v.credentialsRef||null,endpoint:v.endpoint||null,...(v.errorCode?{code:v.errorCode}:{}),snapshotSha256:v.snapshotSha256};}}}catch{}return send(res,200,{profiles:store.data.profiles,checks});}
      if(route==='/profiles' && req.method==='POST') {if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');if(profileBusy||authorizations.busy())return fail(res,409,'E_NODE_BUSY');const v=await body(req); if(store.data.modelServiceBindings[v.id])return fail(res,409,'E_MODEL_SERVICE_IN_USE','此配置由模型服务管理，请在 AI 工具中修改对应服务。'); if(!/^[A-Za-z0-9_-]{1,48}$/.test(v.id||'')||!/^[A-Za-z0-9_-]{1,48}$/.test(v.toolId||'')||typeof v.model!=='string'||v.model.length>120||!/^[-A-Za-z0-9._/:]+$/.test(v.model)|| (v.credentialsRef && !/^[A-Za-z0-9_-]{1,48}$/.test(v.credentialsRef)))return fail(res,400,'E_PROFILE'); if(store.data.profiles.length>=128 && !store.data.profiles.some(x=>x.id===v.id))return fail(res,429,'E_PROFILE_LIMIT'); const p={id:v.id,toolId:v.toolId,model:v.model,credentialsRef:v.credentialsRef||null};store.data.profiles=store.data.profiles.filter(x=>x.id!==p.id);store.data.profiles.push(p);store.audit('profile.saved',{profileId:p.id});store.save();if(typeof overrides.profilePrepareExecutor==='function'){profileBusy=true;try{await overrides.profilePrepareExecutor({profile:p});}catch{}finally{profileBusy=false;}}return send(res,200,{profile:p});}
      if(/^\/profiles\/[A-Za-z0-9_-]{1,48}\/activate$/.test(route) && req.method==='POST') {
        if(codeartsBusy||profileBusy||jobs.active||authorizations.busy()||store.data.jobs.some(j=>j.state==='queued'))return fail(res,409,'E_NODE_BUSY');
        const id=route.split('/')[2];let profile=store.data.profiles.find(x=>x.id===id);if(!profile)return fail(res,404,'E_NOT_FOUND');
        const selection=req.headers['content-length']&&Number(req.headers['content-length'])>0||req.headers['transfer-encoding']?await body(req):{};if(selection.model!==undefined){if(!profile.models?.includes(selection.model))return fail(res,400,'E_AI_MODEL','请选择此服务提供的模型。');profile={...profile,model:selection.model};}
        if(!toolCapabilities(profile.toolId).factory)return fail(res,409,'E_FACTORY_ADAPTER_UNAVAILABLE','此工具目前只能测试模型，尚未接入工厂助手；请选择已接入的工具。');
        if(typeof overrides.profileExecutor!=='function'||typeof overrides.probeExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        profileBusy=true;try {
          const probe=await overrides.probeExecutor({toolId:profile.toolId,installRoot,registry});
          if(probe?.status!=='installed_not_authorized'||typeof probe.version!=='string'||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(probe.version))return fail(res,409,'E_TOOL_NOT_INSTALLED');
          let result;try {result=await overrides.profileExecutor({profile:{...profile}});}catch(e){if(['E_EXECUTOR_TIMEOUT','E_EXECUTOR_OUTPUT'].includes(e.code)){store.data.activeProfile=null;store.audit('profile.activation_uncertain',{profileId:id});store.save();}throw e;}
          if(result?.active!==true||result.toolId!==profile.toolId||result.version!==probe.version||result.model!==profile.model||typeof result.ready!=='boolean'||typeof result.snapshotSha256!=='string'||!/^[0-9a-f]{64}$/.test(result.snapshotSha256)){store.data.activeProfile=null;store.save();return fail(res,502,'E_EXECUTOR_OUTPUT');}
          store.data.activeProfile={...profile,version:probe.version,snapshotSha256:result.snapshotSha256};store.audit('profile.activated',{profileId:id,toolId:profile.toolId,version:probe.version});store.save();return send(res,200,{activeProfileId:id,activeToolId:profile.toolId,toolVersion:probe.version,ready:result.ready});
        }finally{profileBusy=false;}
      }
      if(/^\/profiles\/[A-Za-z0-9_-]{1,48}\/test$/.test(route) && req.method==='POST') {
        const v=await body(req);if(v.confirmUsage!==true)return fail(res,400,'E_CONFIRM_USAGE','确认可能产生的用量后再发起测试。');
        const id=route.split('/')[2],active=store.data.activeProfile?.id===id?store.data.activeProfile:store.data.profiles.find(p=>p.id===id);if(!active)return fail(res,404,'E_NOT_FOUND');const model=v.model??active.model;if(typeof model!=='string'||!(active.models||[active.model]).includes(model))return fail(res,400,'E_PROFILE_MODEL');
        if(codeartsBusy||profileBusy||jobs.active||authorizations.busy()||store.data.jobs.some(j=>j.state==='queued'))return fail(res,409,'E_NODE_BUSY');if(typeof overrides.aiTestExecutor!=='function')return fail(res,503,'E_EXECUTOR_UNAVAILABLE');
        profileBusy=true;try{const result=await overrides.aiTestExecutor({profileId:id,...(v.model?{model}:{})});if(!result||![true,false,null].includes(result.authorized)||typeof result.ready!=='boolean'||(result.ready&&result.authorized!==true)||result.profileId!==active.id||result.toolId!==active.toolId||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(result.version||'')||!/^[0-9a-f]{64}$/.test(result.snapshotSha256||'')||active.version&&result.version!==active.version||result.model!==model||(result.endpoint||null)!==(active.endpoint||null)||(result.credentialsRef||null)!==(active.credentialsRef||null)||active.snapshotSha256&&result.snapshotSha256!==active.snapshotSha256||typeof result.checkedAt!=='string'||!Number.isFinite(Date.parse(result.checkedAt)))throw Object.assign(Error(),{code:'E_EXECUTOR_OUTPUT'});
          const safe={authorized:result.authorized,ready:result.ready,checkedAt:result.checkedAt};if(typeof result.code==='string'&&/^E_[A-Z0-9_]{1,60}$/.test(result.code))safe.code=result.code;store.data.profileChecks??={};store.data.profileChecks[id]={...safe,model,version:result.version,endpoint:active.endpoint||null,modelOptions:active.models||[active.model],credentialsRef:active.credentialsRef||null,snapshotSha256:result.snapshotSha256};store.audit('profile.tested',{profileId:id,ready:safe.ready});store.save();return send(res,200,safe);
        }catch(e){const safe={authorized:null,ready:false,code:/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_AI_TEST',checkedAt:new Date().toISOString()};store.data.profileChecks??={};let version=active.version;try{if(!version&&typeof overrides.probeExecutor==='function')version=(await overrides.probeExecutor({toolId:active.toolId,installRoot,registry}))?.version;}catch{}store.data.profileChecks[id]={...safe,model,version:version||null,endpoint:active.endpoint||null,modelOptions:active.models||[active.model],credentialsRef:active.credentialsRef||null};store.save();return send(res,200,safe);}finally{profileBusy=false;}
      }
      if(/^\/secrets\/[A-Za-z0-9_-]{1,48}$/.test(route) && req.method==='PUT') {if(principal!=='owner')return fail(res,403,'E_WEB_CONFIGURATION_ONLY');if(profileBusy||authorizations.busy())return fail(res,409,'E_NODE_BUSY');const v=await body(req);if(typeof v.value!=='string'||!v.value||Buffer.byteLength(v.value)>8192)return fail(res,400,'E_SECRET');const id=route.slice(9);writePrivate(path.join(config.stateDir,'secrets',id),v.value);store.audit('secret.saved',{secretRef:id});store.save();return send(res,200,{id,configured:true});}
      if(route==='/grants' && req.method==='POST') {if(principal!=='owner')return fail(res,403,'E_SCOPE');const v=await body(req);if(!Array.isArray(v.scopes)||!v.scopes.length||v.scopes.some(s=>!['read','manage'].includes(s))||!Number.isInteger(v.minutes)||v.minutes<1||v.minutes>60)return fail(res,400,'E_GRANT');return send(res,201,{grant:auth.issue([...new Set(v.scopes)],v.minutes)});}
      if(/^\/grants\/[0-9a-f-]{36}$/.test(route) && req.method==='DELETE') {if(principal!=='owner')return fail(res,403,'E_SCOPE');const grant=store.data.grants.find(g=>g.id===route.slice(8));if(!grant)return fail(res,404,'E_NOT_FOUND');grant.revoked=true;store.audit('grant.revoked',{grantId:grant.id});store.save();return send(res,200,{revoked:true});}
      return fail(res,404,'E_NOT_FOUND');
    } catch(e) {return fail(res,e.status||(e.code==='E_NODE_BUSY'?409:e.code==='E_EXECUTOR_UNAVAILABLE'?503:e.code==='E_EXECUTOR_TIMEOUT'?504:400), typeof e.code==='string' && /^[A-Z][A-Z0-9_]{1,54}$/.test(e.code)?(e.code.startsWith('E_')?e.code:'E_TOOL_'+e.code):'E_REQUEST',e.status&&typeof e.next==='string'?e.next:undefined);}
  };
  const server=http.createServer((req,res)=>handle(req,res,'private'));
  const mobileServer=http.createServer((req,res)=>handle(req,res,'mobile'));
  return {server,mobileServer,store,auth,jobs,syncProfiles,gitAccounts};
}
module.exports={createServer};
