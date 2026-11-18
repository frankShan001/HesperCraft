'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {VersionAllocator}=require('./pipeline-adapters');
const JSON5=require('node:module').createRequire(require.resolve('../../catalog/src/source-review'))('json5');
const fail=code=>Object.assign(Error(code),{code});
const relative=v=>typeof v==='string'&&v.length<500&&v.split('/').every(p=>/^[-A-Za-z0-9_.]+$/.test(p)&&p!=='.'&&p!=='..');
async function digest(file){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);return hash.digest('hex');}
class AgentFactoryTools {
  constructor({store,registry,config,pipeline,packageDelivery,deviceGate,studioStore}){
    Object.assign(this,{store,registry,config,pipeline,packageDelivery,deviceGate,studioStore});
    this.directory=path.join(store.directory,'conversation-projects');fs.mkdirSync(this.directory,{recursive:true,mode:0o700});this.tail=Promise.resolve();
  }
  async handle(call,scope,emit){
    const devices=require('./device-context');if(devices.current()){const config=await devices.prepare(this.config);await require('./agc-signing').createAgcSigningAdapter(config).hardware();}
    if(call.name==='factory_applications')return {ok:true,...this.registry.agentList(scope)};
    const action=()=>this.run(call,scope,emit);const pending=this.tail.then(action,action);this.tail=pending.catch(()=>{});return pending;
  }
  projectFile(scope,directory){if(!relative(directory))throw fail('E_AGENT_PROJECT');const key=[scope.ownerId,scope.deviceId,scope.sessionId,directory];if(scope.studio)key.push(scope.studio.projectId,scope.studio.workspaceId);return path.join(this.directory,crypto.createHash('sha256').update(JSON.stringify(key)).digest('hex')+'.json');}
  load(file){if(!fs.existsSync(file))return null;const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>65536)throw fail('E_AGENT_PROJECT');return JSON.parse(fs.readFileSync(file,'utf8'));}
  save(file,value){const temp=file+'.'+crypto.randomBytes(6).toString('hex');fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});fs.renameSync(temp,file);}
  async seed(definition,identity){
    const files=[];let bytes=0;
    const scan=async(dir,relative='')=>{
      for(const item of await fsp.readdir(dir,{withFileTypes:true})){
        if(!relative&&!['AppScope','entry','hvigor','hvigorfile.ts','oh-package.json5','oh-package-lock.json5','oh-package-lock.json'].includes(item.name))continue;
        if(['build','oh_modules','node_modules','.hvigor','.git','local','material','certs'].includes(item.name)||/\.(?:hap|app|p7b|p12|pem|key|cer|log)$/i.test(item.name)||item.name==='local.properties'||(!relative&&item.name==='build-profile.json5'))continue;
        const name=relative?relative+'/'+item.name:item.name,full=path.join(dir,item.name);
        if(item.isSymbolicLink())throw fail('E_AGENT_SEED');
        if(item.isDirectory()){await scan(full,name);continue;}
        if(!item.isFile())throw fail('E_AGENT_SEED');
        const data=await fsp.readFile(full);bytes+=data.length;if(bytes>2*1024*1024||files.length>=250)throw fail('E_AGENT_SEED');
        let content=data;if(name==='AppScope/app.json5'){const app=JSON5.parse(data.toString());app.app.bundleName=identity.bundleName;app.app.versionCode=identity.versionCode;app.app.versionName=identity.versionName;content=Buffer.from(JSON.stringify(app,null,2));}
        files.push({path:name,contentBase64:content.toString('base64')});
      }
    };
    await scan(definition.templateDir);
    const profile=JSON5.parse(await fsp.readFile(definition.buildProfilePath,'utf8'));delete profile.app?.signingConfigs;
    for(const p of profile.app?.products||[])delete p.signingConfig;
    files.push({path:'build-profile.json5',contentBase64:Buffer.from(JSON.stringify(profile,null,2)).toString('base64')});
    files.push({path:'local.properties',contentBase64:Buffer.from('sdk.dir=/sdk/sdk\n').toString('base64')});
    return files;
  }
  async run(call,scope,emit){
    let studioProject;
    if(scope.studio){
      if(!this.studioStore)throw fail('E_STUDIO_UNAVAILABLE');
      this.studioStore.assertExecution(scope,scope.studio.executionId,scope.studio.fence);
      studioProject=this.studioStore.get(scope,scope.studio.projectId);
      if(call.args?.directory!=='project'||scope.studio.workspaceId!==this.studioStore.workspace(scope,studioProject.projectId,scope.studio.workspaceId).workspaceId)throw fail('E_STUDIO_PROJECT_SCOPE');
      if(call.args?.appId&&studioProject.appId&&call.args.appId!==studioProject.appId)throw fail('E_APP_TARGET');
      if(call.name==='harmony_project_prepare')call={...call,args:{...call.args,name:studioProject.name,...(studioProject.appId?{appId:studioProject.appId}:{})}};
      else if(!call.exported?.buildId||call.exported.projectId!==studioProject.projectId)throw fail('E_STUDIO_BUILD_RECEIPT');
    }
    const a=call.args||{},file=this.projectFile(scope,a.directory);let project=this.load(file);
    if(call.name==='harmony_project_prepare'){
      if(Object.keys(a).some(k=>!['name','directory','appId'].includes(k))||typeof a.name!=='string'||!a.name.trim()||a.name.length>60)throw fail('E_AGENT_PROJECT');
      if(project&&a.appId&&project.appId!==a.appId)throw fail('E_APP_TARGET');
      if(!project){
        const app=a.appId?this.registry.get(a.appId,scope):await this.registry.create({...scope,name:a.name,requestId:'native-project-'+path.basename(file,'.json')});
        project={appId:app.appId,directory:a.directory,reservationId:'native-'+crypto.randomUUID()};this.save(file,project);
      }
      if(studioProject)this.studioStore.bindApp(scope,studioProject.projectId,project.appId);
      const previous=this.store.findRequest?.(scope.ownerId,scope.deviceId,project.reservationId);
      if(previous&&['succeeded','failed','interrupted'].includes(previous.state)){
        if(previous.state!=='succeeded'&&previous.artifact?.installationPossible===true)throw fail('E_APP_INSTALL_UNCERTAIN');
        project.reservationId='native-'+crypto.randomUUID();delete project.identity;this.save(file,project);
      }
      this.deviceGate?.assertTaskAdmission({kind:'external_install'});
      const definition=await this.registry.ensureExternalIdentity(project.appId,scope,stage=>emit({type:'tool',toolCallId:call.id,title:'准备鸿蒙工程与签名身份',status:stage}));
      const allocator=new VersionAllocator(path.join(this.registry.appsRoot,project.appId,'version-ledger.json'));
      const identity={bundleName:definition.bundleName,...await allocator.allocate(project.appId,project.reservationId,definition)};
      project.identity=identity;this.save(file,project);
      this.registry.bindAgentSession?.(project.appId,scope,scope.sessionId);
      return {ok:true,appId:project.appId,directory:'/work/'+a.directory,identity,files:await this.seed(definition,identity),
        ...(!studioProject?{buildCommand:'cd /work/'+a.directory+' && node /sdk/hvigor/bin/hvigorw.js assembleHap --mode module -p product=default --no-daemon'}:{}),
        next:(studioProject?.source?.kind==='imported'?'':'依据应用核心用途设计符合鸿蒙规范的专属桌面图标，替换模板默认图标并配置桌面入口。')+(studioProject?'使用原生工具修改当前工程，调用 harmony_project_build 从固定源码快照进行正式构建；成功后把返回的 buildId 交给 harmony_project_install。不得提交自行指定的 HAP。':
          '直接使用原生工具修改完整工程并运行构建。出现编译错误就按真实输出修复，再构建；不要返回文件 JSON 清单。构建成功后可调用 harmony_project_install，hap 为工程内 unsigned HAP 相对路径。已有源码保留；重新准备版本后核对 AppScope/app.json5 与上述身份版本一致。')};
    }
    if(call.name!=='harmony_project_install'||Object.keys(a).some(k=>!['directory','hap','buildId'].includes(k))||!project?.identity||!call.exported||!/^[a-f0-9]{40}\.hap$/.test(call.exported.artifact||''))throw fail('E_AGENT_PROJECT');
    const previous=this.store.findRequest(scope.ownerId,scope.deviceId,project.reservationId);
    if(previous)return {ok:true,status:previous.state,appId:project.appId,next:'此版本已有签名或交付记录，请核对原结果。不会自动重复安装。'};
    this.deviceGate.assertTaskAdmission({kind:'external_install'});this.store.assertExternalAdmission({...scope,appId:project.appId});
    const source=path.join(this.store.directory,'agent-artifacts',call.exported.artifact),stat=await fsp.lstat(source);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==call.exported.bytes||await digest(source)!==call.exported.sha256)throw fail('E_AGENT_ARTIFACT');
    const definition=await this.registry.ensureExternalIdentity(project.appId,scope);
    if(definition.bundleName!==project.identity.bundleName)throw fail('E_APP_IDENTITY');
    // Identity verification can outlive a stop/restart. Recheck the writer lease
    // after that await before accepting any new signing/delivery task.
    if(studioProject)this.studioStore.assertExecution(scope,scope.studio.executionId,scope.studio.fence);
    const nativeSourceRef=studioProject?require('./studio-source').bindBuild(this.studioStore,scope,project.appId,call.exported):undefined;
    const current=this.registry.scoped(project.appId,scope);
    if(Number.isSafeInteger(current.installedVersionCode)&&project.identity.versionCode<=current.installedVersionCode)throw fail('E_IMPROVE_BASE_STALE');
    const {task}=this.store.create({...scope,sessionId:undefined,requestId:project.reservationId,kind:'workspace_install',appId:project.appId,text:'签名并交付工作区应用：'+a.directory});
    this.store.transition(task.taskId,{state:'running',stage:'signing'});
    const signedInput=path.join(this.pipeline.privateRoot,'external-native-'+crypto.randomBytes(12).toString('hex'));await fsp.mkdir(signedInput,{mode:0o700});
    const ownership={version:1,kind:'unsigned',taskId:task.taskId,nonce:crypto.randomBytes(32).toString('hex')};
    await fsp.writeFile(path.join(signedInput,'owner.json'),JSON.stringify(ownership),{mode:0o600,flag:'wx'});
    const received={path:path.join(signedInput,'entry-default-unsigned.hap'),sha256:call.exported.sha256,bytes:stat.size,ownership};await fsp.copyFile(source,received.path);
    const identity={bundleName:project.identity.bundleName,versionCode:project.identity.versionCode,versionName:project.identity.versionName};
    try{
      const signed=await this.pipeline.signPrepared({task,definition,identity,received});
      const checked=await this.pipeline.verifyPrepared({definition,identity:{...identity,bundleType:definition.bundleType},signed});
      if(!signed.verified||!checked.verified||checked.bundleName!==identity.bundleName||checked.versionCode!==identity.versionCode||checked.versionName!==identity.versionName||checked.certSha256!==definition.certSha256||definition.bundleType&&checked.bundleType!==definition.bundleType||definition.appIdentifierSha256&&checked.appIdentifierSha256!==definition.appIdentifierSha256||signed.unsignedSha256!==received.sha256||await digest(signed.path)!==signed.sha256)throw fail('E_SIGNING_VERIFY');
      const bytes=(await fsp.stat(signed.path)).size;
      this.store.transition(task.taskId,{state:'running',stage:'transferring',artifact:{path:signed.path,sha256:signed.sha256,unsignedSha256:received.sha256,...(nativeSourceRef?{nativeSourceRef}:{}),...(call.exported.iconDataUri?.length<=6022 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(call.exported.iconDataUri)?{iconDataUri:call.exported.iconDataUri}:{}),bytes,checkpointVersion:1,appId:project.appId,...identity,certSha256:definition.certSha256,installationPossible:false}},{artifactBytes:bytes});
      emit({type:'delivery',operationId:task.taskId,text:'应用已构建并签名，可下载安装。',appId:project.appId});
      if(!this.packageDelivery)throw fail('E_PACKAGE_UNAVAILABLE');
      const delivery=await this.packageDelivery.deliver({hapPath:signed.path,sha256:signed.sha256,...identity,emit:async value=>{
        const latest=this.store.get(task.taskId,scope.ownerId,scope.deviceId);
        this.store.transition(task.taskId,{state:'running',stage:value.stage,...(value.stage==='installing'?{artifact:{...latest.artifact,installationPossible:true}}:{})});
      }});
      if(delivery.receivedSha256!==signed.sha256||delivery.installedBundleName!==identity.bundleName||delivery.installedVersionCode!==identity.versionCode||delivery.installedVersionName!==identity.versionName)throw fail('E_INSTALL_VERIFY');
      this.registry.recordInstalled(task,{...identity,appId:project.appId});
      this.store.transition(task.taskId,{state:'succeeded',stage:'succeeded',result:{...identity,appId:project.appId,summary:'设备安装版本已核验。'}});
      return {ok:true,status:'installed',identity,delivery};
    }catch(error){
      const waiting=['E_PACKAGE_DOWNLOAD_PENDING','E_PACKAGE_DEVICE_OFFLINE'].includes(error.code);
      this.store.transition(task.taskId,{state:waiting?'waiting_download':'failed',stage:waiting?'waiting_download':'failed',error:{code:error.code||'E_NATIVE_DELIVERY',message:waiting?'签名包已保留，可在手机下载安装。':'签名或交付未完成，原记录与工作区保留。'}});
      if(waiting)return {ok:true,status:'waiting_download',identity,next:'手机对话中已显示安装包入口；下载校验后由用户安装。不能据此声称已经装机。'};
      throw error;
    }
  }
}
module.exports={AgentFactoryTools};
