'use strict';
// Emulator fixture only: production Relay, ForemanClient and WorkspaceApi with a stub discussion provider.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../..');
const { start } = require(path.join(root,'src/public/foreman/src/index'));
const { createWorkspaceApi } = require(path.join(root,'src/public/foreman/src/workspace-api'));
const { AppRegistry } = require(path.join(root,'src/public/foreman/src/app-registry'));
const profile = process.env.FIXTURE_PROFILE;
const taskDir = process.env.FIXTURE_TASKS;
const registryDir = process.env.FIXTURE_APPS;
const workspaceRoot = process.env.FIXTURE_WORKSPACES;
const env = {...process.env, FACTORY_PAIRING_FILE:profile, FACTORY_TASK_DIR:taskDir,
  COURIER_UPDATE_MANIFEST:process.env.COURIER_UPDATE_MANIFEST || path.join(taskDir,'absent-fixture-courier-update.json'),
  COURIER_UPDATE_RECEIPT:process.env.COURIER_UPDATE_RECEIPT || path.join(taskDir,'fixture-courier-update-receipt.json')};
const cliProvider=process.env.FIXTURE_SESSION_CLI==='1'?{capabilities:async()=>({tools:['codearts','codebuddy'].map(toolId=>({toolId,name:toolId,available:true,
  models:[{profileId:toolId+'-fixture',model:toolId+'-model',name:toolId+'-model',snapshotSha256:'a'.repeat(64)}]}))})}:null;
const service = start({env,
  providerFactory: () => ({name:'fixture', call(_text,done) {
    const delay = Math.min(30000, Math.max(0, Number(process.env.FIXTURE_REPLY_DELAY_MS) || 0));
    const reply = (process.env.FIXTURE_REPLY_TEXT || '这是模拟引擎的测试回复。').slice(0, 10000);
    if (delay) setTimeout(() => done(null,reply), delay);
    else done(null,reply);
  }}),
  workspaceApiFactory: ({store,profile,sessionService,notifications}) => {
    let permissionChoice;
    if (process.env.FIXTURE_TRACE && process.env.FIXTURE_ASYNC_DETAILS) {
      const resolveChat = sessionService.resolveChat.bind(sessionService);
      sessionService.resolveChat = request => {
        if (request.appId === 'fixture-async-app')
          fs.appendFileSync(process.env.FIXTURE_TRACE, JSON.stringify({op:'fixture.chat.invalidReference'})+'\n');
        return resolveChat(request);
      };
    }
    const api = createWorkspaceApi({store,profile,sessionService,notifications,env,...(cliProvider?{provider:cliProvider}:{}),
    ...(process.env.FIXTURE_STUDIO==='1'?{conversationRunnerFactory:(input,event)=>{let closed=false;queueMicrotask(()=>event({type:'ready',toolId:input.selection?.toolId||'codearts'}));return {send:command=>{if(command.type==='prompt')setTimeout(()=>{if(!closed){event({type:'message',text:'隔离模拟器工程回复 '+input.studio?.projectId});event({type:'complete'});}},300);},close(){closed=true;},async closeAndWait(){closed=true;return true;}};}}:{}),
    configLoader: () => ({devEcoHome:process.env.FIXTURE_DEVECO,workspaceRoot,identities:{}}),
    registryFactory: options => new AppRegistry({...options,directory:registryDir,
      workspaceRoot:process.env.FIXTURE_APP_WORKSPACES || workspaceRoot})});
    if (process.env.FIXTURE_TRACE || process.env.FIXTURE_ASYNC_DETAILS) {
      const handle = api.handle.bind(api);
      api.handle = async request => {
        try {
          let result;
          if(process.env.FIXTURE_MERGED_PERMISSION==='1'&&request.op==='conversation.permission') {
            if(permissionChoice!==undefined||request.args?.permissionId!=='fixture-permission')throw Object.assign(Error(),{code:'E_FIXTURE_PERMISSION'});
            permissionChoice=request.args.optionId;result={sessionId:request.args.sessionId};
          } else if(process.env.FIXTURE_MERGED_PERMISSION==='1'&&request.op==='conversation.events') {
            const at='2026-11-14T03:00:00Z',requestId='fixture-turn',toolCallId='fixture-call';
            const options=[{optionId:'allow',name:'Allow once',kind:'allow_once'},{optionId:'reject',name:'Reject once',kind:'reject_once'}];
            const events=[{seq:1,type:'user',requestId,text:'隔离授权卡片验收',at},
              {seq:2,type:'tool',requestId,toolCallId,title:'harmony_project_prepare',status:'pending',at},
              {seq:3,type:'permission',requestId,toolCallId,permissionId:'fixture-permission',title:'harmony_project_prepare',options,at}];
            if(permissionChoice!==undefined)events.push({seq:4,type:'permissionResolved',requestId,toolCallId,permissionId:'fixture-permission',selectedOptionId:permissionChoice,
              selectedOptionKind:options.find(o=>o.optionId===permissionChoice)?.kind||'cancelled',at},
              {seq:5,type:'tool',requestId,toolCallId,title:'harmony_project_prepare',status:permissionChoice==='allow'?'completed':'failed',text:'隔离工具执行记录。',at});
            result={sessionId:request.args.sessionId,permissionMode:'ask',events:events.filter(e=>e.seq>(request.args.afterSeq||0)),nextSeq:events.length,hasMore:false,running:permissionChoice===undefined};
          } else if (process.env.FIXTURE_ASYNC_DETAILS && request.op === 'apps.list')
            result={items:[{appId:'fixture-async-app',name:'异步应用验收',status:'draft'}],hasMore:false};
          else if (process.env.FIXTURE_ASYNC_DETAILS && request.op === 'apps.get' && request.args?.appId === 'fixture-async-app') {
            await new Promise(resolve=>setTimeout(resolve,9000));
            result={app:{appId:'fixture-async-app',name:'异步应用验收',status:'ready',versionName:'9.9.9'}};
          } else if (process.env.FIXTURE_ASYNC_DETAILS && request.op === 'projects.list')
            result={items:[{id:'fixture-async-project',projectId:'fixture-async-project',name:'异步项目验收',repository:'https://example.test/repo',commit:'a'.repeat(40)}],hasMore:false};
          else if (process.env.FIXTURE_ASYNC_DETAILS && request.op === 'projects.get' && request.args?.id === 'fixture-async-project')
            result={id:'fixture-async-project',name:'异步项目验收',repository:'https://example.test/repo',commit:'a'.repeat(40)};
          else if (process.env.FIXTURE_ASYNC_DETAILS && request.op === 'projects.status' && request.args?.id === 'fixture-async-project') {
            await new Promise(resolve=>setTimeout(resolve,9000));
            result={build:{built:true},delivery:{available:true},checks:{version:1,commit:'a'.repeat(40),issues:[],
              scope:{complete:true,scannedFiles:3,scannedBytes:100}}};
          } else result = await handle(request);
          const t = result && result.task;
          if (process.env.FIXTURE_TRACE) fs.appendFileSync(process.env.FIXTURE_TRACE, JSON.stringify({op:request.op, ok:true,
            task:!!t, matchingTask:!!t && t.taskId===request.args?.taskId,
            state:!!t?.state, title:!!t?.title, request:!!t?.request})+'\n');
          return result;
        } catch (error) {
          if (process.env.FIXTURE_TRACE) fs.appendFileSync(process.env.FIXTURE_TRACE, JSON.stringify({op:request.op,ok:false,code:error?.code || 'E_FIXTURE'})+'\n');
          throw error;
        }
      };
    }
    if (process.env.FIXTURE_LIBRARY === '1') api.handle=require('./library-ui-fixture.cjs')(api.handle.bind(api));
    return api;
  },
  log: () => {}, onFatal: () => {process.exitCode=1;}
});
process.once('SIGTERM',()=>{service.close();process.exit(0);});
