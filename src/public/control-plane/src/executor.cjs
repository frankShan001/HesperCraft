const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
function readExecutorConfig(file) {
 if(process.platform==='win32'||!path.isAbsolute(file))throw Error('Executor configuration requires an absolute Unix path');
 let current=path.parse(file).root;const parts=path.resolve(file).slice(current.length).split(path.sep).filter(Boolean);
 for(let i=0;i<parts.length;i++){current=path.join(current,parts[i]);const s=fs.lstatSync(current);if(s.isSymbolicLink()||s.uid!==0||(s.mode&0o022)!==0||(i<parts.length-1?!s.isDirectory():!s.isFile())||(i===parts.length-1&&(s.nlink!==1||s.size>16384)))throw Error('Executor configuration is not root controlled');}
 const cfg=JSON.parse(fs.readFileSync(file,'utf8'));const cmd=cfg.executorCommand;
 if(!Array.isArray(cmd)||cmd.length<2||cmd.length>8||cmd.some(x=>typeof x!=='string'||!x||x.length>512)||!path.isAbsolute(cmd[0]))throw Error('Invalid executor command');return cmd;
}
function createExecutor(command,{timeoutMs=540000}={}) {
 return async function execute(op,payload) {
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.hasOwn(payload,'op'))throw Object.assign(Error('Invalid executor payload'),{code:'E_EXECUTOR_INPUT'});
  const input=JSON.stringify({...payload,op});if(Buffer.byteLength(input)>160*1024)throw Object.assign(Error('Input too large'),{code:'E_EXECUTOR_INPUT'});
  return await new Promise((resolve,reject)=>{let out='',size=0,done=false;let child;
   function finish(err,result){if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(result);}
   try{child=spawn(command[0],command.slice(1),{shell:false,stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});}catch{return reject(Object.assign(Error('Executor unavailable'),{code:'E_EXECUTOR_UNAVAILABLE'}));}
   const timer=setTimeout(()=>{child.kill('SIGTERM');finish(Object.assign(Error('Executor outcome unknown'),{code:'E_EXECUTOR_TIMEOUT'}));},timeoutMs);
   child.stdout.setEncoding('utf8');
   child.stdout.on('data',chunk=>{size+=Buffer.byteLength(chunk);if(size>65536){child.kill('SIGTERM');finish(Object.assign(Error('Executor output limit'),{code:'E_EXECUTOR_OUTPUT'}));}else out+=chunk;});
   child.on('error',()=>finish(Object.assign(Error('Executor unavailable'),{code:'E_EXECUTOR_UNAVAILABLE'})));
   child.on('close',code=>{if(done)return;let response;try{response=JSON.parse(out);}catch{return finish(Object.assign(Error('Invalid executor response'),{code:'E_EXECUTOR_OUTPUT'}));}if(code!==0||response?.ok!==true){const c=response?.error?.code;return finish(Object.assign(Error('Executor failed'),{code:typeof c==='string'&&/^E_[A-Z0-9_]{1,60}$/.test(c)?c:'E_EXECUTOR_FAILED'}));}finish(null,response.data);});
   child.stdin.on('error',()=>{});child.stdin.end(input);
  });
 };
}
module.exports={readExecutorConfig,createExecutor};
