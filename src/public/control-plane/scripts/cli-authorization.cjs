'use strict';
// Version-pinned bridge to CodeBuddy's own account-login flow. The gateway is
// private, password protected, isolated from build/signing and never proxied.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {parseAuthUrl,parseLoginResponse,parseStatusResponse}=require('../src/auth-codebuddy.cjs');
const PORT=18765, VERSION='2.179.3';
const fail=code=>Object.assign(new Error(code),{code});
function podman(args){const r=spawnSync('/usr/bin/podman',args,{env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},encoding:'utf8',timeout:25000,maxBuffer:16384});if(r.error||r.status!==0)throw fail('E_AUTH_SANDBOX');return r.stdout.trim();}
function statePath(c){return path.join(path.dirname(c.activeProfileFile),'authorization.json');}
function save(c,s){const f=statePath(c),t=f+'.'+crypto.randomBytes(8).toString('hex');const fd=fs.openSync(t,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(s));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(t,f);}
function read(c){const f=statePath(c);if(!fs.existsSync(f))return null;const s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==0||(s.mode&0o077)||s.size>16384)throw fail('E_AUTH_STATE');return JSON.parse(fs.readFileSync(f,'utf8'));}
function visible(s){return {id:s.id,toolId:s.toolId,state:s.state,expiresAt:s.expiresAt,
  ...(s.authorizationUrl?{authorizationUrl:s.authorizationUrl}:{}),
  ...(s.error?{error:{code:s.error,next:'请重新启动官方授权；不会自动重复登录。'}}:{}),
  next:s.state==='authorized'?'官方账号已授权，接下来验证模型是否可用。':'打开官方页面完成登录；工作室会自动检查授权结果。'};}
function officialUrl(value){try{return parseAuthUrl(value);}catch{throw fail('E_AUTH_OFFICIAL_URL');}}
async function gateway(s,route,body){
  const response=await fetch('http://127.0.0.1:'+PORT+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+s.password,'X-CodeBuddy-Request':'1','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw fail('E_AUTH_GATEWAY');let raw='',bytes=0;for await(const block of response.body){bytes+=block.length;if(bytes>16384)throw fail('E_AUTH_GATEWAY');raw+=Buffer.from(block).toString('utf8');}return JSON.parse(raw);
}
function stop(s){if(s?.container&&/^hm-auth-[0-9a-f]{24}$/.test(s.container)){try{podman(['rm','--force',s.container]);}catch{}}}
async function exclusive(c,action){
  const file=path.join(path.dirname(c.activeProfileFile),'.authorization.lock'),guard=file+'.reclaim';
  const value=JSON.stringify({pid:process.pid,nonce:crypto.randomBytes(16).toString('hex')});let acquired=false;
  for(let attempt=0;attempt<3&&!acquired;attempt++){
    try{const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}acquired=true;}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      let fd;try{fd=fs.openSync(guard,'wx',0o600);const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0||(st.mode&0o077)||st.size>4096)throw fail('E_AUTH_STATE');
        const raw=fs.readFileSync(file,'utf8'),lock=JSON.parse(raw);if(!Number.isSafeInteger(lock.pid)||lock.pid<1)throw fail('E_AUTH_STATE');
        try{process.kill(lock.pid,0);throw fail('E_AUTH_BUSY');}catch(e){if(e.code!=='ESRCH')throw e;}
        if(fs.readFileSync(file,'utf8')!==raw)throw fail('E_AUTH_BUSY');fs.unlinkSync(file);
      }catch(e){throw e.code==='EEXIST'?fail('E_AUTH_BUSY'):e;}
      finally{if(fd!==undefined){fs.closeSync(fd);try{fs.unlinkSync(guard);}catch{}}}
    }
  }
  if(!acquired)throw fail('E_AUTH_BUSY');
  try{return await action();}finally{try{if(fs.readFileSync(file,'utf8')===value)fs.unlinkSync(file);}catch{}}
}
async function start(c,{toolId,version,id}){
  if(toolId!=='codebuddy'||version!==VERSION)throw fail('E_AUTH_VERSION_UNSUPPORTED');
  const previous=read(c);if(previous?.id===id&&previous.state==='cancelled')return visible(previous);
  if(previous&&['starting','waiting'].includes(previous.state)&&Date.parse(previous.expiresAt)>Date.now())return visible(previous);
  stop(previous);
  if(!/^[0-9a-f-]{36}$/.test(id||''))throw fail('E_AUTH_SESSION');
  const container='hm-auth-'+crypto.randomBytes(12).toString('hex');
  const s={id,toolId,version,container,password:crypto.randomBytes(32).toString('base64url'),state:'starting',expiresAt:new Date(Date.now()+300000).toISOString()};save(c,s);
  const envFile=path.join(path.dirname(c.activeProfileFile),'.auth-env-'+crypto.randomBytes(12).toString('hex'));
  const executable='/tools/codebuddy/versions/'+VERSION+'/bin/codebuddy';
  try{
    const fd=fs.openSync(envFile,'wx',0o600);try{fs.writeFileSync(fd,'CODEBUDDY_GATEWAY_PASSWORD='+s.password+'\nCODEBUDDY_INTERNET_ENVIRONMENT=internal\n');}finally{fs.closeSync(fd);}
    podman(['run','--pull=never','--detach','--rm','--timeout','330','--name',container,'--label','io.harmony.role=authorization',
      '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128',...require('../src/workload-budget.cjs').containerResources('agent'),'--cpus=1.5',
      '--user',`${c.aiUid}:${c.aiGid}`,'--publish',`127.0.0.1:${PORT}:8765`,
      '--mount',`type=bind,src=${c.aiHome},dst=/home/ai,rw`,
      '--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,
      '--mount',`type=bind,src=${path.dirname(c.trustedNodeBin)},dst=/runtime,ro`,
      '--tmpfs','/work:rw,nosuid,nodev,size=32m,mode=1777',
      '--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--workdir','/work',
      '--env','HOME=/home/ai','--env','PATH=/runtime/bin:/usr/bin:/bin','--env','NO_COLOR=1','--env-file',envFile,
      '--entrypoint','/runtime/bin/node',c.aiImage,executable,'--serve','--host','0.0.0.0','--port','8765','--auth','password']);
    let connected=false;
    for(let attempt=0;attempt<15;attempt++){try{await gateway(s,'/api/v1/auth/status');connected=true;break;}catch{await new Promise(r=>setTimeout(r,500));}}
    if(!connected)throw fail('E_AUTH_GATEWAY');
    const account=parseStatusResponse(await gateway(s,'/api/v1/auth/account/status'));
    if(account.state==='authenticated'){
      stop(s);s.state='authorized';delete s.password;save(c,s);return visible(s);
    }
    const result=parseLoginResponse(await gateway(s,'/api/v1/auth/account/login',{method:'internal'}));
    if(result.state!=='awaiting_user')throw fail('E_AUTH_URL_PENDING');
    s.authorizationUrl=officialUrl(result.authUrl);s.state='waiting';save(c,s);return visible(s);
  }catch(error){stop(s);s.state='failed';s.error=/^E_AUTH_[A-Z_]+$/.test(error.code||'')?error.code:'E_AUTH_START';delete s.password;delete s.authorizationUrl;save(c,s);return visible(s);}
  finally{try{fs.unlinkSync(envFile);}catch{}}
}
async function status(c,{id}){
  const s=read(c);if(!s||s.id!==id)throw fail('E_AUTH_NOT_FOUND');
  if(!['waiting','starting'].includes(s.state))return visible(s);
  if(Date.parse(s.expiresAt)<=Date.now()){stop(s);s.state='expired';delete s.password;delete s.authorizationUrl;save(c,s);return visible(s);}
  const result=parseStatusResponse(await gateway(s,'/api/v1/auth/account/status'));
  if(result.state==='authenticated'){stop(s);s.state='authorized';delete s.password;delete s.authorizationUrl;save(c,s);}
  else if(result.state==='failed'){stop(s);s.state='failed';s.error='E_AUTH_PROVIDER';delete s.password;delete s.authorizationUrl;save(c,s);}
  return visible(s);
}
async function cancel(c,{id}){let s=read(c);if(!s){s={id,toolId:'codebuddy',state:'cancelled',expiresAt:new Date().toISOString()};save(c,s);return visible(s);}if(s.id!==id)throw fail('E_AUTH_NOT_FOUND');if(s.state==='authorized')throw fail('E_AUTH_ALREADY_COMPLETE');stop(s);s.state='cancelled';delete s.password;delete s.authorizationUrl;save(c,s);return visible(s);}
module.exports={start:(c,p)=>exclusive(c,()=>start(c,p)),status:(c,p)=>exclusive(c,()=>status(c,p)),cancel:(c,p)=>exclusive(c,()=>cancel(c,p)),officialUrl,visible};
