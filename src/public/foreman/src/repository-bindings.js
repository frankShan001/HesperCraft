'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const fail=(code,message)=>Object.assign(new Error(message),{code});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const subPath=v=>typeof v==='string'&&v.length<=500&&(!v||v.split('/').every(x=>/^[A-Za-z0-9._-]+$/.test(x)&&x!=='.'&&x!=='..'&&x.toLowerCase()!=='.git'));
const branch=v=>typeof v==='string'&&v.length<=200&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v)&&!v.includes('..')&&!v.includes('//')&&!v.endsWith('/')&&!v.endsWith('.lock');
const clone=x=>structuredClone(x);
class RepositoryBindings {
  constructor({directory,registry,repositoryLookup,resolveHead}={}) {
    if(!directory||!registry||typeof repositoryLookup!=='function')throw fail('E_REPOSITORY_CONFIG','仓库关联服务不可用。');
    this.directory=path.resolve(directory);this.registry=registry;this.repositoryLookup=repositoryLookup;this.resolveHead=resolveHead;this.tail=Promise.resolve();
  }
  read() {
    try {
      const st=fs.lstatSync(this.directory);if(!st.isDirectory()||st.isSymbolicLink())throw Error();
      const file=path.join(this.directory,'bindings.json'),stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>1024*1024)throw Error();
      const data=JSON.parse(fs.readFileSync(file,'utf8'));if(!data||data.version!==1||!Array.isArray(data.items))throw Error();return data;
    } catch(e) {if(e.code==='ENOENT')return {version:1,items:[]};throw fail('E_REPOSITORY_STORAGE','仓库关联台账不可用。');}
  }
  write(data) {
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});const st=fs.lstatSync(this.directory);
    if(!st.isDirectory()||st.isSymbolicLink())throw fail('E_REPOSITORY_STORAGE','仓库关联台账不可用。');
    const file=path.join(this.directory,'bindings.json'),temp=path.join(this.directory,'.bindings-'+crypto.randomBytes(16).toString('hex'));
    try {const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(data)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);}
    catch {try{fs.unlinkSync(temp);}catch{}throw fail('E_REPOSITORY_STORAGE','仓库关联台账保存失败。');}
  }
  get(appId,scope) {
    if(!id(appId)||!id(scope?.ownerId)||!id(scope?.deviceId))throw fail('E_REPOSITORY_INPUT','仓库关联参数无效。');
    this.registry.get(appId,scope);
    const item=this.read().items.find(x=>x.ownerId===scope.ownerId&&x.deviceId===scope.deviceId&&x.appId===appId);
    return item?clone(item):null;
  }
  async bind(scope,input) {
    const action=async()=>{
      if(!id(scope?.ownerId)||!id(scope?.deviceId)||!id(input?.appId)||!id(input.accountId)||!['github','gitcode','gitee'].includes(input.platform)||!id(String(input.repositoryId||''))||!subPath(input.subPath)||!branch(input.branch))throw fail('E_REPOSITORY_INPUT','仓库关联参数无效。');
      this.registry.get(input.appId,scope);
      const repo=await this.repositoryLookup({ownerId:scope.ownerId,accountId:input.accountId,platform:input.platform,repositoryId:String(input.repositoryId),fullName:input.fullName});
      if(!repo||String(repo.id)!==String(input.repositoryId)||typeof repo.fullName!=='string'||!/^[-A-Za-z0-9_.]+\/[-A-Za-z0-9_.]+$/.test(repo.fullName))throw fail('E_REPOSITORY_IDENTITY','无法核验仓库身份。');
      const data=this.read(),existing=data.items.find(x=>x.ownerId===scope.ownerId&&x.deviceId===scope.deviceId&&x.appId===input.appId);
      if(existing&&(existing.platform!==input.platform||existing.repositoryId!==String(input.repositoryId)||existing.subPath!==input.subPath||existing.branch!==input.branch))throw fail('E_REPOSITORY_BINDING_EXISTS','应用已关联其他仓库、工程目录或分支。');
      const other=data.items.find(x=>x.ownerId===scope.ownerId&&x.deviceId===scope.deviceId&&x.appId!==input.appId&&x.platform===input.platform&&x.repositoryId===String(input.repositoryId)&&x.subPath===input.subPath);
      if(other)throw fail('E_REPOSITORY_BINDING_EXISTS','该仓库工程已关联其他应用。');
      const syncCommit=existing?existing.syncCommit:(typeof this.resolveHead==='function'?await this.resolveHead({ownerId:scope.ownerId,accountId:input.accountId,platform:input.platform,repositoryId:String(input.repositoryId)},repo,input.branch):null);
      const item={ownerId:scope.ownerId,deviceId:scope.deviceId,appId:input.appId,platform:input.platform,accountId:input.accountId,repositoryId:String(input.repositoryId),fullName:repo.fullName,subPath:input.subPath,branch:input.branch,syncCommit,...(existing?.managedFiles?{managedFiles:existing.managedFiles}:{}),...(existing?.syncUpdatedAt?{syncUpdatedAt:existing.syncUpdatedAt}:{}),...(existing?.lastInstalledTaskId?{lastInstalledTaskId:existing.lastInstalledTaskId}:{})};
      if(existing)data.items[data.items.indexOf(existing)]=item;else data.items.push(item);this.write(data);return clone(item);
    };
    const pending=this.tail.then(action,action);this.tail=pending.catch(()=>{});return pending;
  }
  async recordSync(scope,expected,commit,managedFiles) {
    const action=()=>{if(!/^[a-f0-9]{40,64}$/.test(commit||'')||managedFiles!==undefined&&(!Array.isArray(managedFiles)||managedFiles.some(x=>typeof x!=='string'||!subPath(x))))throw fail('E_REPOSITORY_INPUT','源码提交无效。');const data=this.read(),item=data.items.find(x=>x.ownerId===scope.ownerId&&x.deviceId===scope.deviceId&&x.appId===expected.appId);if(!item||JSON.stringify(item)!==JSON.stringify(expected))throw fail('E_REPOSITORY_CONFLICT','仓库关联已变化。');item.syncCommit=commit;item.syncUpdatedAt=Math.max(Date.now(),(item.syncUpdatedAt||0)+1);if(managedFiles)item.managedFiles=managedFiles;this.write(data);return clone(item);};
    const pending=this.tail.then(action,action);this.tail=pending.catch(()=>{});return pending;
  }
  async recordInstalled(scope,expected,commit,managedFiles,taskId,completedAt) {
    const action=()=>{if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit||'')||!id(taskId)||!Number.isSafeInteger(completedAt)||completedAt<1||!Array.isArray(managedFiles)||managedFiles.some(x=>typeof x!=='string'||!subPath(x)))throw fail('E_REPOSITORY_INPUT','源码提交无效。');const data=this.read(),item=data.items.find(x=>x.ownerId===scope.ownerId&&x.deviceId===scope.deviceId&&x.appId===expected.appId);if(!item||JSON.stringify(item)!==JSON.stringify(expected))throw fail('E_REPOSITORY_CONFLICT','仓库关联已变化。');if(item.lastInstalledTaskId===taskId||item.syncUpdatedAt>=completedAt)return clone(item);item.syncCommit=commit;item.managedFiles=managedFiles;item.lastInstalledTaskId=taskId;item.syncUpdatedAt=completedAt;this.write(data);return clone(item);};
    const pending=this.tail.then(action,action);this.tail=pending.catch(()=>{});return pending;
  }
}
module.exports={RepositoryBindings};
