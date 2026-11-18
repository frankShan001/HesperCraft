'use strict';
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {LocalBuildRunner}=require('./pipeline-adapters');
const {installedExternalSource}=require('./source-provenance');

const REPO=path.resolve(__dirname,'../../../..');
const DEFAULT_TEMPLATE=path.join(__dirname,'../templates/personal-tool');
const repoPath=value=>path.isAbsolute(value)?value:path.resolve(REPO,value);
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const fail=(code,message)=>Object.assign(new Error(message),{code});
const allowedTop=new Set(['AppScope','entry','hvigor','hvigorfile.ts','oh-package.json5','oh-package-lock.json5','build-profile.json5']);
const skipped=new Set(['build','.hvigor','oh_modules','.git','.idea','certs','material','local','__pycache__','.tool-logs']);
function copyTemplate(source,target,root=true) {
  for(const item of fs.readdirSync(source,{withFileTypes:true})) {
    if(root&&!allowedTop.has(item.name)||skipped.has(item.name)||/\.(?:hap|app|log|flow|p7b|p12|cer)$/i.test(item.name)) continue;
    const from=path.join(source,item.name),to=path.join(target,item.name);
    const stat=fs.lstatSync(from);
    if(stat.isSymbolicLink()) throw fail('E_APP_TEMPLATE','应用模板不能包含链接。');
    if(stat.isDirectory()) {fs.mkdirSync(to,{mode:0o700});copyTemplate(from,to,false);}
    else if(stat.isFile()) fs.copyFileSync(from,to);
    else throw fail('E_APP_TEMPLATE','应用模板包含特殊文件。');
  }
}
function writeJson(file,value) {fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{encoding:'utf8',mode:0o600});}
function readJson(file) {return JSON.parse(fs.readFileSync(file,'utf8'));}
function publicApp(record) {
  const result={appId:record.appId,name:record.name,bundleName:record.bundleName,
    versionCode:record.installedVersionCode||record.versionCode,
    versionName:record.installedVersionName||record.versionName,
    iconKey:'app_icon',lastTaskId:record.lastTaskId||null,sourceAvailable:record.status!=='failed',
    status:record.status,seq:record.seq,createdAt:record.createdAt,updatedAt:record.updatedAt};
  if(record.bundleType)result.bundleType=record.bundleType;
  if(validId(record.agentSessionId))result.agentSessionId=record.agentSessionId;
  if (typeof record.errorCode==='string'&&/^E_[A-Z0-9_]+$/.test(record.errorCode)) result.errorCode=record.errorCode;
  return result;
}
const PNG_HEADER=Buffer.from([137,80,78,71,13,10,26,10]);
function iconDataUri(root) {
  try {
    const base=path.resolve(root),parts=['AppScope','resources','base','media','app_icon.png'];
    if(!fs.lstatSync(base).isDirectory()||fs.lstatSync(base).isSymbolicLink()) return undefined;
    let current=base;
    for(const part of parts.slice(0,-1)) {
      current=path.join(current,part);const stat=fs.lstatSync(current);
      if(!stat.isDirectory()||stat.isSymbolicLink()) return undefined;
    }
    const file=path.join(current,parts.at(-1)),stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size<PNG_HEADER.length||stat.size>1024*1024) return undefined;
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try {
      const opened=fs.fstatSync(fd);
      if(!opened.isFile()||opened.size!==stat.size||opened.dev!==stat.dev||opened.ino!==stat.ino) return undefined;
      const bytes=Buffer.alloc(opened.size);
      if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length||!bytes.subarray(0,8).equals(PNG_HEADER)) return undefined;
      const preview=bytes.length<=4096 ? bytes : require('../../catalog/src/icon-thumbnail').thumbnailPng(bytes);
      return preview ? 'data:image/png;base64,'+preview.toString('base64') : undefined;
    } finally {fs.closeSync(fd);}
  } catch {return undefined;}
}
function page(args) {
  const afterSeq=args.afterSeq===undefined?0:args.afterSeq,limit=args.limit===undefined?12:args.limit;
  if(!Number.isSafeInteger(afterSeq)||afterSeq<0||!Number.isSafeInteger(limit)||limit<1||limit>20)
    throw fail('E_APP_PAGE','应用分页参数无效。');
  return {afterSeq,limit};
}
async function hashBaseline(file,expected){const st=await fsp.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||!Number.isSafeInteger(st.size)||st.size<1||expected&&st.size!==expected)throw fail('E_APP_IDENTITY','签名基线不可用。');const h=await fsp.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const opened=await h.stat();if(opened.ino!==st.ino||opened.dev!==st.dev||opened.size!==st.size)throw fail('E_APP_IDENTITY','签名基线不可用。');const hash=crypto.createHash('sha256'),b=Buffer.alloc(1024*1024);let offset=0;while(offset<st.size){const n=await h.read(b,0,Math.min(b.length,st.size-offset),offset);if(!n.bytesRead)throw fail('E_APP_IDENTITY','签名基线不可用。');hash.update(b.subarray(0,n.bytesRead));offset+=n.bytesRead;}const after=await h.stat();if(after.size!==st.size||after.mtimeMs!==opened.mtimeMs)throw fail('E_APP_IDENTITY','签名基线不可用。');return hash.digest('hex');}finally{await h.close();}}
async function defaultPrepare() {
  throw fail('E_APP_SIGNING_NOT_READY','请在工作室管理台配置 AGC 签名。');
}
const RETRYABLE_PRE_SIGNING=new Set(['E_SIGNING_TOOL','E_SIGNING_PROJECT','E_AUTH_REQUIRED','E_AUTH_STATUS','E_AUTH_UNKNOWN']);
function signingAttempted(project) {
  try {fs.lstatSync(path.join(project,'.factory-signing-attempted'));return true;}
  catch(error) {return error.code!=='ENOENT';}
}

class AppRegistry {
  constructor({directory,workspaceRoot,templateDir=DEFAULT_TEMPLATE,devEcoHome,prepareSigning=defaultPrepare,runner=null,device=null,store=null,legacyIdentities={},legacyScope=null}={}) {
    if(typeof directory!=='string'||typeof workspaceRoot!=='string'||typeof devEcoHome!=='string'||!devEcoHome)
      throw fail('E_APP_CONFIG','应用注册表目录、工作区或 DevEco 路径未配置。');
    this.directory=repoPath(directory);this.workspaceRoot=repoPath(workspaceRoot);
    this.appsRoot=path.join(this.workspaceRoot,'apps');this.templateDir=repoPath(templateDir);
    this.devEcoHome=repoPath(devEcoHome);this.prepareSigning=prepareSigning;
    this.runner=runner||new LocalBuildRunner({devEcoHome:this.devEcoHome});this.device=device;this.store=store;
    this.legacyIdentities=legacyIdentities;this.file=path.join(this.directory,'apps.json');this.queue=Promise.resolve();
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});fs.mkdirSync(this.appsRoot,{recursive:true,mode:0o700});
    try {
      this.data=fs.existsSync(this.file)?readJson(this.file):{version:1,seq:0,apps:[]};
      if(this.data.version!==1||!Number.isSafeInteger(this.data.seq)||!Array.isArray(this.data.apps)||
          this.data.apps.some(a=>!validId(a.appId)||!validId(a.ownerId)||!validId(a.deviceId)||
            typeof a.bundleName!=='string'||!Number.isSafeInteger(a.seq))) throw 0;
    } catch {throw fail('E_APP_REGISTRY','应用注册表损坏，请检查本机记录。');}
    if(legacyScope) this.importLegacy(legacyScope,legacyIdentities);
  }
  importLegacy(scope,identities) {
    if(!validId(scope?.ownerId)||!validId(scope?.deviceId)||!identities||typeof identities!=='object')
      throw fail('E_APP_CONFIG','既有应用映射无效。');
    for(const [appId,definition] of Object.entries(identities)) {
      if(!validId(appId)||typeof definition?.bundleName!=='string'||
          !Number.isSafeInteger(definition.versionCode)||definition.versionCode<1||
          typeof definition.versionName!=='string'||typeof definition.buildProfilePath!=='string'||
          !definition.buildProfilePath||!/^[a-f0-9]{64}$/.test(definition.certSha256||''))
        throw fail('E_APP_CONFIG','既有应用映射缺少可核验的身份。');
      const previous=this.data.apps.find(a=>a.appId===appId&&a.ownerId===scope.ownerId&&a.deviceId===scope.deviceId);
      if(previous) {
        if(!previous.legacy||previous.bundleName!==definition.bundleName||previous.certSha256!==definition.certSha256)
          throw fail('E_APP_CONFIG','既有应用身份与注册表不一致。');
        continue;
      }
      const now=new Date().toISOString();
      this.data.apps.push({appId,ownerId:scope.ownerId,deviceId:scope.deviceId,
        bundleName:definition.bundleName,name:definition.name||'既有实验应用',
        versionCode:definition.versionCode,versionName:definition.versionName,
        templateDir:definition.templateDir||this.templateDir,buildProfilePath:definition.buildProfilePath,
        certSha256:definition.certSha256,legacy:true,status:'ready',createdAt:now,updatedAt:now,seq:++this.data.seq});
      this.save();
    }
  }
  save() {
    const tmp=path.join(this.directory,'.apps-'+crypto.randomBytes(12).toString('hex')+'.tmp');
    try {const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(this.data));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,this.file);}
    catch {try{fs.unlinkSync(tmp);}catch{}throw fail('E_APP_REGISTRY_WRITE','无法保存应用注册表。');}
  }
  scoped(appId,scope) {
    if(!validId(scope?.ownerId)||!validId(scope?.deviceId)||!validId(appId)) throw fail('E_APP_SCOPE','应用身份无效。');
    const record=this.data.apps.find(a=>a.appId===appId&&a.ownerId===scope.ownerId&&a.deviceId===scope.deviceId);
    if(!record) throw fail('E_APP_NOT_FOUND','应用不存在或无权访问。');
    return record;
  }
  view(record) {
    const out=publicApp(record);
    let icon=iconDataUri(record.legacy?repoPath(record.templateDir):path.join(this.appsRoot,record.appId));
    if(icon) out.iconDataUri=icon;
    const tasks=this.store?.list(record.ownerId,record.deviceId)||[];
    const successful=tasks.filter(task=>{
      if(task.state!=='succeeded') return false;
      const result=task.result;
      return task.appId===record.appId&&(!result?.appId||result.appId===record.appId)&&
        result?.bundleName===record.bundleName&&Number.isSafeInteger(result.versionCode)&&
        result.versionCode>0&&typeof result.versionName==='string'&&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(result.versionName);
    }).sort((a,b)=>b.result.versionCode-a.result.versionCode||b.seq-a.seq);
    const latest=successful[0];
    if(latest&&latest.result.versionCode>=out.versionCode) {
      out.versionCode=latest.result.versionCode;out.versionName=latest.result.versionName;out.lastTaskId=latest.taskId;
    }
    out.sourceAvailable=!!(latest&&latest.result.versionCode===out.versionCode&&
      (typeof this.store.canImprove==='function'?this.store.canImprove(latest):false));
    if(latest&&latest.result.versionCode===out.versionCode&&latest.result.versionName===out.versionName) {
      const sourceRef=installedExternalSource(latest,{appId:record.appId,bundleName:out.bundleName,
        versionCode:out.versionCode,versionName:out.versionName});
      if(sourceRef) {out.origin='external';out.sourceRef=sourceRef;}
    }
    if(latest?.workspace && ['create','improve'].includes(latest.kind) && !out.sourceRef) {
      const actual=iconDataUri(latest.workspace);
      if (actual) { icon=actual; out.iconDataUri=actual; }
    }
    if(latest?.kind==='workspace_install' && latest.artifact?.iconDataUri) {
      icon=latest.artifact.iconDataUri;out.iconDataUri=icon;
    }
    if(icon)out.iconKind=out.origin!=='external'&&icon===iconDataUri(DEFAULT_TEMPLATE)?'template':'custom';
    return out;
  }
  list(scope,args={}) {
    if(!validId(scope?.ownerId)||!validId(scope?.deviceId)) throw fail('E_APP_SCOPE','应用身份无效。');
    const {afterSeq,limit}=page(args);
    if(args.query!==undefined&&(typeof args.query!=='string'||args.query.length>100))
      throw fail('E_APP_PAGE','应用搜索条件无效。');
    const query=(args.query||'').trim().toLocaleLowerCase();
    const all=this.data.apps.filter(a=>a.ownerId===scope.ownerId&&a.deviceId===scope.deviceId&&a.seq>afterSeq&&
      (!query||a.name.toLocaleLowerCase().includes(query)||a.bundleName.toLocaleLowerCase().includes(query)))
      .sort((a,b)=>a.seq-b.seq);
    const items=[];
    for(const record of all.slice(0,limit)) {
      const item=this.view(record),candidate=[...items,item];
      if(items.length&&Buffer.byteLength(JSON.stringify({items:candidate,nextCursor:item.seq,hasMore:true}),'utf8')>18000) break;
      items.push(item);
    }
    return {items,nextCursor:items.at(-1)?.seq||afterSeq,hasMore:all.length>items.length};
  }
  get(appId,scope) {return this.view(this.scoped(appId,scope));}
  bindAgentSession(appId,scope,sessionId) {
    if(!validId(sessionId))throw fail('E_APP_SCOPE','会话身份无效。');
    const record=this.scoped(appId,scope);
    if(record.agentSessionId!==sessionId)this.update(record,{agentSessionId:sessionId});
  }
  agentList(scope) {
    if(!validId(scope?.ownerId)||!validId(scope?.deviceId))throw fail('E_APP_SCOPE','应用身份无效。');
    return {items:this.data.apps.filter(a=>a.ownerId===scope.ownerId&&a.deviceId===scope.deviceId).map(a=>({
      appId:a.appId,name:a.name,bundleName:a.bundleName,versionCode:a.installedVersionCode||a.versionCode,
      versionName:a.installedVersionName||a.versionName,status:a.status,
      installation:a.installedVersionCode?'previously_verified':'not_verified'}))};
  }
  isSigningReady() {return this.prepareSigning !== defaultPrepare &&
    (typeof this.prepareSigning.isReady!=='function'||this.prepareSigning.isReady()===true);}
  versions(appId,scope,args={}) {
    this.scoped(appId,scope);
    const {afterSeq,limit}=page(args);
    const record=this.scoped(appId,scope);
    const all=(this.store?.list(scope.ownerId,scope.deviceId,afterSeq)||[]).filter(t=>t.state==='succeeded'&&
      t.appId===appId&&(!t.result?.appId||t.result.appId===appId)&&
      t.result?.bundleName===record.bundleName&&Number.isSafeInteger(t.result?.versionCode)&&
      typeof t.result?.versionName==='string').sort((a,b)=>a.seq-b.seq);
    const items=all.slice(0,limit).map(t=>{
      const item={taskId:t.taskId,versionCode:t.result.versionCode,
        versionName:t.result.versionName,bundleName:t.result.bundleName,at:t.updatedAt,seq:t.seq};
      const sourceRef=installedExternalSource(t,{appId,bundleName:item.bundleName,
        versionCode:item.versionCode,versionName:item.versionName});
      if(sourceRef) {item.origin='external';item.sourceRef=sourceRef;}
      return item;
    });
    return {items,nextCursor:items.at(-1)?.seq||afterSeq,hasMore:all.length>limit};
  }
  update(record,patch) {Object.assign(record,patch,{seq:++this.data.seq,updatedAt:new Date().toISOString()});this.save();}
  async create({ownerId,deviceId,name,requestId,reuseExistingName=false,bundleType='app'}) {
    const action=async()=>{
      if(!validId(ownerId)||!validId(deviceId)||!validId(requestId)||typeof name!=='string'||
          !name.trim()||name.length>60||/[\u0000-\u001f]/.test(name)||!['app','atomicService'].includes(bundleType)) throw fail('E_APP_INPUT','应用名称或请求标识无效。');
      const previous=this.data.apps.find(a=>a.ownerId===ownerId&&a.deviceId===deviceId&&a.requestId===requestId);
      if(previous) {
        if((previous.bundleType||'app')!==bundleType)throw fail('E_APP_REQUEST_CONFLICT','请求标识的应用类型不一致。');
        if(!reuseExistingName && previous.name!==name.trim()) throw fail('E_APP_REQUEST_CONFLICT','请求标识已用于其他应用。');
        return this.view(previous);
      }
      const appId='app-'+crypto.randomBytes(8).toString('hex');
      const bundleName=(bundleType==='atomicService'?'com.harmonyfactory.app.a':'com.hespercraft.generated.a')+appId.slice(4);
      const project=path.join(this.appsRoot,appId),now=new Date().toISOString();
      const record={appId,bundleName,name:name.trim(),ownerId,deviceId,requestId,createdAt:now,updatedAt:now,
        versionCode:1000001,versionName:'1.0.1',status:'draft',seq:++this.data.seq};
      if(bundleType==='atomicService')record.bundleType=bundleType;
      this.data.apps.push(record);this.save();
      try {
        fs.mkdirSync(project,{mode:0o700});copyTemplate(this.templateDir,project);
        const definition={version:1,appId,bundleName,name:record.name,createdAt:now};
        if(bundleType==='atomicService')definition.bundleType=bundleType;
        writeJson(path.join(project,'app-definition.json'),definition);
        const appFile=path.join(project,'AppScope/app.json5'),app=readJson(appFile);
        app.app.bundleName=bundleName;app.app.versionCode=1000001;app.app.versionName='1.0.1';
        if(bundleType==='atomicService') {
          app.app.bundleType=bundleType;
          const moduleFile=path.join(project,'entry/src/main/module.json5'),module=readJson(moduleFile);
          module.module.installationFree=true;writeJson(moduleFile,module);
        }
        writeJson(appFile,app);
        const stringsFile=path.join(project,'AppScope/resources/base/element/string.json'),strings=readJson(stringsFile);
        const label=strings.string.find(item=>item.name==='app_name');if(!label) throw Error();label.value=record.name;writeJson(stringsFile,strings);
        const entryFile=path.join(project,'entry/src/main/resources/base/element/string.json'),entry=readJson(entryFile);
        if(!Array.isArray(entry.string)) throw Error();
        const labels={module_desc:record.name,EntryAbility_desc:record.name+'应用',EntryAbility_label:record.name};
        for(const [key,value] of Object.entries(labels)) {
          const item=entry.string.find(value=>value?.name===key);if(!item) throw Error();item.value=value;
        }
        writeJson(entryFile,entry);
        return this.view(record);
      } catch(error) {
        this.update(record,{status:'failed',errorCode:typeof error.code==='string'&&/^E_[A-Z0-9_]+$/.test(error.code)?error.code:'E_APP_PREPARE'});
        throw fail(record.errorCode,'新应用准备未完成，请检查本机签名或构建诊断；不会重复生成该身份。');
      }
    };
    const pending=this.queue.then(action,action);this.queue=pending.catch(()=>{});return pending;
  }
  async ensureIdentity(appId,scope,onStage=()=>{},source={kind:'created'}) {
    const action=async()=>{
    const record=this.scoped(appId,scope);
    if(record.legacy) return {templateDir:repoPath(record.templateDir),buildProfilePath:repoPath(record.buildProfilePath),
      bundleName:record.bundleName,versionCode:record.versionCode,versionName:record.versionName,
      certSha256:record.certSha256};
    if(record.status==='draft'||record.status==='preparing') {
      if (!this.isSigningReady()) {
        if (signingAttempted(path.join(this.appsRoot,appId)))
          throw fail('E_APP_SIGNING_UNCERTAIN','签名准备状态尚未确认，请核对现有材料。');
        if (record.errorCode!=='E_APP_SIGNING_NOT_READY') this.update(record,{errorCode:'E_APP_SIGNING_NOT_READY'});
        throw Object.assign(fail('E_APP_SIGNING_NOT_READY','新应用独立签名尚未就绪；应用草稿已保留，请先完成云端签名配置。'),{configurationWait:true});
      }
      const project=path.join(this.appsRoot,appId);
      if(record.status==='preparing') {
        if(typeof this.prepareSigning.recover!=='function')
          throw fail('E_APP_SIGNING_UNCERTAIN','签名准备状态尚未确认，请核对现有材料。');
        await this.prepareSigning.recover({project,devecoHome:this.devEcoHome,appId,bundleName:record.bundleName,source,...(record.bundleType?{bundleType:record.bundleType}:{})});
      } else this.update(record,{status:'preparing'});
      try {
        await onStage('signing_identity');
        const prepared=await this.prepareSigning({project,devecoHome:this.devEcoHome,appId,bundleName:record.bundleName,source,...(record.bundleType?{bundleType:record.bundleType}:{})});
        if(prepared?.status!=='prepared') throw fail('E_APP_SIGNING','签名准备未完成。');
        if(record.bundleType==='atomicService') {
          const assigned=prepared.bundleName,definition=readJson(path.join(project,'app-definition.json')),
            app=readJson(path.join(project,'AppScope/app.json5'));
          if(prepared.bundleType!=='atomicService'||!/^com\.atomicservice\.[0-9]{8,32}$/.test(assigned||'')||
              definition.bundleName!==assigned||definition.bundleType!=='atomicService'||app.app?.bundleName!==assigned||app.app.bundleType!=='atomicService'||
              this.data.apps.some(a=>a.appId!==appId&&a.bundleName===assigned))throw fail('E_APP_IDENTITY','AGC 元服务身份与工程不一致。');
          if(record.bundleName!==assigned)this.update(record,{bundleName:assigned});
        }
        await onStage('building_identity');
        const identity={bundleName:record.bundleName,versionCode:record.versionCode,versionName:record.versionName,...(record.bundleType?{bundleType:record.bundleType}:{})};
        const built=await this.runner.build({workspace:project,identity});
        await onStage('verifying_identity');
        const verified=await this.runner.verifySignedHap({hapPath:built.hapPath,workspace:project,identity});
        if(!verified?.verified||verified.bundleName!==record.bundleName||verified.versionCode!==record.versionCode||
            verified.versionName!==record.versionName||(record.bundleType&&verified.bundleType!==record.bundleType)||!/^[a-f0-9]{64}$/.test(verified.certSha256||''))
          throw fail('E_APP_VERIFY','空模板构建的签名身份无法核对。');
        this.update(record,{status:'ready',certSha256:verified.certSha256,errorCode:null});
      } catch(error) {
        const code=typeof error.code==='string'&&/^E_[A-Z0-9_]+$/.test(error.code)?error.code:'E_APP_PREPARE';
        const retryable=(RETRYABLE_PRE_SIGNING.has(code)||error.retryable===true)&&!signingAttempted(project);
        this.update(record,{status:retryable?'draft':'failed',errorCode:code});
        const failure=fail(!retryable && code==='E_APP_SIGNING_NOT_READY' ? 'E_APP_SIGNING_UNCERTAIN' : code,retryable?'签名前置条件未满足；修复后可沿用此应用身份重试。':'应用身份准备未完成；请核对现有材料，不会再次自动生成。');
        if (retryable && ['E_APP_SIGNING_NOT_READY','E_DEVICE_OFFLINE','E_DEVICE_IDENTITY','E_SIGNING_MATERIAL'].includes(code)) failure.configurationWait=true;
        throw failure;
      }
    }
    if(record.status==='failed'&&/^E_[A-Z0-9_]+$/.test(record.errorCode||''))throw fail(record.errorCode,'此应用的签名准备未完成。请先核对工作室中的原始失败原因；已有身份和材料保留，不会重复创建。');
    if(record.status!=='ready'||!/^[a-f0-9]{64}$/.test(record.certSha256||'')) throw fail('E_APP_IDENTITY','应用签名身份尚未完成本机核验。');
    const project=path.join(this.appsRoot,appId),definition=readJson(path.join(project,'app-definition.json'));
    if(definition.version!==1||definition.appId!==appId||definition.bundleName!==record.bundleName||definition.name!==record.name||(definition.bundleType||'app')!==(record.bundleType||'app'))
      throw fail('E_APP_IDENTITY','应用工程身份记录已变化。');
    const app=readJson(path.join(project,'AppScope/app.json5'));
    if(app.app?.bundleName!==record.bundleName) throw fail('E_APP_IDENTITY','应用工程包名已变化。');
    const profile=path.join(project,'build-profile.json5');
    if(!fs.statSync(profile).isFile()||fs.lstatSync(profile).isSymbolicLink()) throw fail('E_APP_IDENTITY','应用签名配置不可用。');
    if(require('./device-context').current())await this.prepareSigning.expand?.({appId,devecoHome:this.devEcoHome});
    return {templateDir:project,buildProfilePath:profile,bundleName:record.bundleName,displayName:record.name,
      versionCode:record.versionCode,versionName:record.versionName,certSha256:record.certSha256,...(record.bundleType?{bundleType:record.bundleType}:{})};
    };
    const pending=this.queue.then(action,action);this.queue=pending.catch(()=>{});return pending;
  }
  async ensureExternalIdentity(appId,scope,onStage=()=>{},source) {
    const definition=await this.ensureIdentity(appId,scope,onStage,source);
    const action=async()=>{
      const record=this.scoped(appId,scope);
      if (record.legacy || record.externalSignUncertain || !/^app-[a-f0-9]{16}$/.test(appId) || record.status!=='ready') throw fail('E_APP_IDENTITY','外部项目必须使用独立应用身份。');
      const project=path.join(this.appsRoot,appId), parts=['entry','build','default','outputs','default','entry-default-signed.hap'];
      for (const dir of [this.workspaceRoot,this.appsRoot,project]) {const stat=await fsp.lstat(dir);if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('E_APP_IDENTITY','签名基线目录不可用。');}
      let current=project;
      for (const part of parts) {current=path.join(current,part);const st=await fsp.lstat(current);if(st.isSymbolicLink())throw fail('E_APP_IDENTITY','签名基线不可用。');}
      const baseline=current, st=await fsp.lstat(baseline);
      if (!st.isFile() || st.nlink!==1 || !Number.isSafeInteger(st.size) || st.size<1) throw fail('E_APP_IDENTITY','签名基线不可用。');
      const digest=await hashBaseline(baseline,st.size);
      const pinned=record.externalBaseline;
      if (pinned && (pinned.sha256!==digest || pinned.bytes!==st.size || pinned.bundleName!==record.bundleName || pinned.versionCode!==record.versionCode || pinned.versionName!==record.versionName || !/^[a-f0-9]{64}$/.test(pinned.appIdentifierSha256||''))) throw fail('E_APP_IDENTITY','已固定的签名基线发生变化。');
      const verified=await this.runner.verifySignedHap({hapPath:baseline,workspace:project,identity:definition});
      const after=await hashBaseline(baseline,st.size);
      if (!verified?.verified || verified.bundleName!==record.bundleName || verified.versionCode!==record.versionCode || verified.versionName!==record.versionName || verified.certSha256!==record.certSha256 || (record.bundleType && verified.bundleType!==record.bundleType) || !/^[a-f0-9]{64}$/.test(verified.appIdentifierSha256||'') || after!==digest || (pinned && verified.appIdentifierSha256!==pinned.appIdentifierSha256)) throw fail('E_APP_IDENTITY','签名基线核验失败。');
      if (!pinned) this.update(record,{externalBaseline:{sha256:digest,bytes:st.size,bundleName:record.bundleName,versionCode:record.versionCode,versionName:record.versionName,appIdentifierSha256:verified.appIdentifierSha256}});
      return {...definition,baselinePath:baseline,baselineSha256:digest,appIdentifierSha256:verified.appIdentifierSha256};
    };
    const pending=this.queue.then(action,action);this.queue=pending.catch(()=>{});return pending;
  }
  async ensureBoundRepositoryIdentity(appId,scope,onStage=()=>{},source,binding) {
    const record=this.scoped(appId,scope), access=source?.access;
    let repository;try {repository=new URL(source.repository);} catch {throw fail('E_APP_IDENTITY','仓库来源无效。');}
    if(record.status!=='ready'||record.legacy||!binding||binding.appId!==appId||!access||
       binding.platform!==access.platform||binding.accountId!==access.accountId||
       binding.repositoryId!==access.repositoryId||binding.subPath!==source.subPath||
       repository.hostname!==({github:'github.com',gitcode:'gitcode.com'})[binding.platform]||
       repository.pathname.replace(/^\//,'').replace(/\/$/,'').replace(/\.git$/,'')!==binding.fullName)
      throw fail('E_APP_IDENTITY','仓库关联与已完成签名的应用身份不一致。');
    // A bound import may only reuse a verified identity; never prepare or
    // register a new one when the original application is not ready.
    return this.ensureExternalIdentity(appId,scope,onStage,{kind:'external',repository:source.repository,commit:source.commit,subPath:source.subPath});
  }
  async ensureNewRepositoryIdentity(appId,scope,onStage=()=>{},source) {
    const record=this.scoped(appId,scope),access=source?.access;
    if(!access||access.mode!=='first'||record.legacy||!/^app-[a-f0-9]{16}$/.test(appId))throw fail('E_APP_IDENTITY','仓库应用身份无效。');
    const key=crypto.createHash('sha256').update(JSON.stringify([scope.ownerId,scope.deviceId,access.platform,access.accountId,access.repositoryId,source.subPath,record.bundleType||'app'])).digest('hex');
    if(record.requestId!=='external-'+key)throw fail('E_APP_IDENTITY','仓库应用身份与固定来源不一致。');
    return this.ensureExternalIdentity(appId,scope,onStage,{kind:'external',repository:source.repository,commit:source.commit,subPath:source.subPath});
  }
  markExternalSigning(appId,scope,active) {
    const record=this.scoped(appId,scope);
    if (record.legacy || !/^app-[a-f0-9]{16}$/.test(appId)) throw fail('E_APP_IDENTITY','应用身份无效。');
    if (active) {if (record.externalSignUncertain) throw fail('E_EXTERNAL_SIGN_UNCERTAIN','上次签名状态未确认。');this.update(record,{externalSignUncertain:true});}
    else {if (!record.externalSignUncertain) throw fail('E_APP_IDENTITY','签名状态无效。');this.update(record,{externalSignUncertain:false});}
  }
  recordInstalled(task,result) {
    const record=this.scoped(task.appId,{ownerId:task.ownerId,deviceId:task.deviceId});
    if(result?.bundleName!==record.bundleName||!Number.isSafeInteger(result.versionCode)||
        result.versionCode<(record.installedVersionCode||record.versionCode)) throw fail('E_APP_RESULT','应用安装结果与注册身份不一致。');
    const physical=require('./device-context').current()||task.originDeviceId||task.deviceId;this.data.installations ||= [];
    const prior=this.data.installations.find(x=>x.ownerId===task.ownerId&&x.deviceId===physical&&x.appId===task.appId);
    const proof={ownerId:task.ownerId,deviceId:physical,appId:task.appId,taskId:task.taskId,bundleName:result.bundleName,versionCode:result.versionCode,versionName:result.versionName,at:new Date().toISOString()};
    if(prior)Object.assign(prior,proof);else this.data.installations.push(proof);
    this.update(record,{installedVersionCode:result.versionCode,installedVersionName:result.versionName,lastTaskId:task.taskId});
    return this.view(record);
  }
  async handle(req) {
    if(!req||!validId(req.ownerId)||!validId(req.deviceId)||!validId(req.requestId)||!req.args||typeof req.args!=='object')
      throw fail('E_REQUEST_FORMAT','应用请求无效。');
    const scope={ownerId:req.ownerId,deviceId:req.deviceId},args=req.args;
    if(req.op==='apps.new'||req.op==='apps.create') {
      if (/^(?:external-|assistant-app-)/.test(req.requestId)) throw fail('E_APP_INPUT','请求标识不可用。');
      const devices=require('./device-context');return {app:await this.create({...scope,name:args.name,requestId:devices.current()&&devices.current()!==scope.deviceId?devices.requestId(req.requestId):req.requestId})};
    }
    if(req.op==='apps.list') return this.list(scope,args);
    if(req.op==='apps.get') return {app:this.get(args.appId,scope)};
    if(req.op==='apps.open') {
      const app=this.get(args.appId,scope);
      if(app.status!=='ready'||!app.lastTaskId) throw fail('E_APP_NOT_INSTALLED','应用尚未完成已验证安装。');
      return {bundleName:app.bundleName};
    }
    if(req.op==='apps.versions') return this.versions(args.appId,scope,args);
    throw fail('E_WORKSPACE_OP','应用操作暂不可用。');
  }
}
module.exports={AppRegistry};
