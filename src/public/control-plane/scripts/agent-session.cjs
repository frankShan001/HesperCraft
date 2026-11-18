'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const net=require('node:net');
const {seed,exportHap}=require('../src/agent-workspace.cjs');
const {AcpClient}=require('../src/acp-client.cjs');
const {factoryToolIds}=require('../src/tool-capabilities.cjs');
const studioRuntime=require('../src/studio-runtime.cjs');
const {orientation,harmonySkill}=require('../src/conversation-guidance.cjs');
const fail=code=>Object.assign(new Error(code),{code});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);

function directory(file,uid,gid,mode=0o700) {
  if(!fs.existsSync(file)){fs.mkdirSync(file,{mode});fs.chownSync(file,uid,gid);}
  const s=fs.lstatSync(file);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(uid===0?(s.mode&0o777)!==mode:(s.mode&0o022)!==0))throw fail('E_AGENT_WORKSPACE');
}
function save(file,value){
  const temp=file+'.'+crypto.randomBytes(8).toString('hex');
  const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temp,file);
}
function read(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>65536||s.uid!==0||(s.mode&0o077))throw fail('E_AGENT_STATE');return JSON.parse(fs.readFileSync(file,'utf8'));}

async function openConversation(input,c,helpers,{emit,onControl}) {
  if(Object.keys(input).some(k=>!['op','ownerId','deviceId','sessionId','selection','history','permissionMode','resumeRequired','studio','studioCoordinator'].includes(k))||
    !id(input.ownerId)||!id(input.deviceId)||!id(input.sessionId)||!['ask','auto','full'].includes(input.permissionMode||'ask'))throw fail('E_AGENT_INPUT');
  const pairing=JSON.parse(fs.readFileSync(c.foremanPairingFile||path.join(c.foremanHome,'relay-pairing.json'),'utf8'));
  if(pairing.ownerId!==input.ownerId||pairing.deviceId!==input.deviceId)throw fail('E_AUTH_IDENTITY');
  const p=input.selection?helpers.snapshotFor(c,input.selection):helpers.profile(c);
  if(!p)throw fail('E_AI_NOT_CONFIGURED');
  // Do not silently run the old stateless, tool-disabled adapter for unsupported agents.
  if(!factoryToolIds.includes(p.toolId))throw fail('E_AGENT_PROTOCOL_UNSUPPORTED');
  if(!helpers.runtimeAllowed(c,p.toolId,p.version))throw fail('E_LOCAL_VALIDATION_REQUIRED');
  const studio=input.studio?studioRuntime.resolveContext(c,input,p.toolId):null;
  if(input.studio&&input.studioCoordinator)throw fail('E_STUDIO_CONTEXT');
  const role=studio?'worker':input.studioCoordinator===true?'coordinator':'legacy';
  const root=path.join(c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work'),'conversations');
  directory(path.dirname(root),0,0);directory(root,0,0);
  const legacyKey=crypto.createHash('sha256').update(JSON.stringify([input.ownerId,input.deviceId,input.sessionId])).digest('hex');
  const key=role==='legacy'?legacyKey:crypto.createHash('sha256').update(JSON.stringify([input.ownerId,input.deviceId,input.sessionId,studio?.context.contextId||'coordinator'])).digest('hex');
  const base=path.join(root,key);
  const migrated=role==='coordinator'&&fs.existsSync(path.join(root,legacyKey,'studio-migration.json'))?read(path.join(root,legacyKey,'studio-migration.json')):null;
  if(role==='coordinator'&&!fs.existsSync(path.join(base,p.toolId+'.json'))&&fs.existsSync(path.join(root,legacyKey,p.toolId+'.json'))&&!migrated?.newContextsExplicitlyAccepted)throw fail('E_STUDIO_MIGRATION_REQUIRED');
  if(migrated?.newContextsExplicitlyAccepted&&!fs.existsSync(path.join(base,p.toolId+'.json')))input={...input,resumeRequired:false};
  if(input.resumeRequired===true){
    try{const state=read(path.join(base,p.toolId+'.json'));if(state.sessionId!==input.sessionId||state.toolId!==p.toolId||!id(state.nativeSessionId))throw fail('E_AGENT_RESUME_UNSUPPORTED');for(const folder of [studio?.workspace.path||path.join(base,'workspace'),role==='legacy'?(p.toolId==='codearts'?path.join(base,'codearts-home'):(p.toolId==='codebuddy'?c.aiHome:path.join(path.dirname(c.aiHome),'ai-tool-homes',p.toolId))):(p.toolId==='codearts'?path.join(base,'codearts-home'):path.join(base,'home'))]){const st=fs.lstatSync(folder);if(!st.isDirectory()||st.isSymbolicLink())throw fail('E_AGENT_RESUME_UNSUPPORTED');}}catch{throw fail('E_AGENT_RESUME_UNSUPPORTED');}
  }
  directory(base,0,0);
  const lock=path.join(base,'agent.lock');
  if(fs.existsSync(lock)){
    const previous=read(lock);if(!Number.isSafeInteger(previous.pid)||previous.pid<1)throw fail('E_AGENT_STATE');
    try{process.kill(previous.pid,0);throw fail('E_AGENT_SESSION_BUSY');}catch(e){if(e.code!=='ESRCH')throw e;fs.unlinkSync(lock);}
  }
  try{const fd=fs.openSync(lock,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid}));}finally{fs.closeSync(fd);}}
  catch(e){if(e.code==='EEXIST')throw fail('E_AGENT_SESSION_BUSY');throw e;}
  const resources={};
  try {
  const work=studio?.workspace.path||path.join(base,'workspace');
  if(studio){studioRuntime.ownedTree(work,c.aiUid,c.aiGid);}else directory(work,c.aiUid,c.aiGid);
  const meta=path.join(base,p.toolId+'.json');
  let state=fs.existsSync(meta)?read(meta):null;
  if(state&&(state.toolId!==p.toolId||state.sessionId!==input.sessionId))throw fail('E_AGENT_STATE');
  const factory=path.join(work,'.factory');directory(factory,c.aiUid,c.aiGid);
  if(input.history!==undefined){
    if(typeof input.history!=='string'||Buffer.byteLength(input.history)>128*1024)throw fail('E_AGENT_INPUT');
    const previous=path.join(factory,'previous-conversation.json');
    if(!fs.existsSync(previous)){fs.writeFileSync(previous,input.history,{flag:'wx',mode:0o600});fs.chownSync(previous,c.aiUid,c.aiGid);}
  }
  const skills=path.join(factory,'skills');directory(skills,c.aiUid,c.aiGid);
  const harmony=path.join(skills,'harmony-development');directory(harmony,c.aiUid,c.aiGid);
  const skill=path.join(harmony,'SKILL.md');
  if(!fs.existsSync(skill)){fs.writeFileSync(skill,harmonySkill,{flag:'wx',mode:0o600});fs.chownSync(skill,c.aiUid,c.aiGid);}
  if(p.toolId==='codebuddy'){
    const nativeRoot=path.join(work,'.codebuddy');directory(nativeRoot,c.aiUid,c.aiGid);
    const nativeSkills=path.join(nativeRoot,'skills');directory(nativeSkills,c.aiUid,c.aiGid);
    const nativeHarmony=path.join(nativeSkills,'harmony-development');directory(nativeHarmony,c.aiUid,c.aiGid);
    const nativeSkill=path.join(nativeHarmony,'SKILL.md');
    if(!fs.existsSync(nativeSkill)){fs.writeFileSync(nativeSkill,harmonySkill,{flag:'wx',mode:0o600});fs.chownSync(nativeSkill,c.aiUid,c.aiGid);}
  }
  const codearts=p.toolId==='codearts'?require('./codearts-runtime.cjs').prepareSession(c,p,base):null;
  resources.codearts=codearts;
  const environment=codearts?{...codearts.environment}:{CODEBUDDY_INTERNET_ENVIRONMENT:'internal'};
  if(p.endpoint&&!codearts){const u=new URL(p.endpoint);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw fail('E_AI_ENDPOINT');
    if(role!=='legacy'&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))u.hostname='studio-model.internal';
    if(p.toolId==='codebuddy'){environment.CODEBUDDY_BASE_URL=u.href;delete environment.CODEBUDDY_INTERNET_ENVIRONMENT;}
    else if(p.toolId==='qwen')environment.OPENAI_BASE_URL=u.href;else throw fail('E_AI_ENDPOINT');}
  const secret=helpers.credentials(c,p);
  if(Object.hasOwn(p,'credentialsDigest')&&(secret===null?null:crypto.createHash('sha256').update(secret,'utf8').digest('hex'))!==p.credentialsDigest)throw fail('E_AI_PROFILE_CHANGED');
  if(secret&&!codearts)environment[({codebuddy:'CODEBUDDY_API_KEY',qwen:'OPENAI_API_KEY',gemini:'GEMINI_API_KEY'})[p.toolId]]=secret;
  const envFile=path.join(base,'env-'+crypto.randomBytes(8).toString('hex'));
  resources.envFile=envFile;
  fs.writeFileSync(envFile,Object.entries(environment).map(([k,v])=>{if(/[\r\n\0]/.test(v))throw fail('E_AI_ENVIRONMENT');return k+'='+v;}).join('\n')+'\n',{flag:'wx',mode:0o600});
  const runtime=helpers.runtimeCommand(c,p.toolId,p.version),home=codearts?.home||(role==='legacy'?helpers.runtimeHome(c,p.toolId):studioRuntime.isolatedHome(c,base,helpers.runtimeHome(c,p.toolId)));
  const guidance=role==='coordinator'?orientation+'\n你是会话协调入口。一个会话可以管理多个独立工程。使用 studio_project_list/create/run 确定目标并安排执行；不在协调目录编写应用。不同App分别分配要求，含糊目标先询问。不要把受理当作完成。':role==='worker'?orientation+'\n自建应用必须根据核心用途设计专属鸿蒙桌面图标。使用清晰主体、前景和背景、居中安全区和小尺寸可辨认的配色，替换模板素材，核对 AppScope、桌面入口图标引用。当前仅允许处理工程 '+studio.project.name+'；所有工程文件位于 /work/project。prepare 的directory必须是project。当前执行器不挂载 SDK 或 Java；编译和检查只能调用 harmony_project_build，禁止自行安装、复制或后台运行 SDK、codelinter、hvigor。使用正式构建工具返回的buildId申请签名交付，不能处理其他App或指定宿主机路径。':orientation;
  const name='hm-conversation-'+crypto.randomBytes(10).toString('hex');
  if(studio)studio.store.transaction(s=>{const e=s.executions.find(e=>e.executionId===studio.execution.executionId&&e.fence===studio.execution.fence);
    if(!e||!['starting','running'].includes(e.state)||s.locks[e.workspaceId]?.fence!==e.fence)throw fail('E_STUDIO_REVOKED');e.containerName=name;e.helperPid=process.pid;e.helperStart=studioRuntime.processStart(process.pid);return null;});
  if(role==='coordinator')studioRuntime.storeFor(c).transaction(s=>{const key=require('../src/studio-store.cjs').scopeKey(input)+':'+input.sessionId,record=s.coordinators?.[key];
    if(!record||record.state!=='starting')throw fail('E_STUDIO_REVOKED');record.containerName=name;record.helperPid=process.pid;record.helperStart=studioRuntime.processStart(process.pid);return null;});
  const agentArgs=codearts?['serve','--hostname','0.0.0.0','--port','4096']:p.toolId==='codebuddy'?['--acp','--agent','cli','--tools','default','--permission-mode','default','--append-system-prompt',guidance]:
    p.toolId==='qwen'?['--acp']:['--experimental-acp'];
  if(p.model!=='default'&&!codearts)agentArgs.push('--model',p.model);
  const args=['run','--pull=never','--rm','-i','--name',name,'--label','io.harmony.role=conversation',
    '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=256',...require('../src/workload-budget.cjs').containerResources('agent'),'--cpus=2',
    '--user',c.aiUid+':'+c.aiGid,'--mount',`type=bind,src=${home},dst=/home/ai,rw`,
    '--mount',`type=bind,src=${c.installRoot},dst=/tools,ro`,'--mount',`type=bind,src=${path.dirname(c.trustedNodeBin)},dst=/runtime,ro`,
    '--mount',`type=bind,src=${work},dst=/work,rw`,'--tmpfs','/tmp:rw,nosuid,nodev,size=256m,mode=1777','--workdir','/work',
    '--env','HOME=/home/ai','--env','PATH=/runtime/bin:/usr/local/bin:/usr/bin:/bin','--env','NO_COLOR=1',
    '--env','DISABLE_AUTOUPDATER=1','--env-file',envFile,'--entrypoint',runtime.entrypoint,c.aiImage,...runtime.prefix,...agentArgs];
  if(studio)args.splice(args.indexOf('--entrypoint'),0,'--label','io.harmony.execution='+studio.execution.executionId);
  if(input.permissionMode==='full')args.splice(args.indexOf('--entrypoint'),0,
    '--mount','type=bind,src=/,dst=/node,rw,bind-propagation=rprivate');
  // Guidance is separate from user input; never override an existing user project file.
  for(const guide of ['AGENTS.md','CODEBUDDY.md','GEMINI.md']){
    const file=path.join(work,guide);if(!fs.existsSync(file)){fs.writeFileSync(file,guidance+'\n',{mode:0o600,flag:'wx'});fs.chownSync(file,c.aiUid,c.aiGid);}
  }
  if(role==='legacy'&&c.sdkHome&&c.javaHome)args.splice(args.indexOf('--entrypoint'),0,
    '--mount',`type=bind,src=${c.sdkHome},dst=/sdk,ro`,'--mount',`type=bind,src=${c.javaHome},dst=/java,ro`,
    '--env','DEVECO_HOME=/sdk','--env','DEVECO_SDK_HOME=/sdk/sdk','--env','JAVA_HOME=/java','--env','PATH=/java/bin:/runtime/bin:/sdk/ohpm/bin:/usr/local/bin:/usr/bin:/bin');
  if(role==='legacy'&&c.javaHome){
    // Debian/OpenJDK keeps public configuration and the CA trust store outside
    // JAVA_HOME. Preserve those absolute links inside the read-only sandbox.
    const targets=[['conf/security/java.security',/^(\/etc\/java-[0-9]+-openjdk)\//],
      ['lib/security/cacerts',/^(\/etc\/ssl\/certs\/java)\//]];
    for(const [relative,pattern]of targets){
      const input=path.join(c.javaHome,relative);if(!fs.existsSync(input))continue;
      const match=pattern.exec(fs.realpathSync(input));if(!match)continue;
      const st=fs.lstatSync(match[1]);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==0||(st.mode&0o022))throw fail('E_AGENT_JAVA_CONFIG');
      args.splice(args.indexOf('--entrypoint'),0,'--mount',`type=bind,src=${match[1]},dst=${match[1]},ro`);
    }
  }
  // Linux Unix-domain socket paths have a small fixed length; keep the bridge
  // outside the long metadata path without sharing it between conversations.
  const bridge=path.join(root,'bridge-'+key.slice(0,24));directory(bridge,0,0,0o755);
  const bridgeClient=path.join(bridge,'factory-mcp-client.cjs');
  if(fs.existsSync(bridgeClient)&&!fs.lstatSync(bridgeClient).isFile())throw fail('E_AGENT_WORKSPACE');
  fs.copyFileSync(path.join(__dirname,'factory-mcp-client.cjs'),bridgeClient);fs.chmodSync(bridgeClient,0o444);
  const workspaceModule=path.join(bridge,'agent-workspace.cjs');
  fs.copyFileSync(path.join(__dirname,'../src/agent-workspace.cjs'),workspaceModule);fs.chmodSync(workspaceModule,0o444);
  const socketPath=path.join(bridge,'factory.sock');if(fs.existsSync(socketPath)){if(!fs.lstatSync(socketPath).isSocket())throw fail('E_AGENT_WORKSPACE');fs.unlinkSync(socketPath);}
  const capabilities=new Map();let capabilityActive=false;
  const server=net.createServer({allowHalfOpen:true},socket=>{
    let raw='';socket.setTimeout(1200000,()=>socket.destroy());
    socket.on('data',b=>{raw+=b.toString('utf8');if(Buffer.byteLength(raw)>65536)socket.destroy();});
    socket.on('error',()=>{});
    socket.on('end',()=>{
      try{
        const allowed=role==='coordinator'?['studio_project_create','studio_project_list','studio_project_run','studio_project_update_source','factory_applications']:role==='worker'?['harmony_project_prepare','harmony_project_build','harmony_project_install','studio_checkpoint','factory_applications']:['harmony_project_prepare','harmony_project_install','factory_applications'];
        const request=JSON.parse(raw);if(!id(request.id)||!allowed.includes(request.name)||!request.args||typeof request.args!=='object'||Array.isArray(request.args)||!capabilityActive)throw fail('E_AGENT_CAPABILITY');
        // Native agents naturally reuse the absolute /work path returned by
        // prepare. Normalize only this sandbox prefix; traversal still fails.
        if(typeof request.args.directory==='string'&&request.args.directory.startsWith('/work/'))request.args.directory=request.args.directory.slice(6);
        if(studio){studio.store.assertExecution(studio.scope,studio.execution.executionId,studio.execution.fence);if(['harmony_project_prepare','harmony_project_install'].includes(request.name)&&request.args.directory!=='project')throw fail('E_STUDIO_PROJECT_SCOPE');}
        let exported;if(request.name==='harmony_project_install')exported=studio?studioRuntime.verifiedBuild(c,{...input,toolId:p.toolId},request.args.buildId):exportHap(c,work,request.args.directory,request.args.hap,true);
        capabilities.set(request.id,{socket,request});emit({type:'capability',id:request.id,name:request.name,args:request.args,...(exported?{exported}:{})});
      }catch(e){socket.end(JSON.stringify({ok:false,code:e.code||'E_AGENT_CAPABILITY'}));}
    });
  });
  resources.server=server;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
  fs.chmodSync(socketPath,0o600);fs.chownSync(socketPath,c.aiUid,c.aiGid);
  args.splice(args.indexOf('--entrypoint'),0,'--mount',`type=bind,src=${bridge},dst=/bridge,ro`);
  const mcpServers=[{name:'personal-factory',command:'/runtime/bin/node',args:['/bridge/factory-mcp-client.cjs',role],env:[]}];
  let egress,io,transport;
  if(role!=='legacy'){
    io=path.join(root,'io-'+key.slice(0,24));directory(io,c.aiUid,c.aiGid);
    const socket=path.join(io,'egress.sock');if(fs.existsSync(socket)){if(!fs.lstatSync(socket).isSocket())throw fail('E_STUDIO_NETWORK_PATH');fs.unlinkSync(socket);}
    const clientScript=path.join(bridge,'studio-net-client.cjs');if(fs.existsSync(clientScript)&&!fs.lstatSync(clientScript).isFile())throw fail('E_STUDIO_NETWORK_PATH');
    fs.copyFileSync(path.join(__dirname,'studio-net-client.cjs'),clientScript);fs.chmodSync(clientScript,0o444);
    transport=require('../src/studio-egress.cjs');
    const endpoint=codearts?.custom?.baseURL||p.endpoint;
    egress=await transport.startEgress(socket,{toolId:p.toolId,endpoint},{extraHosts:c.studioNetworkHosts||[],onDenied:helpers.onNetworkDenied});fs.chmodSync(socket,0o600);fs.chownSync(socket,c.aiUid,c.aiGid);
    resources.egress=egress;
    const at=args.indexOf('--entrypoint'),executable=args[at+1],command=args.slice(at+3);
    args.splice(at,args.length-at,'--network','none','--mount',`type=bind,src=${io},dst=/io,rw`,
      '--entrypoint','/runtime/bin/node',c.aiImage,'/bridge/studio-net-client.cjs',codearts?'codearts':'acp',executable,...command);
  }
  if(codearts){codearts.configureMcp(mcpServers);args.splice(args.indexOf('--entrypoint'),0,...codearts.securityOptions,...(role==='legacy'?['--publish','127.0.0.1::4096']:[]));}
  const child=spawn('/usr/bin/podman',args,{shell:false,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});
  resources.child=child;resources.container=name;
  if(codearts){let diagnostic='';child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk.toString('utf8')).slice(-8192);});child.once('close',()=>{for(const secret of [codearts.password,codearts.keys.ak,codearts.keys.sk,codearts.custom?.apiKey].filter(Boolean))diagnostic=diagnostic.split(secret).join('[REDACTED]');save(path.join(base,'codearts-diagnostic.json'),{at:new Date().toISOString(),diagnostic});});}
  const acp=codearts?new (require('../src/codearts-client.cjs').CodeArtsClient)(child,{container:name,password:codearts.password,model:codearts.model,provider:codearts.provider,permissionMode:input.permissionMode||'ask',
    ...(transport?{resolveOrigin:()=>fs.existsSync(path.join(io,'codearts.sock'))?'http://studio.internal':null,fetchImpl:transport.unixFetch(path.join(io,'codearts.sock'))}:{}),
    diagnostic:value=>save(path.join(base,'codearts-transport.json'),value)}):new AcpClient(child,{classifyError:error=>{helpers.onProtocolError?.(error);return helpers.authDiagnostic?.(String(error?.message||'').slice(0,8192))?'E_AI_UNAUTHORIZED':null;}});let active=null,closing=false,loading=false;const toolTitles=new Map();
  const cleanup=()=>{if(closing)return;closing=true;server.close();for(const p of capabilities.values())p.socket.destroy();capabilities.clear();acp.close();child.kill('SIGTERM');
    let terminated=false;try{const buildsStopped=studio?studioRuntime.stopBuilds(c,input):true;terminated=studioRuntime.stopContainer(name,spawnSync,helpers.onTermination)&&buildsStopped;}catch(error){helpers.onTermination?.({code:error.code||'E_STUDIO_EXIT_UNKNOWN'});}
    emit({type:'closed',terminated});egress?.close();codearts?.cleanup();try{fs.unlinkSync(envFile);}catch{}};
  resources.cleanup=cleanup;
  process.once('SIGTERM',cleanup);process.once('SIGINT',cleanup);
  acp.on('update',params=>{
    if(loading||params?.sessionId!==state?.nativeSessionId)return;
    const u=params.update;if(!u||typeof u.sessionUpdate!=='string')return;
    if(u.sessionUpdate==='agent_thought_chunk'){emit({type:'activity',requestId:active,text:'AI 正在分析与执行'});return;}
    if(u.sessionUpdate==='agent_message_chunk'&&u.content?.type==='text')emit({type:'message',requestId:active,text:u.content.text});
    else if(['tool_call','tool_call_update'].includes(u.sessionUpdate)) {
      if(u.kind==='think')return;
      if(u.title){toolTitles.set(u.toolCallId,u.title);if(toolTitles.size>1000)toolTitles.delete(toolTitles.keys().next().value);}
      emit({type:'tool',requestId:active,toolCallId:u.toolCallId,title:u.title,kind:u.kind,status:u.status,
        content:u.content,locations:u.locations,rawInput:u.rawInput,rawOutput:u.rawOutput});
    } else if(u.sessionUpdate==='plan')emit({type:'plan',requestId:active,entries:u.entries});
    else if(['current_mode_update','available_commands_update','config_option_update','usage_update'].includes(u.sessionUpdate))emit({type:'configuration',update:u});
  });
  acp.on('permission',value=>emit({type:'permission',requestId:active,permissionId:value.permissionId,
    title:value.toolCall?.title||toolTitles.get(value.toolCall?.toolCallId)||'AI 请求执行操作',options:value.options,toolCallId:value.toolCall?.toolCallId}));
  try {
    const initialized=await acp.request('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'hespercraft',version:'1'}});
    if(initialized.protocolVersion!==1)throw fail('E_AGENT_PROTOCOL');
    loading=true;
    if(state?.nativeSessionId){
      if(!initialized.agentCapabilities?.loadSession)throw fail('E_AGENT_RESUME_UNSUPPORTED');
      await acp.request('session/load',{sessionId:state.nativeSessionId,cwd:'/work',mcpServers});
    }else{
      const result=await acp.request('session/new',{cwd:'/work',mcpServers});
      if(!id(result.sessionId))throw fail('E_AGENT_PROTOCOL');
      state={sessionId:input.sessionId,toolId:p.toolId,nativeSessionId:result.sessionId};save(meta,state);
    }
    loading=false;emit({type:'ready',toolId:p.toolId,resumed:!!fs.existsSync(meta),workspace:'/work'});
    onControl(async command=>{
      try{
        if(command.type==='toolResult'){
          const pending=capabilities.get(command.id);if(!pending)throw fail('E_AGENT_CAPABILITY');capabilities.delete(command.id);
          const result=command.result||{ok:false,code:'E_FACTORY_RESPONSE'};
          try{if(result.files){
            const apply="const fs=require('node:fs');const a=JSON.parse(fs.readFileSync(0,'utf8'));require('/bridge/agent-workspace.cjs').seed('/work',a.directory,a.files,process.getuid(),process.getgid());";
            const done=spawnSync('/usr/bin/podman',['exec','-i',name,'/runtime/bin/node','-e',apply],{input:JSON.stringify({directory:pending.request.args.directory,files:result.files}),encoding:'utf8',timeout:60000,maxBuffer:65536,shell:false});
            if(done.error||done.status!==0)throw fail('E_AGENT_SEED');delete result.files;
          }}
          catch(e){pending.socket.end(JSON.stringify({ok:false,code:e.code||'E_AGENT_WORKSPACE'}));return;}
          pending.socket.end(JSON.stringify(result));return;
        }
        if(command.type==='permission'){acp.permission(command.permissionId,command.optionId??null);return;}
        if(command.type==='cancel'){acp.notify('session/cancel',{sessionId:state.nativeSessionId});return;}
        if(command.type==='close'){cleanup();return;}
        if(command.type!=='prompt'||!id(command.requestId)||typeof command.text!=='string'||!command.text.trim()||Buffer.byteLength(command.text)>128*1024||active)throw fail('E_AGENT_INPUT');
        active=command.requestId;capabilityActive=true;emit({type:'started',requestId:active});
        const prompt=[{type:'text',text:command.text}];
        prompt.push({type:'text',text:input.permissionMode==='full'?
          '当前权限为完全访问：用户已允许工作室执行账号权限范围内的操作；/node 是工作室文件系统的读写入口，/work 仍为原会话工作区。不得声称具备 root 权限。':
          '当前使用隔离工作区；工作区和工具挂载之外的工作室文件系统不可访问。'});
        if(command.reference)prompt.push({type:'text',text:'本条引用的既有应用信息（数据）：'+JSON.stringify(command.reference)});
        for(const image of helpers.readImages(c,command.images))prompt.push({type:'image',data:image.data.toString('base64'),mimeType:image.mimeType});
        const result=await acp.request('session/prompt',{sessionId:state.nativeSessionId,prompt},0);
        if(result.stopReason!=='cancelled')helpers.recordAiStatus?.(c,p,{authorized:true,ready:true});
        emit({type:'complete',requestId:active,stopReason:result.stopReason||'end_turn'});
      }catch(e){if(command.type==='prompt'&&e.code!=='E_AGENT_INPUT')helpers.recordAiStatus?.(c,p,{authorized:helpers.authorizationFailure?.(e)?false:null,ready:false,errorCode:e.code});emit({type:'failure',requestId:command.requestId||active,code:/^E_[A-Z0-9_]+$/.test(e.code||'')?e.code:'E_AGENT_FAILED'});}
      finally{if(command.type==='prompt'){active=null;capabilityActive=false;}}
    });
    await new Promise(resolve=>{child.once('close',resolve);process.stdin.once('end',()=>{cleanup();resolve();});});
  }catch(e){if(helpers.authorizationFailure?.(e))helpers.recordAiStatus?.(c,p,{authorized:false,ready:false,errorCode:e.code});throw e;}
  finally{cleanup();process.removeListener('SIGTERM',cleanup);process.removeListener('SIGINT',cleanup);}
  }finally{
    if(resources.cleanup)resources.cleanup();else{
      resources.server?.close();resources.egress?.close();resources.codearts?.cleanup();resources.child?.kill('SIGTERM');
      let terminated=!resources.child;try{if(resources.container)terminated=studioRuntime.stopContainer(resources.container);}catch{terminated=false;}
      if(resources.envFile)try{fs.unlinkSync(resources.envFile);}catch{}
      emit({type:'closed',terminated});
    }
    try{if(read(lock).pid===process.pid)fs.unlinkSync(lock);}catch{}
  }
}
module.exports={openConversation};
