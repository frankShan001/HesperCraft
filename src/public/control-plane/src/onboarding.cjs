'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
const {activeGrant}=require('./auth.cjs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const error = code => Object.assign(new Error(code), {code, status:503});
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).sort().join(',') === [...keys].sort().join(',');
function hostName(value) {
  if(typeof value!=='string'||value.length<2||value.length>253)return false;
  if(/^[0-9.]+$/.test(value))return net.isIP(value)===4;
  return value.split('.').every(label=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}
function httpsOrigin(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash || u.origin !== value)
    throw error('E_NODE_HTTPS_REQUIRED');
  if(!hostName(u.hostname))throw error('E_NODE_CONNECTION_INVALID');
  return u.origin;
}
function connection(config, nodeId) {
  if (!config.nodeConnection) throw error('E_NODE_CONNECTION_UNAVAILABLE');
  const value=config.nodeConnection, relay=value.relay;
  try {
    const origin=httpsOrigin(config.mobileOrigin || config.origin), browser=httpsOrigin(config.browserOrigin || config.origin);
    if (!UUID.test(nodeId) || !exact(value,['name','relay']) || typeof value.name!=='string' ||
        !value.name.trim() || value.name.length>60 || /[\x00-\x1f\x7f]/.test(value.name) ||
        !exact(relay,['host','port','serverName','caPem','certSha256']) ||
        !hostName(relay.host) ||
        !Number.isInteger(relay.port) || relay.port<1 || relay.port>65535 ||
        !hostName(relay.serverName) ||
        typeof relay.caPem!=='string' || relay.caPem.length>8192 ||
        !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----\r?\n?$/.test(relay.caPem) ||
        !/^[a-f0-9]{64}$/.test(relay.certSha256)) throw error('E_NODE_CONNECTION_INVALID');
    const ca=new crypto.X509Certificate(relay.caPem);
    if (!ca.ca || Date.parse(ca.validTo)<=Date.now() || Date.parse(ca.validFrom)>Date.now()) throw error('E_NODE_CONNECTION_INVALID');
    const descriptor={version:1,kind:'harmony-node',nodeId,name:value.name,apiBase:origin+'/console/api/v1',
      consoleUrl:browser+'/console/',relay:{...relay}};
    const bytes=Buffer.from(JSON.stringify(descriptor),'utf8');
    if (bytes.length>16384) throw error('E_NODE_CONNECTION_INVALID');
    const sha256=crypto.createHash('sha256').update(bytes).digest('hex');
    const descriptorUrl=descriptor.apiBase+'/onboarding/descriptor';
    const qrValue='harmony-factory://connect?descriptor='+encodeURIComponent(descriptorUrl)+'&sha256='+sha256;
    return {descriptor,bytes,descriptorUrl,sha256,qrValue};
  } catch(e) {
    if (e.code==='E_NODE_HTTPS_REQUIRED') throw e;
    throw error('E_NODE_CONNECTION_INVALID');
  }
}
function envelope(value) {
  if (!exact(value,['version','algorithm','keyCiphertext','iv','ciphertext','tag']) ||
      value.version!==1 || value.algorithm!=='RSA-OAEP-256+A256GCM') return false;
  for(const [key,min,max] of [['keyCiphertext',384,384],['iv',12,12],['tag',16,16],['ciphertext',32,4096]]) {
    const v=value[key];
    if(typeof v!=='string' || v.length>6000) return false;
    const bytes=Buffer.from(v,'base64');
    if(bytes.length<min || bytes.length>max || bytes.toString('base64')!==v) return false;
  }
  return true;
}
async function readNodeStatus(execute) {
  if (typeof execute !== 'function') {
    return {result:'未配置', hint:'请回到服务器安装终端查看进度。如果只启动了网页管理台，请参考首次部署指南。如果首次安装中断，请处理报错后用原安装清单继续。'};
  }
  try {
    const node = await execute();
    if (node && typeof node === 'object' && !Array.isArray(node)) return {node, result:'已连接'};
  } catch (error) {
    if (error?.code === 'E_EXECUTOR_TIMEOUT') return {result:'查询超时', hint:'点击「重新检查」。若持续超时，请在服务器检查管理台执行器的响应。'};
    const known = ['E_EXECUTOR_OUTPUT','E_EXECUTOR_UNAVAILABLE','E_HELPER_CONFIG','E_HELPER_CALLER','E_HELPER_FILE','E_NODE_TASK_STATE'];
    if (known.includes(error?.code)) return {result:'查询失败', hint:'请将错误码 '+error.code+' 交给部署人员，核对执行器配置、调用权限和节点状态文件。'};
  }
  return {result:'查询失败', hint:'请在服务器检查管理台执行器的配置与调用权限，再点击「重新检查」。'};
}

function serviceCheck(label, unit, service, node) {
  if (!node) return {label, result:'待检测'};
  const inspect = '在服务器运行 systemctl status '+unit+' 查看原因。';
  if (service?.loadState === 'not-found') return {label, result:'未找到服务单元', hint:'请回到安装终端，查看 '+unit+' 所在阶段的安装结果。'};
  switch (service?.state) {
    case 'active': return {label, result:'运行中'};
    case 'activating': return {label, result:'启动中', hint:'稍后点击「重新检查」。'};
    case 'failed': return {label, result:'运行失败', hint:inspect};
    case 'inactive': return {label, result:'未运行', hint:inspect};
    default: return {label, result:'状态未知', hint:inspect};
  }
}

const unknownAiStatus={state:'status_unavailable',authorization:'unknown',next:'暂时无法核对当前 AI 配置。请重新检查状态，若仍失败，请检查工作室执行器。'};
async function readAiStatus(store,execute,active,isBusy) {
  if (!active) return {state:'awaiting_cli_selection',authorization:'unknown',next:'请选择 AI 工具，再按向导完成安装和账号或模型服务配置。'};
  if (typeof execute!=='function') return unknownAiStatus;
  let ai;
  try {ai=await execute({toolId:active.toolId});} catch {return unknownAiStatus;}
  if (isBusy?.() || store.data.activeProfile!==active || ai?.configured!==true || ai.profileId!==active.id ||
      ai.toolId!==active.toolId || ai.version!==active.version || ai.model!==active.model ||
      (ai.credentialsRef||null)!==(active.credentialsRef||null) || typeof active.snapshotSha256!=='string' ||
      ai.snapshotSha256!==active.snapshotSha256) return unknownAiStatus;
  const lastOutcome=['failed','succeeded'].includes(ai.lastOutcome)?ai.lastOutcome:null;
  if (ai.authorized===false) return {state:'awaiting_authentication',authorization:'unauthorized',lastOutcome,next:'请完成所选工具的账号授权或模型服务配置。'};
  const savedLogin=!active.credentialsRef && active.id==='account-'+active.toolId &&
    store.data.authorizations?.some(a=>a.state==='authorized'&&a.profileId===active.id&&a.toolId===active.toolId);
  if (ai.authorized===null && !savedLogin) return {state:'awaiting_first_check',authorization:'unknown',lastOutcome,next:'当前配置已读取，授权结果待验证。请在 AI 工具页验证当前模型。'};
  if (ai.authorized!==true && !savedLogin) return unknownAiStatus;
  if (ai.ready===true && typeof ai.lastCheckedAt==='string' && Number.isFinite(Date.parse(ai.lastCheckedAt)))
    return {state:'ready',authorization:'authorized',lastOutcome,checkedAt:ai.lastCheckedAt,next:'最近一次模型调用成功。'};
  return {state:'awaiting_validation',authorization:'authorized',lastOutcome,next:lastOutcome==='failed'?'账号已授权，上次模型调用失败。请检查调用结果后再验证。':'账号已授权，请在 AI 工具页验证当前模型。'};
}

async function readSigningStatus(execute) {
  if (typeof execute!=='function') return {state:'executor_unavailable',configured:false,projectSelected:false};
  const value=await execute('status',{});
  if (typeof value?.configured!=='boolean') throw error('E_EXECUTOR_OUTPUT');
  const states=['ready','selection_required','checking','check_failed','configured_unchecked'];
  let state=value.configured?(states.includes(value.state)?value.state:'configured_unchecked'):'not_configured';
  if (state==='ready' && value.projectSelected!==true) state='selection_required';
  return {state,configured:value.configured,projectSelected:value.projectSelected===true,allowDeviceRegistration:value.allowDeviceRegistration===true,
    ...(typeof value.checkedAt==='string'&&Number.isFinite(Date.parse(value.checkedAt))?{checkedAt:value.checkedAt}:{}),
    ...(state==='check_failed'&&/^E_[A-Z0-9_]{1,60}$/.test(value.code||'')?{code:value.code}:{})};
}

function firstAppStatus(signing) {
  if (!signing || signing.state==='executor_unavailable') return {code:'E_SIGNING_STATUS_UNAVAILABLE',next:'暂时无法读取应用签名状态。请重新检查，若仍失败，请在「应用签名」查看执行器状态。'};
  if (!signing.configured) return {code:'E_SIGNING_CONFIGURATION_REQUIRED',next:'请在「应用签名」配置 AGC 凭据并选择项目。'};
  if (signing.state==='check_failed') return {code:'E_SIGNING_CHECK_FAILED',next:'签名凭据已保存，上次项目访问检查失败。请在「应用签名」查看错误并重新检查项目访问。'};
  if (signing.state==='checking') return {code:'E_SIGNING_CHECK_PENDING',next:'正在检查 AGC 项目访问，请稍后重新检查。'};
  if (!signing.projectSelected || signing.state==='selection_required') return {code:'E_SIGNING_PROJECT_REQUIRED',next:'签名凭据已保存，请在「应用签名」检查项目访问并选定项目。'};
  if (signing.state!=='ready') return {code:'E_SIGNING_CHECK_PENDING',next:'签名凭据和项目已保存，请在「应用签名」检查项目访问。'};
  return {code:'E_FIRST_APP_VALIDATION_REQUIRED',next:'项目访问已验证，请回到手机提交需求，安装并核对实际版本。'};
}

async function summary({config,store,overrides,isProfileBusy,includeSigning=false}) {
  const active=store.data.activeProfile;
  const [probe,aiResult,signing]=await Promise.all([
    readNodeStatus(overrides.statusExecutor),
    readAiStatus(store,overrides.aiStatusExecutor,active,isProfileBusy),
    readSigningStatus(overrides.agcExecutor).catch(()=>null)
  ]);
  const ai=store.data.activeProfile===active && !isProfileBusy?.()?aiResult:unknownAiStatus;
  const aiReady=ai.state==='ready';
  let hasConnection=false,connectionCode=null;
  try {connection(config,store.data.nodeId);hasConnection=true;} catch(e) {connectionCode=e.code;}
  const approved=store.data.deviceRequests.filter(r=>r.state==='approved' && r.relayPairing===true &&
    store.data.grants?.some(g=>g.id===r.grantId&&activeGrant(g)));
  const paired=approved.some(r=>r.relayState==='issued' && envelope(r.relayEnvelope));
  const {node}=probe;
  const relayCheck=serviceCheck('连接服务（Relay）','hm-tunnel.service',node?.services?.relay,node);
  const foremanCheck=serviceCheck('执行服务（Foreman）','harmony-foreman.service',node?.services?.foreman,node);
  const relay=node?.services?.relay?.state==='active' && node.services.relay.loadState!=='not-found';
  const foreman=node?.services?.foreman?.state==='active' && node.services.foreman.loadState!=='not-found';
  const buildConfigured=node?.build?.configured===true;
  let buildCheck={label:'构建工具（Hvigor）',result:'待检测'};
  if (node) {
    if (buildConfigured) buildCheck.result='已找到构建入口';
    else if (node.build?.configured===false) Object.assign(buildCheck,{result:'未找到构建入口',hint:'请在安装终端检查华为 Linux 命令行工具及 SDK 预热阶段的输出。'});
    else Object.assign(buildCheck,{result:'状态未知',hint:'当前执行器未返回构建工具状态，请在服务器核对工具链安装结果。'});
  }
  const checks=[{label:'网页管理台',result:'在线'}, {label:'状态执行器',result:probe.result,hint:probe.hint},relayCheck,foremanCheck,buildCheck];
  const signingConfigured=signing && signing.state!=='executor_unavailable'
    ? signing.configured && signing.projectSelected : null;
  const stages=[
    {id:'node',label:'准备个人工作室',status:relay&&foreman&&buildConfigured?'configured':'needs_action',
      code:!node?'E_NODE_STATUS_UNAVAILABLE':!relay?'E_NODE_RELAY_REQUIRED':!buildConfigured?'E_NODE_BUILD_REQUIRED':!foreman?'E_NODE_FOREMAN_REQUIRED':'NODE_CONFIGURED',
      checks,next:checks.find(check=>check.hint)?.hint || '运行环境已配置，可以继续应用签名。',action:'node'},
    {id:'ai',label:'连接 AI',status:aiReady?'verified':ai.state==='awaiting_cli_selection'?'not_configured':'needs_action',
      code:({ready:'AI_VERIFIED',awaiting_cli_selection:'E_AI_SELECTION_REQUIRED',awaiting_authentication:'E_AI_AUTH_REQUIRED',awaiting_validation:'E_AI_VALIDATION_REQUIRED',awaiting_first_check:'E_AI_VALIDATION_REQUIRED'})[ai.state]||'E_AI_STATUS_UNAVAILABLE',
      next:ai.next,action:'ai'},
    {id:'phone',label:'扫码接入手机',status:paired?'configured':approved.length||hasConnection?'needs_action':'not_configured',
      code:paired?'PHONE_CREDENTIAL_ISSUED':approved.length?'E_PHONE_RELAY_PENDING':hasConnection?'E_PHONE_PAIRING_REQUIRED':connectionCode,
      next:paired?'连接凭据已签发，请在手机确认已连接，再检查系统调试授权。':approved.length?'已有手机获批，请在「接入手机」核对该手机的开发连接签发进度。':hasConnection?'快递员扫码，确认工作室身份，再在这里批准管理与开发连接。':'先完成可信 HTTPS 和工作室接入描述配置。',action:'phone'},
    {id:'first-app',label:'制作第一个应用',status:'needs_action',
      ...firstAppStatus(signing),action:'signing'}
  ];
  const nextStep=!node||!relay||!buildConfigured?'node':!aiReady?'ai':!foreman?'node':!paired?'phone':'first-app';
  return {version:1,stages,nextStep,...(includeSigning?{signing}:{}),
    facts:{managementOnline:true,relayActive:!!relay,foremanActive:!!foreman,aiVerified:aiReady,
      buildConfigured,signingConfigured,signingVerified:signing?.state==='ready',phoneCredentialIssued:paired,deviceVerified:node?.device?.status==='verified'},
    complete:false,note:'配置状态不代替真实生成、签名、安装和应用运行验收。'};
}
const guideOrder=['node','signing','ai','phone','push','first-app'];
async function guideProgress(context) {
  const {store,overrides}=context;
  const [overview,push,delivery]=await Promise.all([
    summary({...context,includeSigning:true}),
    Promise.resolve().then(()=>overrides.pushExecutor?.('status',{})).catch(()=>null),
    Promise.resolve().then(()=>overrides.consoleExecutor?.({kind:'guide-delivery'})).catch(()=>null)
  ]);
  const [node,ai,phone,app]=overview.stages;
  const signingHint=overview.signing?.state==='not_configured'
    ? '填写下方的 Client ID 和 Client Secret，保存凭据后检查项目访问。'
    : overview.facts.signingVerified?'已验证所选项目的访问权限。':app.next;
  const pushDone=push?.configured===true;
  const skipped=!pushDone&&store.data.guidePushSkipped===true;
  const states=[
    [node.status==='configured',node.next],
    [overview.facts.signingVerified,signingHint],
    [ai.status==='verified',ai.next],
    [overview.facts.phoneCredentialIssued,phone.next],
    [pushDone,pushDone?'通知发送端已配置。':'可配置通知发送端，也可以跳过。'],
    [delivery?.installed===true,delivery?.installed===true?'已找到自制应用的成功装机记录。':
      delivery?.installed===false?'用快递员制作一个应用并安装到手机，然后在这里重新检查。':'暂时无法读取装机记录，请重新检查。']
  ];
  let blocked=false;
  const steps=guideOrder.map((id,index)=>{
    const [done,hint]=states[index];
    const state=done?'done':id==='push'&&skipped?'skipped':'pending';
    const allowed=!blocked;
    if(state==='pending')blocked=true;
    return {id,state,allowed,hint};
  });
  const firstPending=steps.find(s=>s.state==='pending')?.id;
  const saved=steps.find(s=>s.id===store.data.guideStep);
  return {steps,guideStep:saved?.allowed?saved.id:firstPending||'node',complete:!blocked,stages:overview.stages,signing:overview.signing};
}
module.exports={connection,envelope,summary,guideOrder,guideProgress,readAiStatus,readSigningStatus};
