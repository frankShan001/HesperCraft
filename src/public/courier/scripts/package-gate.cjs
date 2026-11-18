'use strict';
// Runs during Hvigor configuration/tasks and from the standard build entry.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const fail=code=>{throw new Error(code);};
function validVersionName(value){
 const parts=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.([1-9]\d*))?$/.exec(value||'');
 return !!parts&&value.length<=63&&Number.isSafeInteger(Number(parts[4]||0))&&Number.isSafeInteger(Number(parts[1]))&&Number(parts[2])<=11&&Number(parts[3])<=11;
}
function nextVersionName(value){
 if(!validVersionName(value))fail('E_PACKAGE_VERSION_POLICY');
 if(value.split('.').length===4){
   const parts=value.split('.');parts[3]=String(Number(parts[3])+1);
   const next=parts.join('.');if(!validVersionName(next))fail('E_PACKAGE_VERSION_POLICY');return next;
 }
 let [major,minor,patch]=value.split('.').map(Number);
 if(patch<11)patch++;else{patch=0;if(minor<11)minor++;else{minor=0;major++;}}
 const next=[major,minor,patch].join('.');if(!validVersionName(next))fail('E_PACKAGE_VERSION_POLICY');return next;
}
function projectVersion(project){
 const file=path.join(project,'AppScope/app.json5'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail('E_PACKAGE_VERSION_POLICY');
 const raw=fs.readFileSync(file,'utf8'),name=/["']?versionName["']?\s*:\s*["']([^"']+)["']/.exec(raw)?.[1],code=Number(/["']?versionCode["']?\s*:\s*(\d+)/.exec(raw)?.[1]);
 if(!validVersionName(name)||!Number.isSafeInteger(code)||code<1)fail('E_PACKAGE_VERSION_POLICY');
 const official=JSON.parse(fs.readFileSync(path.join(project,'official-version.json'),'utf8'));
 const base=name.split('.').slice(0,3).join('.');
 if(base!==official.version||!Number.isSafeInteger(official.versionCode)||official.versionCode<1)fail('E_PACKAGE_OFFICIAL_BASE');
 const fileName=path.join(project,'entry/src/main/resources/rawfile/developer-version.json');
 if(name===base){
   if(code!==official.versionCode||fs.existsSync(fileName))fail('E_PACKAGE_VERSION_POLICY');
 }else{
   const fork=JSON.parse(fs.readFileSync(fileName,'utf8'));
   if(!/^[a-f0-9]{32}$/.test(fork.lineage)||fork.versionCode!==code||fork.baseVersion!==base||fork.revision!==Number(name.split('.')[3])||code<=official.versionCode||
      !/^[a-f0-9]{40}$/.test(fork.baseCommit))fail('E_PACKAGE_FORK_BASE');
   const git=(args)=>spawnSync('git',['-C',project,...args],{encoding:'utf8',windowsHide:true});
   if(git(['merge-base','--is-ancestor',fork.baseCommit,'HEAD']).status!==0)fail('E_PACKAGE_FORK_ANCESTRY');
   const head=git(['show','HEAD:src/public/courier/AppScope/app.json5']);
   if(head.status!==0)fail('E_PACKAGE_FORK_BASE');
   const previous=JSON.parse(head.stdout).app;
   if(previous.versionName!==name&&code<=previous.versionCode)fail('E_PACKAGE_VERSION_POLICY');
   const snapshot=git(['show',fork.baseCommit+':src/public/courier/AppScope/app.json5']);
   if(snapshot.status!==0)fail('E_PACKAGE_FORK_BASE');
   const original=JSON.parse(snapshot.stdout).app;
   if(original.versionName!==base||original.versionCode!==official.versionCode)fail('E_PACKAGE_FORK_BASE');
 }
 return {name,code};
}
function projectTrust(project){
 const file=path.join(project,'entry/src/main/resources/rawfile/relay-trust.json');
 let raw,value;
 try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail('E_PACKAGE_TRUST_MISSING');raw=fs.readFileSync(file);value=JSON.parse(raw);new crypto.X509Certificate(value.ca);}
 catch{fail('E_PACKAGE_TRUST_MISSING_OR_INVALID');}
 if(value.version!==2||typeof value.host!=='string'||!value.host||!Number.isInteger(value.port)||value.port<1||value.port>65535||!value.serverName||!/^[a-fA-F0-9]{64}$/.test(value.serverCertSha256||''))fail('E_PACKAGE_TRUST_INVALID');
 return crypto.createHash('sha256').update(raw).digest('hex');
}
function run(project,args=[]){
 const version=projectVersion(project);
 const expected=projectTrust(project);
 const command=process.env.HARMONY_PYTHON||(process.platform==='win32'?'py':'python3');
 const prefix=process.platform==='win32'&&!process.env.HARMONY_PYTHON?['-3']:[];
 const result=spawnSync(command,[...prefix,path.join(__dirname,'package_gate.py'),'--project',project,...args],{shell:false,windowsHide:true,encoding:'utf8',timeout:30000,maxBuffer:128*1024});
 if(result.error||result.status!==0)fail(/^E_PACKAGE_[A-Z_]+\s*$/.test(result.stdout||'')?result.stdout.trim():'E_PACKAGE_GATE_FAILED');
 const value=JSON.parse(result.stdout);
 if(value?.verified!==true||value.trustSha256!==expected||!Array.isArray(value.packages)||
    (args.length&&!value.packages.length)||value.packages.some(p=>p.verified!==true||p.trustSha256!==expected||!/^[a-f0-9]{64}$/.test(p.sha256||'')||p.version?.name!==version.name||p.version?.code!==version.code))fail('E_PACKAGE_GATE_RESULT');
 return value;
}
function checkOutputs(project,moduleDirectory){return run(project,['--outputs',path.join(moduleDirectory,'build/default/outputs/default')]);}
module.exports={projectVersion,projectTrust,checkOutputs,run,validVersionName,nextVersionName};
if(require.main===module){try{const project=path.resolve(process.argv[2]||'.');console.log(JSON.stringify(run(project,process.argv.slice(3))));}catch(e){console.error(e.message);process.exitCode=1;}}
