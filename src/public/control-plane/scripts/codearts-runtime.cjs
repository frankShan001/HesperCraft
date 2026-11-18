'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const native=require('./codearts-native.cjs');
const MODEL=/^huaweicloud-maas\/[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const fail=code=>Object.assign(Error(code),{code});
function privateInput(c,file,limit){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>limit||(s.mode&0o077)||s.uid!==c.controlUid)throw fail('E_CODEARTS_CREDENTIALS');return fs.readFileSync(file,'utf8');}
function customCredentials(c,serviceId,model){
  if(!/^[0-9a-f-]{36}$/.test(serviceId||'')||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(model||''))throw fail('E_CODEARTS_MODEL');
  const state=JSON.parse(privateInput(c,path.join(c.stateDir,'state.json'),8*1024*1024)),service=state.modelServices?.find(s=>s.id===serviceId);
  if(!service||!['openai_compatible','anthropic'].includes(service.protocol)||!service.models?.includes(model)||!/^[A-Za-z0-9_-]{1,48}$/.test(service.credentialsRef||''))throw fail('E_CODEARTS_MODEL');
  const apiKey=privateInput(c,path.join(c.stateDir,'secrets',service.credentialsRef),8192);if(!apiKey||/[\r\n\0]/.test(apiKey))throw fail('E_CODEARTS_CREDENTIALS');
  const baseURL=service.protocol==='anthropic'?'https://api.anthropic.com/v1':service.baseUrl;let url;try{url=new URL(baseURL);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error();}catch{throw fail('E_AI_ENDPOINT');}
  const provider='hespercraft-'+serviceId.replaceAll('-',''),metadata=service.modelCatalog?.models?.find(m=>m.id===model)||{};
  return {provider,model,cliModel:provider+'/'+model,apiKey,baseURL:url.href,protocol:service.protocol,metadata,revision:crypto.createHash('sha256').update(JSON.stringify([service.id,service.revision,service.credentialsRef,service.protocol,url.href,model,apiKey])).digest('hex')};
}
function customConfig(custom){
  const model={id:custom.model,name:custom.model};const m=custom.metadata||{};
  if(typeof m.multimodal==='boolean')model.attachment=m.multimodal;
  if(m.inputModalities?.length||m.outputModalities?.length)model.modalities={...(m.inputModalities?{input:m.inputModalities.map(x=>x==='file'?'pdf':x)}:{}),...(m.outputModalities?{output:m.outputModalities.map(x=>x==='file'?'pdf':x)}:{})};
  const limit={};for(const [key,field] of [['context','contextWindow'],['input','maxInputTokens'],['output','maxOutputTokens']])if(Number.isSafeInteger(m[field])&&m[field]>0)limit[key]=m[field];if(limit.context&&limit.output)model.limit=limit;
  return {provider:{[custom.provider]:{name:'用户模型服务',npm:custom.protocol==='anthropic'?'@ai-sdk/anthropic':'@ai-sdk/openai-compatible',options:{apiKey:custom.apiKey,baseURL:custom.baseURL},models:{[custom.model]:model}}},mcp:{},lsp:false};
}
function parseModels(raw){return [...new Set(String(raw).replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).map(x=>x.trim().split(/\s+/)[0]).filter(x=>MODEL.test(x)))].slice(0,64);}
function parseTest(raw){let answer='',finished=false;for(const line of String(raw).split(/\r?\n/).filter(x=>x.trim())){let item;try{item=JSON.parse(line);}catch{const code=safeError(raw);throw fail(code==='E_CODEARTS_CLI'?'E_CODEARTS_RESPONSE':code);}if(item.type==='error')throw fail(safeError(JSON.stringify(item)));if(item.type==='text'&&typeof item.part?.text==='string')answer+=item.part.text;if(item.type==='step_finish'&&['stop','end_turn'].includes(item.part?.reason))finished=true;}if(!finished||!answer.includes('CLOUD_NODE_OK'))throw fail('E_CODEARTS_RESPONSE');return true;}
function safeError(raw){const text=String(raw||'');if(/embedder failed to suspend thread|segmentation fault|SIGSEGV|out of memory/i.test(text))return 'E_CODEARTS_RUNTIME';if(/401|invalid.{0,12}(?:access.?key|ak|sk)|signature.{0,12}(?:invalid|mismatch)|authentication.{0,12}fail/i.test(text))return 'E_CODEARTS_AUTH_INVALID';if(/权益.{0,12}(?:耗尽|不足)|额度.{0,12}(?:耗尽|不足)|quota|insufficient.{0,12}credit/i.test(text))return 'E_CODEARTS_QUOTA';if(/monthlyPackage|subscription|套餐|订阅|未开通|未购买|seat/i.test(text))return 'E_CODEARTS_SUBSCRIPTION';if(/403|permission.?denied|access.?denied|权限不足|权限不够/i.test(text))return 'E_CODEARTS_ACCESS_DENIED';if(/timeout|timed.?out|ENOTFOUND|ECONN|fetch.?failed|network|connect/i.test(text))return 'E_CODEARTS_NETWORK';if(/model.{0,20}not.?found|模型不存在/i.test(text))return 'E_CODEARTS_MODEL';return 'E_CODEARTS_CLI';}
function credentials(c){const file=path.join(c.stateDir,'secrets','provider-codearts'),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384||(s.mode&0o077)||s.uid!==c.controlUid)throw fail('E_CODEARTS_CREDENTIALS');const raw=fs.readFileSync(file,'utf8'),value=JSON.parse(raw);if(typeof value.ak!=='string'||typeof value.sk!=='string'||!value.ak||!value.sk||/[\r\n\0]/.test(value.ak+value.sk))throw fail('E_CODEARTS_CREDENTIALS');return {...value,revision:crypto.createHash('sha256').update(raw).digest('hex')};}
async function run(c,keys,args,{runner=spawn,verify=native.verifyInstalled,diagnostic,custom,stdinText}={}){
  verify(c,'26.11.1');const root=c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work');const s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o077))throw fail('E_AI_WORKSPACE');const base=fs.mkdtempSync(path.join(root,'codearts-check-'));
  const home=path.join(base,'home'),work=path.join(base,'work');for(const dir of [home,work,path.join(home,'.codeartsdoer'),path.join(home,'.codeartsdoer','cli-data')]){fs.mkdirSync(dir,{mode:0o700});fs.chownSync(dir,c.aiUid,c.aiGid);}
  // The pinned native binary uses its XDG data path; the official launcher uses cli-data.
  for(const rel of ['.local','.local/share','.local/share/opencode']){const dir=path.join(home,rel);fs.mkdirSync(dir,{mode:0o700});fs.chownSync(dir,c.aiUid,c.aiGid);}
  for(const rel of ['.codeartsdoer/cli-data/settings.json','.local/share/opencode/settings.json']){const settings=path.join(home,rel);fs.writeFileSync(settings,JSON.stringify({security:{folderTrust:{enabled:true},trustedFolders:['/work']}}),{mode:0o600});fs.chownSync(settings,c.aiUid,c.aiGid);}
  if(custom){const file=path.join(home,'.codeartsdoer','codearts_cli.json');fs.writeFileSync(file,JSON.stringify(customConfig(custom)),{mode:0o600});fs.chownSync(file,c.aiUid,c.aiGid);}
  const env=path.join(base,'credentials.env');fs.writeFileSync(env,`CODEARTS_CLI_AK=${keys.ak}\nCODEARTS_CLI_SK=${keys.sk}\n`,{mode:0o600});const name='hm-codearts-check-'+crypto.randomBytes(8).toString('hex'),image=c.aiImage.startsWith('sha256:')?c.aiImage:'sha256:'+c.aiImage;
  const command=['run',...require('./codearts-sandbox.cjs').ensure(c),'--pull=never','--rm','-i','--name',name,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128',...require('../src/workload-budget.cjs').containerResources('probe'),'--cpus=1.5','--user',`${c.aiUid}:${c.aiGid}`,'--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,'--mount',`type=bind,src=${home},dst=/home/ai,rw`,'--mount',`type=bind,src=${work},dst=/work,rw`,'--tmpfs','/tmp:rw,nosuid,nodev,size=64m,mode=1777','--workdir','/work','--env','HOME=/home/ai','--env','JSC_numberOfGCMarkers=1','--env','JSC_useConcurrentGC=false','--env','JSC_useConcurrentJIT=false','--env','JSC_useJIT=false','--env','CODEAGENT_ENV=hc_production','--env','PLUGIN_ENV=hc','--env','CODEARTS_DISABLE_AUTO_UPDATE=true','--env','OPENCODE_DISABLE_AUTOUPDATE=true','--env','OPENCODE_DISABLE_MODELS_FETCH=1','--env','KERNEL_CONFIG_DIR=/home/ai/.codeartsdoer',...(custom?['--env','OPENCODE_CONFIG=/home/ai/.codeartsdoer/codearts_cli.json','--env','OPENCODE_CONFIG_FILE=codearts_cli.json,codearts_cli.jsonc']:[]),'--env-file',env,'--entrypoint','/tools/codearts/versions/26.11.1/bin/codearts',image,...args];
  try{return await new Promise((resolve,reject)=>{let out='',err='',size=0;const child=runner('/usr/bin/podman',command,{shell:false,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});child.stdin.on('error',()=>{});child.stdin.end(stdinText||'');let forced=null;const timer=setTimeout(()=>{forced='E_CODEARTS_TIMEOUT';child.kill('SIGTERM');},120000);child.on('error',()=>{clearTimeout(timer);reject(fail('E_CODEARTS_CLI'));});for(const [stream,key] of [[child.stdout,'out'],[child.stderr,'err']])stream.on('data',b=>{size+=b.length;if(size>512*1024){forced='E_CODEARTS_OUTPUT';child.kill('SIGTERM');return;}if(key==='out')out+=b.toString('utf8');else err+=b.toString('utf8');});child.on('close',code=>{clearTimeout(timer);if(forced)return reject(fail(forced));if(code!==0){if(diagnostic){let logs='';try{const dir=path.join(home,'.local/share/opencode/log');for(const f of fs.readdirSync(dir))logs+=fs.readFileSync(path.join(dir,f),'utf8').slice(-20000);}catch{}diagnostic(JSON.stringify({stderr:(err+'\n'+out).split(custom?.apiKey||'\0').join('[API_KEY]').split(keys.ak).join('[AK]').split(keys.sk).join('[SK]').slice(0,1200),tls:/certificate|CERT_|TLS|SSL/i.test(logs),codes:[...new Set(logs.match(/\b(?:401|403|404|500|502|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED)\b/g)||[])],hosts:[...new Set((logs.match(/https:\/\/[^\s"\\]+/g)||[]).flatMap(raw=>{try{return [new URL(raw).hostname];}catch{return []}}))]}));}return reject(fail(safeError(err+'\n'+out)));}resolve(out);});});}
  finally{await new Promise(resolve=>{const p=spawn('/usr/bin/podman',['rm','--force',name],{stdio:'ignore'});p.on('close',resolve);p.on('error',resolve);});fs.rmSync(base,{recursive:true,force:true});}
}
async function execute(c,mode,input={},deps={}){
  const keys=credentials(c);
  if(mode==='check'){const raw=await run(c,keys,['models','huaweicloud-maas'],deps),models=parseModels(raw);if(!models.length)throw fail('E_CODEARTS_MODELS');if(credentials(c).revision!==keys.revision)throw fail('E_CODEARTS_CREDENTIALS_CHANGED');return {configured:true,models,credentialRevision:keys.revision,checkedAt:new Date().toISOString(),accountVerified:false};}
  if(mode==='test'){
    const custom=input.serviceId?customCredentials(c,input.serviceId,input.model):null;
    if(!custom&&!MODEL.test(input.model||''))throw fail('E_CODEARTS_MODEL');
    const args=['run',...(!custom?['--pure']:[]),'--manual_approval','--format','json','--model',custom?.cliModel||input.model,'只回复 CLOUD_NODE_OK，不调用工具，不读取或修改任何文件。'];
    parseTest(await run(c,keys,args,{...deps,custom}));
    if(credentials(c).revision!==keys.revision||custom&&customCredentials(c,input.serviceId,input.model).revision!==custom.revision)throw fail('E_CODEARTS_CREDENTIALS_CHANGED');
    return {configured:true,version:'26.11.1',model:input.model,...(custom?{serviceId:input.serviceId}:{}),credentialRevision:keys.revision,authorized:true,ready:true,checkedAt:new Date().toISOString()};
  }
  throw fail('E_CODEARTS_OPERATION');
}
function profileConfiguration(c,p){
  const keys=credentials(c);
  if(p.credentialsRef==='provider-codearts'){
    if(!MODEL.test(p.model))throw fail('E_CODEARTS_MODEL');return {keys,model:p.model.split('/').slice(1).join('/'),provider:'huaweicloud-maas'};
  }
  if(!p.credentialsRef)throw fail('E_CODEARTS_CREDENTIALS');
  const state=JSON.parse(privateInput(c,path.join(c.stateDir,'state.json'),8*1024*1024)),service=state.modelServices?.find(s=>s.credentialsRef===p.credentialsRef&&s.models.includes(p.model));
  if(!service)throw fail('E_CODEARTS_MODEL');const custom=customCredentials(c,service.id,p.model);
  if(p.endpoint&&custom.baseURL!==new URL(p.endpoint).href)throw fail('E_AI_PROFILE_CHANGED');return {keys,custom,model:custom.model,provider:custom.provider};
}
function prepareSession(c,p,base){
  native.verifyFiles(c,p.version);const settings=profileConfiguration(c,p),home=path.join(base,'codearts-home');
  if(!fs.existsSync(home)){fs.mkdirSync(home,{mode:0o700});fs.chownSync(home,c.aiUid,c.aiGid);}
  const st=fs.lstatSync(home);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==c.aiUid||(st.mode&0o077))throw fail('E_AI_HOME');
  for(const rel of ['.codeartsdoer','.local','.local/share','.local/share/opencode']){const dir=path.join(home,rel);if(!fs.existsSync(dir)){fs.mkdirSync(dir,{mode:0o700});fs.chownSync(dir,c.aiUid,c.aiGid);}const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==c.aiUid||(s.mode&0o077))throw fail('E_AI_HOME');}
  const trust=path.join(home,'.local/share/opencode/settings.json');if(!fs.existsSync(trust)){fs.writeFileSync(trust,JSON.stringify({security:{folderTrust:{enabled:true},trustedFolders:['/work']}}),{mode:0o600,flag:'wx'});fs.chownSync(trust,c.aiUid,c.aiGid);}
  const basename='session-'+crypto.randomBytes(12).toString('hex')+'.json',file=path.join(home,'.codeartsdoer',basename),password=crypto.randomBytes(32).toString('hex');
  const environment={CODEARTS_CLI_AK:settings.keys.ak,CODEARTS_CLI_SK:settings.keys.sk,CODEARTS_SERVER_USERNAME:'hespercraft',CODEARTS_SERVER_PASSWORD:password,JSC_numberOfGCMarkers:'1',JSC_useConcurrentGC:'false',JSC_useConcurrentJIT:'false',JSC_useJIT:'false',CODEAGENT_ENV:'hc_production',PLUGIN_ENV:'hc',CODEARTS_DISABLE_AUTO_UPDATE:'true',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1',KERNEL_CONFIG_DIR:'/home/ai/.codeartsdoer',OPENCODE_CONFIG:'/home/ai/.codeartsdoer/'+basename,OPENCODE_CONFIG_FILE:basename};
  return {...settings,home,password,environment,securityOptions:[...require('./codearts-sandbox.cjs').ensure(c),...require('./codearts-sandbox.cjs').environment(c)],configureMcp(servers){const config=settings.custom?customConfig(settings.custom):{mcp:{},lsp:false};config.permission={'*':'ask'};config.tools={question:false};config.mcp=Object.fromEntries(servers.map(s=>[s.name,{type:'local',command:[s.command,...s.args],enabled:true,timeout:20*60*1000}]));fs.writeFileSync(file,JSON.stringify(config),{mode:0o600,flag:'wx'});fs.chownSync(file,c.aiUid,c.aiGid);},cleanup(){try{fs.unlinkSync(file);}catch{}}};
}
async function invokeProfile(c,p,text){
  const settings=profileConfiguration(c,p);let answer='',finished=false;const raw=await run(c,settings.keys,['run',...(!settings.custom?['--pure']:[]),'--manual_approval','--format','json','--model',settings.provider+'/'+settings.model],{custom:settings.custom,stdinText:text});
  for(const line of raw.split(/\r?\n/).filter(l=>l.trim())){let item;try{item=JSON.parse(line);}catch{throw fail('E_CODEARTS_RESPONSE');}if(item.type==='error')throw fail(safeError(JSON.stringify(item)));if(item.type==='text')answer+=item.part?.text||'';if(item.type==='step_finish'&&['stop','end_turn'].includes(item.part?.reason))finished=true;}
  if(!finished||!answer)throw fail('E_CODEARTS_RESPONSE');return answer;
}
module.exports={execute,parseModels,parseTest,safeError,run,customConfig,customCredentials,profileConfiguration,prepareSession,invokeProfile};
