'use strict';
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const path = require('node:path');
const { httpsUrl, subpath, SandboxRunner } = require('./index');
const { checkedPatch } = require('./remote_identity');
const {checkedInspectRequest,checkedInspectResult}=require('./remote_inspect');
const err = (code, message) => Object.assign(new Error(message), { code });
function descriptor(project) {
  if (!project || typeof project !== 'object' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(project.commit || '')) throw err('E_PROJECT_INPUT','源码版本无效。');
  if (project.access !== undefined) throw err('E_SOURCE_AUTH','远程源码执行器不支持私仓授权。');
  const repository=httpsUrl(project.repository,true);
  if (!['github.com','gitee.com','gitcode.com'].includes(new URL(repository).hostname.toLowerCase())) throw err('E_SOURCE_HOST','当前源码获取仅支持已配置的可信代码托管站点。');
  return {repository,commit:project.commit,subPath:subpath(project.subPath || '')};
}
class RemoteSandboxRunner {
  constructor({ python = process.platform === 'win32' ? 'py' : 'python3', request, streamRequest, spawnStream, streamTimeoutMs = 760000 } = {}) {
    this.python = python; this.request = request || (payload => this.#call(payload));
    this.streamRequest = streamRequest || ((payload,onFrame) => this.#stream(payload,onFrame));
    this.spawnStream = spawnStream || spawn;
    this.streamTimeoutMs = streamTimeoutMs;
  }
  async inspect(project,{permissionsDeclared=true}={}) {
    const source=descriptor(project);
    if(typeof permissionsDeclared!=='boolean' || !Array.isArray(project.permissions) && permissionsDeclared ||
        project.permissions!==undefined && (!Array.isArray(project.permissions) || project.permissions.length>50 ||
          project.permissions.some(p=>typeof p!=='string' || !p.trim() || p.length>150 || /[\u0000-\u001f]/.test(p))) ||
        project.license!==undefined && (typeof project.license!=='string' || project.license.length>100 || /[\u0000-\u001f]/.test(project.license)))
      throw err('E_PROJECT_INPUT','源码声明字段无效。');
    const declarations={permissionsDeclared,license:project.license||'',
      ...(permissionsDeclared?{permissions:[...project.permissions]}:{})};
    const payload=checkedInspectRequest({operation:'inspect',project:source,declarations});
    return checkedInspectResult(await this.request(payload),source.commit);
  }
  async build(project) { return this.request({operation:'build',project:descriptor(project)}); }
  async inspectArchive(project,archive,{permissionsDeclared=true}={}) {
    const source=descriptor(project),declarations={permissionsDeclared,license:project.license||'',...(permissionsDeclared?{permissions:[...project.permissions]}:{})};
    checkedInspectRequest({operation:'inspect',project:source,declarations});
    return checkedInspectResult(await this.request({operation:'inspectLocalSource',project:source,declarations,archive}),source.commit);
  }
  async buildArchive(project,archive,{identityPatch,retained=false}={}) {
    const payload={operation:retained?'buildRetainedLocalSource':'buildLocalSource',project:descriptor(project),archive};
    if(identityPatch!==undefined)payload.identityPatch=checkedPatch(identityPatch);
    return this.request(payload);
  }
  async buildRetained(project,options={}) {
    if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>k!=='identityPatch'))throw err('E_SANDBOX_REQUEST','构建选项无效。');
    const payload={operation:'buildRetained',project:descriptor(project)};
    if(Object.hasOwn(options,'identityPatch'))payload.identityPatch=checkedPatch(options.identityPatch);
    return this.request(payload);
  }
  async readArtifact({artifactId,offset,length}) {
    if(!/^[a-f0-9]{64}$/.test(artifactId||'')||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<1||length>24*1024)throw err('E_SANDBOX_REQUEST','产物分块请求无效。');
    return this.request({operation:'readArtifact',artifactId,offset,length});
  }
  async deleteArtifact(artifactId) {
    if(!/^[a-f0-9]{64}$/.test(artifactId||''))throw err('E_SANDBOX_REQUEST','产物标识无效。');
    const result=await this.request({operation:'deleteArtifact',artifactId});
    if(result?.deleted!==true)throw err('E_SANDBOX_REMOTE','远端产物清理失败。');
    return result;
  }
  async streamArtifact(artifactId,onFrame) {
    if(!/^[a-f0-9]{64}$/.test(artifactId||'')||typeof onFrame!=='function')throw err('E_SANDBOX_REQUEST','产物流请求无效。');
    return this.streamRequest({operation:'streamArtifact',artifactId},onFrame);
  }
  async probe() { return this.request({operation:'probe'}); }
  async #stream(payload,onFrame) {
    const args=[...(process.platform==='win32'&&this.python==='py'?['-3']:[]),'-m','harmony_delivery.catalog_sandbox'];
    const child=this.spawnStream(this.python,args,{cwd:path.resolve(__dirname,'../../delivery'),stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false});
    const closed=new Promise(resolve=>{child.once('error',()=>resolve(-1));child.once('close',code=>resolve(code));});
    let timedOut=false,total=0n,budget=65536n,pending=Buffer.alloc(0),expire,headerSeen=false;
    const expiry=new Promise(resolve=>{expire=resolve;});
    const timer=setTimeout(()=>{timedOut=true;child.kill();expire();},this.streamTimeoutMs);
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(payload));
    try {
      for await(const chunk of child.stdout){
        total+=BigInt(chunk.length);if(headerSeen&&total>budget)throw err('E_SANDBOX_OUTPUT','产物流过大。');
        let start=0;
        for(let index=0;index<chunk.length;index++)if(chunk[index]===10){
          const segment=chunk.subarray(start,index);const line=Buffer.concat([pending,segment]);pending=Buffer.alloc(0);start=index+1;
          if(line.length<2||line.length>65536)throw err('E_SANDBOX_OUTPUT','产物流格式无效。');
          let value;try{value=JSON.parse(line.toString('utf8'));}catch{throw err('E_SANDBOX_OUTPUT','产物流格式无效。');}
          if(!value||typeof value!=='object'||Array.isArray(value))throw err('E_SANDBOX_OUTPUT','产物流格式无效。');
          if(!headerSeen&&value.type!=='error'){if(value.type!=='header'||!Number.isSafeInteger(value.bytes)||value.bytes<1)throw err('E_SANDBOX_OUTPUT','产物流头无效。');headerSeen=true;const n=BigInt(value.bytes);budget=((n+2n)/3n)*4n+((n+24575n)/24576n)*512n+65536n;if(total>budget)throw err('E_SANDBOX_OUTPUT','产物流过大。');}
          if(value.type==='error')throw err(/^E_[A-Z0-9_]{1,60}$/.test(value.code||'')?value.code:'E_SANDBOX_REMOTE','远端产物流失败。');
          await Promise.race([Promise.resolve().then(()=>onFrame(value)),expiry.then(()=>{throw err('E_SANDBOX_TIMEOUT','产物流超时。');})]);
        }
        if(start<chunk.length){pending=Buffer.concat([pending,chunk.subarray(start)]);if(pending.length>65536)throw err('E_SANDBOX_OUTPUT','产物流格式无效。');}
      }
      const code=await closed;
      if(timedOut)throw err('E_SANDBOX_TIMEOUT','产物流超时。');
      if(code!==0||pending.length)throw err('E_SANDBOX_OUTPUT','产物流中断。');
    }catch(e){child.kill();await closed;if(timedOut)throw err('E_SANDBOX_TIMEOUT','产物流超时。');if(/^E_[A-Z0-9_]{1,60}$/.test(e?.code||''))throw e;throw err('E_SANDBOX_UNAVAILABLE','产物流中断或桥不可用。');}
    finally{clearTimeout(timer);}
  }
  #call(payload) {
    return new Promise((resolve,reject) => {
      const args = [...(process.platform === 'win32' && this.python === 'py' ? ['-3'] : []),'-m','harmony_delivery.catalog_sandbox'];
      const child=spawn(this.python,args,{cwd:path.resolve(__dirname,'../../delivery'),stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false}); let data='', bytes=0,done=false;const decoder=new StringDecoder('utf8');
      const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v);};
      const timer=setTimeout(()=>{child.kill();finish(err('E_SANDBOX_TIMEOUT','远端隔离任务超时。'));}, 760000);
      child.stdout.on('data', chunk=>{bytes+=chunk.length;if(bytes>65536){child.kill();finish(err('E_SANDBOX_OUTPUT','远端响应过大。'));}else data+=decoder.write(chunk);});
      child.on('error',()=>finish(err('E_SANDBOX_UNAVAILABLE','远端隔离桥不可用。')));
      child.on('close',code=>{data+=decoder.end();try {const v=JSON.parse(data); if(code!==0||v.ok!==true){const failure=err(/^E_[A-Z0-9_]{1,60}$/.test(v.code||'')?v.code:'E_SANDBOX_REMOTE','远端隔离构建失败，请检查工作室配置或重试。');if(typeof v.diagnostic==='string'&&v.diagnostic.length<=4000)failure.diagnostic=v.diagnostic;throw failure;} finish(null,v.result);}catch(e){finish(e.code?e:err('E_SANDBOX_REMOTE','远端隔离响应无效。'));}});
      child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(payload));
    });
  }
}
class PrivateSourceRunner {
  constructor({remote=new RemoteSandboxRunner(),source,authorizeSource,ownerId,deviceId}={}){this.remote=remote;this.source=source||new SandboxRunner({authorizeSource});this.ownerId=ownerId;this.deviceId=deviceId;}
  scoped(project){if(!project.access)return project;const access={...project.access};delete access.mode;if(!access.ownerId)access.ownerId=this.ownerId;if(!access.deviceId)access.deviceId=this.deviceId;if(access.ownerId!==this.ownerId||access.deviceId!==this.deviceId)throw err('E_SOURCE_AUTH','源码访问作用域不一致。');return {...project,access};}
  async use(project,run){if(!project.access)return run(null,project);const scoped=this.scoped(project),clean={...project};delete clean.access;return this.source.withArchive(scoped,archive=>run(archive,clean));}
  inspect(project,options){return this.use(project,(archive,p)=>archive?this.remote.inspectArchive(p,archive,options):this.remote.inspect(p,options));}
  build(project){return this.use(project,(archive,p)=>archive?this.remote.buildArchive(p,archive):this.remote.build(p));}
  buildRetained(project,options={}){return this.use(project,(archive,p)=>archive?this.remote.buildArchive(p,archive,{...options,retained:true}):this.remote.buildRetained(p,options));}
  readArtifact(input){return this.remote.readArtifact(input);} deleteArtifact(id){return this.remote.deleteArtifact(id);} streamArtifact(id,callback){return this.remote.streamArtifact(id,callback);} probe(){return this.remote.probe();}
}
module.exports={RemoteSandboxRunner,PrivateSourceRunner};
