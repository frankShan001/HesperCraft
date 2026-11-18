'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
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
async function summary({config,store,overrides}) {
  const active=store.data.activeProfile;
  const [node,ai,signing]=await Promise.all([
    typeof overrides.statusExecutor==='function'?Promise.resolve().then(()=>overrides.statusExecutor()).catch(()=>null):null,
    active && typeof overrides.aiStatusExecutor==='function'?Promise.resolve().then(()=>overrides.aiStatusExecutor({toolId:active.toolId})).catch(()=>null):null,
    typeof overrides.agcExecutor==='function'?Promise.resolve().then(()=>overrides.agcExecutor('status',{})).catch(()=>null):null
  ]);
  const matches=active && store.data.activeProfile===active && ai?.configured===true && ai.profileId===active.id && ai.toolId===active.toolId &&
    ai.version===active.version && ai.model===active.model && (ai.credentialsRef||null)===(active.credentialsRef||null) &&
    typeof active.snapshotSha256==='string' && ai.snapshotSha256===active.snapshotSha256;
  const aiReady=!!(matches && ai.authorized===true && ai.ready===true &&
    typeof ai.lastCheckedAt==='string' && Number.isFinite(Date.parse(ai.lastCheckedAt)));
  let hasConnection=false,connectionCode=null;
  try {connection(config,store.data.nodeId);hasConnection=true;} catch(e) {connectionCode=e.code;}
  const paired=store.data.deviceRequests.some(r=>r.relayPairing===true && r.relayState==='issued' && envelope(r.relayEnvelope));
  const relay=node?.services?.relay?.state==='active',foreman=node?.services?.foreman?.state==='active';
  const buildConfigured=node?.build?.configured===true;
  const signingConfigured=signing?.configured===true && signing.projectSelected===true;
  const stages=[
    {id:'node',label:'准备个人工作室',status:relay&&foreman&&buildConfigured?'configured':'needs_action',
      code:!node?'E_NODE_STATUS_UNAVAILABLE':!relay?'E_NODE_RELAY_REQUIRED':!buildConfigured?'E_NODE_BUILD_REQUIRED':!foreman?'E_NODE_FOREMAN_REQUIRED':'NODE_CONFIGURED',
      next:!node?'工作室执行器尚未完成配置；管理台在线不代表工作室可用。':!relay?'完成安装器的连接服务阶段。':!buildConfigured?'继续安装器的工具链检查。':!foreman?'执行服务尚未运行；完成 AI 配置后继续安装器的执行服务阶段。':'运行环境已配置；首次应用仍需实际构建验证。',action:'node'},
    {id:'ai',label:'连接 AI',status:aiReady?'verified':active?'needs_action':'not_configured',
      code:aiReady?'AI_VERIFIED':!active?'E_AI_SELECTION_REQUIRED':matches&&ai.authorized===true?'E_AI_VALIDATION_REQUIRED':'E_AI_AUTH_REQUIRED',
      next:aiReady?'最近一次实际模型验证通过。':!active?'选择工具，按官方方式安装与授权。':'完成账号授权，再明确发起一次最小调用验证。',action:'ai'},
    {id:'phone',label:'扫码接入手机',status:paired?'configured':hasConnection?'needs_action':'not_configured',
      code:paired?'PHONE_CREDENTIAL_ISSUED':hasConnection?'E_PHONE_PAIRING_REQUIRED':connectionCode,
      next:paired?'连接凭据已签发；请在手机确认已连接，再检查系统调试授权。':hasConnection?'快递员扫码，确认工作室身份，再在这里批准管理与开发连接。':'先完成可信 HTTPS 和工作室接入描述配置。',action:'phone'},
    {id:'first-app',label:'制作第一个应用',status:'needs_action',
      code:signingConfigured?'E_FIRST_APP_VALIDATION_REQUIRED':'E_SIGNING_CONFIGURATION_REQUIRED',
      next:signingConfigured?'签名账号与项目已配置；回到手机提交需求，安装并核对实际版本。':'可以先讨论需求；首次制作时在 Web 配置 AGC，完成后继续原任务。',action:'signing'}
  ];
  const nextStep=!node||!relay||!buildConfigured?'node':!aiReady?'ai':!foreman?'node':!paired?'phone':'first-app';
  return {version:1,stages,nextStep,
    facts:{managementOnline:true,relayActive:!!relay,foremanActive:!!foreman,aiVerified:aiReady,
      buildConfigured,signingConfigured,phoneCredentialIssued:paired,deviceVerified:node?.device?.status==='verified'},
    complete:false,note:'配置状态不代替真实生成、签名、安装和应用运行验收。'};
}
module.exports={connection,envelope,summary};
