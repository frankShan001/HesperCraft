'use strict';
// Read-only process and durable-task observation. It does not prove TLS or phone uptime.
const fs=require('node:fs/promises');
const path=require('node:path');
const {readSafeStatus}=require('../../foreman/src/supervisor');
const root=path.resolve(__dirname,'../../../..');
const until=Date.parse(process.env.RUNTIME_SOAK_UNTIL||'2026-11-03T22:00:00Z');
const output=path.join(root,'local/logs/runtime-soak-20261104');
const fail=code=>Object.assign(new Error(code),{code});
let stopping=false;
async function checkedPath(relative){
 if(typeof relative!=='string'||!/^local[\\/][A-Za-z0-9._\\/-]+$/.test(relative)||relative.split(/[\\/]/).some(p=>!p||p==='.'||p==='..'))throw fail('E_SOAK_PATH');
 const file=path.resolve(root,relative);if(!file.startsWith(path.join(root,'local')+path.sep))throw fail('E_SOAK_PATH');
 let cursor=root;for(const part of relative.split(/[\\/]/)){cursor=path.join(cursor,part);if((await fs.lstat(cursor)).isSymbolicLink())throw fail('E_SOAK_PATH');}
 return file;
}
async function main(){
 if(!Number.isFinite(until)||until<=Date.now())throw fail('E_SOAK_DEADLINE');
 const raw=await fs.readFile(await checkedPath('local/config/foreman-runtime.env'),'utf8');
 const env=Object.fromEntries(raw.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#')).map(s=>{const p=s.indexOf('=');return[s.slice(0,p),s.slice(p+1)];}));
 const runtime=await checkedPath(env.FACTORY_RUNTIME_DIR),tasks=path.join(await checkedPath(env.FACTORY_TASK_DIR),'tasks.json');
 await fs.mkdir(output,{recursive:true,mode:0o700});
 const state={startedAt:new Date().toISOString(),until:new Date(until).toISOString(),readOnly:true,phoneUptimeProven:false,tlsUptimeProven:false,samples:0,successes:0,failures:0,maxRestartCount:0,completed:false};
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{stopping=true;});
 while(!stopping&&Date.now()<until){
  const started=Date.now(),sample={at:new Date().toISOString(),ok:false};
  try{
   const live=readSafeStatus(runtime),s=live.supervisor;
   if(!live.controllerAlive||live.workerAlive!==true||s?.state!=='running')throw fail('E_SOAK_RUNTIME');
   const age=Date.now()-Date.parse(s.updatedAt);if(age<0||age>90000)throw fail('E_SOAK_RUNTIME_STALE');
   const stat=await fs.lstat(tasks);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8*1024*1024)throw fail('E_SOAK_TASK_FILE');
   const data=JSON.parse(await fs.readFile(tasks,'utf8'));if(data.version!==1||!Array.isArray(data.tasks))throw fail('E_SOAK_TASK_FILE');
   sample.taskStates={};for(const task of data.tasks){if(!/^[a-z_]{1,30}$/.test(task.state||''))throw fail('E_SOAK_TASK_FILE');sample.taskStates[task.state]=(sample.taskStates[task.state]||0)+1;}
   sample.ok=true;sample.controllerAlive=true;sample.workerAlive=true;sample.statusAgeMs=age;sample.uptimeMs=s.uptimeMs;sample.restartCount=s.restartCount;sample.lastErrorCode=s.lastErrorCode;
   state.maxRestartCount=Math.max(state.maxRestartCount,s.restartCount);state.successes++;
  }catch(error){state.failures++;sample.code=/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_SOAK_OBSERVATION';}
  state.samples++;state.last=sample;await fs.appendFile(path.join(output,'samples.jsonl'),JSON.stringify(sample)+'\n',{mode:0o600});
  await fs.writeFile(path.join(output,'status.json'),JSON.stringify(state,null,2),{mode:0o600});
  if(state.samples===1||!sample.ok||state.samples%30===0)console.log(JSON.stringify({samples:state.samples,failures:state.failures,maxRestartCount:state.maxRestartCount}));
  const delay=Math.min(Math.max(1,60000-(Date.now()-started)),until-Date.now());if(delay>0)await new Promise(r=>setTimeout(r,delay));
 }
 state.finishedAt=new Date().toISOString();state.completed=!stopping&&Date.now()>=until;await fs.writeFile(path.join(output,'status.json'),JSON.stringify(state,null,2),{mode:0o600});console.log(JSON.stringify({completed:state.completed,samples:state.samples,failures:state.failures,maxRestartCount:state.maxRestartCount}));
}
main().catch(error=>{console.error(/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_SOAK_OBSERVATION');process.exitCode=1;});
