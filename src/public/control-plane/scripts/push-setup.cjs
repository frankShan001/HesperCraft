'use strict';
// Root selects paths and drops to the signing/Foreman identity before HTTP I/O.
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const fail=code=>Object.assign(new Error(code),{code});
function invocation(c,op,payload){
  if(!['status','start','poll','configure'].includes(op)||!payload||
     Object.keys(payload).some(k=>k!=='id')||
     (op==='poll'?!/^[0-9a-f-]{36}$/.test(payload.id||''):Object.keys(payload).length))throw fail('E_PUSH_INPUT');
  for(const key of ['repoRoot','foremanHome','foremanPython'])
    if(typeof c[key]!=='string'||!path.isAbsolute(c[key]))throw fail('E_PUSH_EXECUTOR');
  if(!Number.isSafeInteger(c.foremanUid)||c.foremanUid<1||!Number.isSafeInteger(c.foremanGid)||c.foremanGid<1)throw fail('E_PUSH_EXECUTOR');
  const directory=c.pushSetupDir||path.join(c.foremanHome,'push');
  if(!path.isAbsolute(directory))throw fail('E_PUSH_EXECUTOR');
  // The path is root-owned configuration, never supplied by the browser.
  let current=path.parse(directory).root;
  for(const part of path.resolve(directory).slice(current.length).split(path.sep)){
    current=path.join(current,part);
    if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw fail('E_PUSH_DIRECTORY');
  }
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const st=fs.lstatSync(directory);
  if(!st.isDirectory()||(process.platform==='linux'&&(st.uid!==c.foremanUid||(st.mode&0o077)))){
    if(process.platform==='linux'&&st.uid===0){fs.chownSync(directory,c.foremanUid,c.foremanGid);fs.chmodSync(directory,0o700);}
    else throw fail('E_PUSH_DIRECTORY');
  }
  return {command:c.foremanPython,args:['-m','harmony_delivery.signing.push_setup'],
    input:{op,...payload,directory,configPath:'/etc/harmony-node/agc-signing.json'},options:{shell:false,
      uid:c.foremanUid,gid:c.foremanGid,cwd:c.foremanHome,stdio:['pipe','pipe','ignore'],
      env:{HOME:c.foremanHome,PATH:'/usr/bin:/bin',LANG:'C.UTF-8',PYTHONDONTWRITEBYTECODE:'1',
        PYTHONPATH:path.join(c.repoRoot,'src/public/delivery')}}};
}
async function execute(c,op,payload){
  const spec=invocation(c,op,payload);
  return new Promise((resolve,reject)=>{
    let out='',done=false;const child=spawn(spec.command,spec.args,spec.options);
    const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(fail('E_PUSH_OUTCOME_UNCERTAIN'));},180000);
    child.stdout.on('data',b=>{out+=b.toString();if(Buffer.byteLength(out)>32768){child.kill();finish(fail('E_PUSH_OUTPUT'));}});
    child.on('error',()=>finish(fail('E_PUSH_EXECUTOR')));
    child.on('close',code=>{let r;try{r=JSON.parse(out);}catch{return finish(fail('E_PUSH_OUTPUT'));}
      if(code!==0||r?.ok!==true)return finish(fail(/^E_[A-Z0-9_]{1,60}$/.test(r?.error?.code||'')?r.error.code:'E_PUSH_SETUP'));
      finish(null,r.data);});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(spec.input));
  });
}
module.exports={invocation,execute};
