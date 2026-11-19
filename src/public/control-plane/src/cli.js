#!/usr/bin/env node
const fs=require('node:fs');
const path=require('node:path');
const {secureDir,writePrivate,readJson,readPrivate}=require('./store.cjs');
const {initializeOwnerPassword,PASSWORD_FILE}=require('./auth.cjs');
function args(argv) {const command=argv.shift();const opts={};while(argv.length){const k=argv.shift();if(!['--state-dir','--origin','--browser-origin','--port','--mobile-port','--host'].includes(k)||!argv.length)throw Error('Unknown or missing option');opts[k.slice(2)]=argv.shift();}return {command,opts};}
function checkedOrigin(value,label) {const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash||url.origin!==value)throw Error(label+' must be an HTTP(S) origin without path.');return url.origin;}
function checkedPort(value,label) {const port=Number(value);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid '+label);return port;}
function listen(server,port,host) {return new Promise((resolve,reject)=>{const error=e=>reject(e);server.once('error',error);server.listen(port,host,()=>{server.off('error',error);resolve();});});}
function close(server) {return new Promise(resolve=>server.listening?server.close(()=>resolve()):resolve());}
function claimLock(dir) {
  const file=path.join(dir,'control.lock'),reclaim=path.join(dir,'control.reclaim');
  for(let attempt=0;attempt<3;attempt++) {
    try {const fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,String(process.pid));fs.fsyncSync(fd);fs.closeSync(fd);
      const release=()=>{try {if(readPrivate(file,128)===String(process.pid))fs.unlinkSync(file);} catch {}};
      process.once('exit',release);for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{release();process.exit(0);});return;
    } catch(e) {if(e.code!=='EEXIST')throw e;let guard;try {
      guard=fs.openSync(reclaim,'wx',0o600);const pid=Number(readPrivate(file,128));if(!Number.isSafeInteger(pid)||pid<1)throw Error('Invalid lock; inspect it locally.');
      try {process.kill(pid,0);throw Error('Control plane already active or lock owned by a live process.');} catch(check){if(check.code!=='ESRCH')throw check;}
      if(Number(readPrivate(file,128))!==pid)throw Error('Control lock changed; retry startup.');fs.unlinkSync(file);
    }catch(check){if(check.code==='EEXIST')throw Error('Control lock recovery is in progress; retry startup.');throw check;}
    finally{if(guard!==undefined){fs.closeSync(guard);try{fs.unlinkSync(reclaim);}catch{}}}}
  } throw Error('Unable to acquire lock');
}
function main() {
  const {command,opts}=args(process.argv.slice(2)); const dir=path.resolve(opts['state-dir']||process.env.HARMONY_CONTROL_STATE||path.join(process.cwd(),'local','control-plane')); const configFile=path.join(dir,'config.json'), tokenFile=path.join(dir,'owner-token');
  if(command==='init') {
    secureDir(dir);if(fs.existsSync(configFile)||fs.existsSync(tokenFile)||fs.existsSync(path.join(dir,PASSWORD_FILE))) throw Error('Already initialized or incomplete initialization; preserve existing files and inspect locally.');
    const origin=checkedOrigin(opts.origin||'http://127.0.0.1:8766','Mobile origin');
    const browserOrigin=checkedOrigin(opts['browser-origin']||'http://127.0.0.1:8765','Browser origin');
    const host=opts.host||'127.0.0.1',port=checkedPort(opts.port||8765,'private port'),mobilePort=checkedPort(opts['mobile-port']||8766,'mobile port');if(host!=='127.0.0.1' && host!=='::1')throw Error('Only loopback bind addresses are supported.');if(port===mobilePort)throw Error('Private and mobile ports must differ.');
    initializeOwnerPassword(dir);writePrivate(configFile,JSON.stringify({schema:1,host,port,mobilePort,origin,browserOrigin},null,2)+'\n');
    console.log(`管理台：${browserOrigin}/console/\n初始管理密码：666666\n首次登录后必须修改密码，修改前不能进入管理功能。No AI CLI was installed.`);return;
  }
  if(command==='serve') {const config=readJson(configFile,null);if(!config || config.schema!==1)throw Error('Initialize the node first.');if(config.artifactRoot!==undefined&&(typeof config.artifactRoot!=='string'||!path.isAbsolute(config.artifactRoot)||path.resolve(config.artifactRoot)!==config.artifactRoot))throw Error('Invalid artifactRoot.');if(!['127.0.0.1','::1'].includes(config.host))throw Error('Only loopback bind addresses are supported.');config.origin=checkedOrigin(config.origin,'Mobile origin');config.browserOrigin=checkedOrigin(config.browserOrigin,'Browser origin');config.port=checkedPort(config.port,'private port');config.mobilePort=checkedPort(config.mobilePort,'mobile port');if(config.port===config.mobilePort)throw Error('Private and mobile ports must differ.');const token=fs.existsSync(path.join(dir,PASSWORD_FILE))?undefined:readPrivate(tokenFile,1024).trim();if(token!==undefined&&!/^[A-Za-z0-9_-]{40,}$/.test(token))throw Error('Invalid owner token');claimLock(dir);const {createServer}=require('./server.cjs');let overrides={};if(config.executorConfig){const {readExecutorConfig,createExecutor}=require('./executor.cjs');const command=readExecutorConfig(config.executorConfig),exec=createExecutor(command),quick=createExecutor(command,{timeoutMs:15000}),agcExec=createExecutor(command,{timeoutMs:110000});overrides={hostReuseExecutor:({toolId})=>exec('tool.reuse',{toolId}),phoneInstallExecutor:(action,payload)=>exec('phone.'+action,payload),consoleExecutor:payload=>quick('console.read',payload),relayEnrollmentExecutor:payload=>quick('relay.enroll',payload),deviceAccessExecutor:payload=>quick('devices.resolve',payload),planExecutor:async({toolId,version})=>quick('tool.plan',{toolId,version}),installExecutor:async({plan})=>exec('tool.install',{toolId:plan.toolId,version:plan.version,integrity:plan.integrity}),probeExecutor:async({toolId})=>quick('tool.probe',{toolId}),statusExecutor:async()=>quick('node.status',{}),profileExecutor:async({profile})=>exec('profile.activate',{profile}),profilePrepareExecutor:async({profile})=>exec('profile.prepare',{profile}),aiStatusExecutor:async({toolId})=>quick('ai.status',{toolId}),aiChecksExecutor:async()=>quick('ai.checks',{}),aiTestExecutor:async({profileId,model})=>exec('ai.test',{profileId,...(model?{model}:{})}),codeartsExecutor:async(operation,payload)=>exec('codearts.'+operation,payload),authorizationExecutor:async(operation,payload)=>(operation==='start'?exec:quick)('auth.'+operation,payload),signingExecutor:async(operation,payload)=>quick('signing.'+operation,payload),agcExecutor:async(operation,payload)=>(['check','save'].includes(operation)?agcExec:quick)('agc.'+operation,payload),pushExecutor:async(operation,payload)=>exec('push.'+operation,payload),gitIdentityExecutor:async()=>quick('git.identity',{})};}const {server,mobileServer,syncProfiles}=createServer({...config,stateDir:dir,token},overrides);(async()=>{try{await listen(server,config.port,config.host);await listen(mobileServer,config.mobilePort,config.host);void syncProfiles();console.log(`Control plane private and mobile listeners ready on ${config.host}:${config.port},${config.mobilePort}`);}catch(e){await Promise.all([close(server),close(mobileServer)]);console.error('Control plane listener startup failed:',e.code||'E_LISTEN');process.exitCode=1;}})();return;}
  throw Error('Usage: node src/cli.js init [--state-dir DIR] [--origin MOBILE_ORIGIN] [--browser-origin PRIVATE_ORIGIN] [--host LOOPBACK] [--port PRIVATE_PORT] [--mobile-port MOBILE_PORT] | serve [--state-dir DIR]');
}
try {main();}catch(e){console.error(e.message);process.exitCode=1;}
