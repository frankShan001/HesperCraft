'use strict';
const {httpsUrl,subpath}=require('./index');
const {checkedChecks}=require('./source-review');
const fail=code=>Object.assign(new Error(code),{code});
const METADATA=new Set(['AppScope/app.json5','entry/src/main/module.json5','README.md','LICENSE','LICENSE.txt']);
const keys=value=>value&&typeof value==='object'&&!Array.isArray(value)?Object.keys(value).sort().join(','):'';
function checkedInspectRequest(value){
  if(keys(value)!=='declarations,operation,project'||value.operation!=='inspect'||
      keys(value.project)!=='commit,repository,subPath'||
      keys(value.declarations)!=='license,permissionsDeclared'&&
      keys(value.declarations)!=='license,permissions,permissionsDeclared')throw fail('E_SANDBOX_REQUEST');
  const {project,declarations}=value;
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(project.commit||'')||
      typeof project.repository!=='string'||typeof project.subPath!=='string')throw fail('E_SANDBOX_REQUEST');
  let repository,subPath;try{repository=httpsUrl(project.repository,true);subPath=subpath(project.subPath);}
  catch{throw fail('E_SANDBOX_REQUEST');}
  if(repository!==project.repository||subPath!==project.subPath||
      !['github.com','gitee.com','gitcode.com'].includes(new URL(repository).hostname.toLowerCase()))
    throw fail('E_SANDBOX_REQUEST');
  if(typeof declarations.permissionsDeclared!=='boolean'||typeof declarations.license!=='string'||
      declarations.license.length>100||/[\u0000-\u001f]/.test(declarations.license)||
      (declarations.permissionsDeclared!==Object.hasOwn(declarations,'permissions'))||
      (declarations.permissionsDeclared&&(!Array.isArray(declarations.permissions)||
        declarations.permissions.length>50||declarations.permissions.some(item=>
          typeof item!=='string'||!item.trim()||item.length>150||/[\u0000-\u001f]/.test(item)))))
    throw fail('E_SANDBOX_REQUEST');
  if(Buffer.byteLength(JSON.stringify(value),'utf8')>8192)throw fail('E_SANDBOX_REQUEST');
  return value;
}
function checkedInspectResult(value,commit){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      keys(value)!=='checks,commit,files,installed,metadata,review'||
      value.commit!==commit||value.installed!==false||
      keys(value.review)!=='commit,status,summary'||value.review.commit!==commit||
      value.review.status!=='unreviewed'||typeof value.review.summary!=='string'||
      value.review.summary.length>500||!Array.isArray(value.files)||!Array.isArray(value.metadata)||
      value.files.length>5||value.metadata.length>5||
      Buffer.byteLength(JSON.stringify({ok:true,result:value}),'utf8')>=65536)throw fail('E_SOURCE_INSPECT');
  const seen=new Set();
  for(const item of value.metadata){
    if(keys(item)!=='bytes,path,sha256'||!METADATA.has(item.path)||seen.has(item.path)||
        !Number.isSafeInteger(item.bytes)||item.bytes<0||item.bytes>1024*1024||
        !/^[a-f0-9]{64}$/.test(item.sha256||''))throw fail('E_SOURCE_INSPECT');
    seen.add(item.path);
  }
  if(value.files.length!==seen.size||value.files.some(file=>!seen.has(file))||
      new Set(value.files).size!==value.files.length)throw fail('E_SOURCE_INSPECT');
  let checks;try{checks=checkedChecks(value.checks,commit);}catch{throw fail('E_SOURCE_INSPECT');}
  if(value.metadata.some(item=>!checks.evidence.some(sample=>sample.path===item.path&&
      sample.bytes===item.bytes&&sample.sha256===item.sha256)))throw fail('E_SOURCE_INSPECT');
  return {...value,checks};
}
module.exports={checkedInspectRequest,checkedInspectResult};
