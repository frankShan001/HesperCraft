'use strict';
// The HTTP caller supplies only a session and the official callback fields.
// Identity, executable and paths come exclusively from the root-owned helper config.
const path=require('node:path');
const {spawn}=require('node:child_process');
const {callbackInput}=require('../src/signing-authorizations.cjs');
const fail=code=>Object.assign(new Error(code),{code});
function invocation(c,operation,payload){
  if(!['start','status','cancel','callback','account'].includes(operation)||
    (operation!=='account'&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(payload?.id||'')))throw fail('E_SIGNING_AUTH_INPUT');
  const input={op:operation,...(operation==='account'?{}:{id:payload.id})};
  if(operation==='account'&&Object.keys(payload).length)throw fail('E_SIGNING_AUTH_INPUT');
  if(Object.keys(payload).some(k=>!['id','code','tempToken','siteId','quit'].includes(k)))throw fail('E_SIGNING_AUTH_INPUT');
  if(operation==='callback')Object.assign(input,{callback:callbackInput(Object.fromEntries(Object.entries(payload).filter(([k])=>k!=='id')))});
  else if(Object.keys(payload).some(k=>k!=='id'))throw fail('E_SIGNING_AUTH_INPUT');
  for(const key of ['repoRoot','trustedNodeBin','foremanPython','foremanHome','sdkHome','devecoCliPackageRoot','signingAuthDir'])
    if(typeof c[key]!=='string'||!path.isAbsolute(c[key]))throw fail('E_SIGNING_AUTH_UNAVAILABLE');
  if(!Number.isSafeInteger(c.foremanUid)||c.foremanUid<1||!Number.isSafeInteger(c.foremanGid)||c.foremanGid<1||
    [c.aiUid,c.installerUid].includes(c.foremanUid))throw fail('E_SIGNING_AUTH_UNAVAILABLE');
  const args=['-m','harmony_delivery.signing.login_bridge','--state-dir',c.signingAuthDir,'--deveco-home',c.sdkHome,
    '--package-root',c.devecoCliPackageRoot,'--home',c.foremanHome,'--node',path.join(c.trustedNodeBin,'node')];
  if(c.javaHome){if(!path.isAbsolute(c.javaHome))throw fail('E_SIGNING_AUTH_UNAVAILABLE');args.push('--java-home',c.javaHome);}
  return {command:c.foremanPython,args,input,options:{shell:false,uid:c.foremanUid,gid:c.foremanGid,
    cwd:c.foremanHome,stdio:['pipe','pipe','ignore'],env:{HOME:c.foremanHome,PATH:c.trustedNodeBin+':/usr/bin:/bin',
      LANG:'C.UTF-8',PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:path.join(c.repoRoot,'src/public/delivery'),
      ...(c.javaHome?{JAVA_HOME:c.javaHome}:{})}}};
}
async function execute(c,operation,payload){
  const spec=invocation(c,operation,payload);
  return new Promise((resolve,reject)=>{
    let size=0,out='',done=false;const child=spawn(spec.command,spec.args,spec.options);
    const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(value);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(fail('E_SIGNING_AUTH_TIMEOUT'));},14000);
    child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{size+=Buffer.byteLength(chunk);if(size>32768){child.kill('SIGTERM');finish(fail('E_SIGNING_AUTH_OUTPUT'));}else out+=chunk;});
    child.on('error',()=>finish(fail('E_SIGNING_AUTH_UNAVAILABLE')));
    child.on('close',code=>{let value;try{value=JSON.parse(out);}catch{return finish(fail('E_SIGNING_AUTH_OUTPUT'));}
      if(code!==0||value?.ok!==true)return finish(fail(/^E_[A-Z0-9_]{1,60}$/.test(value?.error?.code||'')?value.error.code:'E_SIGNING_AUTH_FAILED'));
      return finish(null,value.data);});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(spec.input));
  });
}
module.exports={invocation,execute};
