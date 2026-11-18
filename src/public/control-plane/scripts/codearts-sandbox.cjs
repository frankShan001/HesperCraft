'use strict';
// SPDX-License-Identifier: Apache-2.0
// Base restrictions follow containers/common pkg/apparmor/apparmor_linux_template.go.
// Only the JavaScriptCore SIGPWR handshake with its own crun-stacked child is added.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const NAME='hespercraft-codearts';
const policy=`#include <tunables/global>
profile ${NAME} flags=(attach_disconnected,mediate_deleted) {
  #include <abstractions/base>
  network,
  capability,
  file,
  umount,
  signal (receive) peer=unconfined,
  signal (send,receive) peer=${NAME},
  signal (receive) peer={/usr/bin/,/usr/sbin/,}runc,
  signal (receive) peer={/usr/bin/,/usr/sbin/,}crun*,
  signal (receive) peer={/usr/bin/,/usr/sbin/,}podman,
  signal (send,receive) set=(pwr) peer="${NAME}//&crun",
  signal (send,receive) set=(pwr) peer="crun//&${NAME}",
  deny @{PROC}/* w,
  deny @{PROC}/{[^1-9],[^1-9][^0-9],[^1-9s][^0-9y][^0-9s],[^1-9][^0-9][^0-9][^0-9]*}/** w,
  deny @{PROC}/sys/[^k]** w,
  deny @{PROC}/sys/kernel/{?,??,[^s][^h][^m]**} w,
  deny @{PROC}/sysrq-trigger rwklx,
  deny @{PROC}/kcore rwklx,
  deny mount,
  deny /sys/[^f]*/** wklx,
  deny /sys/f[^s]*/** wklx,
  deny /sys/fs/[^c]*/** wklx,
  deny /sys/fs/c[^g]*/** wklx,
  deny /sys/fs/cg[^r]*/** wklx,
  deny /sys/firmware/** rwklx,
  deny /sys/kernel/security/** rwklx,
  ptrace (trace,read) peer=${NAME},
}
`;
let loaded=false;
function ensure(c){
 if(process.platform!=='linux')throw Object.assign(Error(),{code:'E_CODEARTS_SANDBOX'});
 let enabled=false;try{enabled=fs.readFileSync('/sys/module/apparmor/parameters/enabled','utf8').trim()==='Y';}catch{}if(!enabled)return [];
 if(!loaded){const root=c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work'),stat=fs.lstatSync(root);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==0||(stat.mode&0o077))throw Object.assign(Error(),{code:'E_CODEARTS_SANDBOX'});
  const file=path.join(root,'codearts-apparmor-'+crypto.randomBytes(8).toString('hex'));fs.writeFileSync(file,policy,{mode:0o600,flag:'wx'});try{const result=spawnSync('/usr/sbin/apparmor_parser',['-r',file],{encoding:'utf8',timeout:15000,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe']});if(result.error||result.status!==0)throw Object.assign(Error(),{code:'E_CODEARTS_SANDBOX'});loaded=true;}finally{fs.unlinkSync(file);}}
 return ['--security-opt','apparmor='+NAME];
}
function environment(c){
 if(!/^(?:sha256:)?[a-f0-9]{64}$/.test(c.aiImage||''))throw Object.assign(Error(),{code:'E_AI_SANDBOX_UNAVAILABLE'});
 const run=args=>{const r=spawnSync('/usr/bin/podman',args,{encoding:'utf8',timeout:30000,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe']});if(r.error)throw Object.assign(Error(),{code:'E_CODEARTS_ENVIRONMENT'});return r;};
 const probe=run(['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user',c.aiUid+':'+c.aiGid,'--entrypoint','/bin/sh',c.aiImage,'-c','test -x /usr/bin/env']);if(probe.status===0)return [];
 const root=c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work'),s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o077))throw Object.assign(Error(),{code:'E_CODEARTS_ENVIRONMENT'});
 const file=path.join(root,'env-'+c.aiImage.replace('sha256:','')),name='hm-runtime-env-'+crypto.randomBytes(8).toString('hex');
 if(!fs.existsSync(file)){const stage=file+'.'+crypto.randomBytes(8).toString('hex');const created=run(['create','--pull=never','--name',name,'--entrypoint','/bin/sh',c.aiImage]);if(created.status!==0)throw Object.assign(Error(),{code:'E_CODEARTS_ENVIRONMENT'});try{if(run(['cp',name+':/bin/busybox',stage]).status!==0)throw Object.assign(Error(),{code:'E_CODEARTS_ENVIRONMENT'});fs.chownSync(stage,0,0);fs.chmodSync(stage,0o555);fs.renameSync(stage,file);}finally{run(['rm','--force',name]);try{fs.unlinkSync(stage);}catch{}}}
 const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==0||(st.mode&0o022)||st.size<1024||st.size>16*1024*1024)throw Object.assign(Error(),{code:'E_CODEARTS_ENVIRONMENT'});
 return ['--mount',`type=bind,src=${file},dst=/usr/bin/env,ro`];
}
module.exports={ensure,environment,policy};
