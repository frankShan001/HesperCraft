'use strict';
// Opt-in: real cloud CodeBuddy inference, local Foreman/Catalog and isolated data.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {TaskStore}=require('../../foreman/src/tasks');
const {ForemanClient}=require('../../foreman/src/client');
const {CliProvider}=require('../../foreman/src/providers');
const {parseAssistant}=require('../../foreman/src/assistant-actions');
const {createWorkspaceApi}=require('../../foreman/src/workspace-api');
const root=path.resolve(__dirname,'../../../..');
const fail=code=>Object.assign(new Error(code),{code});
const digest=text=>crypto.createHash('sha256').update(text).digest('hex');
async function main() {
  const argv=process.argv.slice(2);
  if(argv.length!==3||argv[0]!=='--run'||argv[1]!=='--output')throw fail('E_USAGE');
  const output=path.resolve(root,argv[2]);
  if(!output.startsWith(path.join(root,'local')+path.sep)||fs.existsSync(output))throw fail('E_OUTPUT');
  fs.mkdirSync(output,{recursive:true});
  const actor={ownerId:'local-live-validation',deviceId:'isolated-fixture'};
  const store=new TaskStore(path.join(output,'tasks'));
  const workspaceApi=createWorkspaceApi({store,profile:actor,sessionService:{},env:{},
    configLoader:()=>{throw fail('E_BUILD_CONFIG_FORBIDDEN');}});
  const report={version:1,realCodeBuddy:true,realPublicNetwork:true,realLocalPersistence:true,
    realPhone:false,deployed:false,startedAt:new Date().toISOString(),calls:[],turns:[]};
  report.sourceSha256=Object.fromEntries(['src/public/foreman/src/assistant-actions.js','src/public/foreman/src/assistant-discovery.js',
    'src/public/catalog/src/discovery.js','src/public/foreman/src/client.js','src/public/foreman/src/workspace-api.js']
    .map(name=>[name,digest(fs.readFileSync(path.join(root,name)))]));
  const cli=new CliProvider({aiExecutable:'py',aiArgs:[path.join(__dirname,'codebuddy-ssh-provider.py'),'--run'],
    aiInputMode:'stdin',timeout:270000,workspaceDir:path.join(output,'provider-work'),
    spawnProcess:(...args)=>{
      const child=spawn(...args);let code='';
      child.stderr.on('data',chunk=>{if(code.length<200)code+=chunk.toString('utf8');});
      child.once('close',()=>{const value=code.trim();if(/^E_[A-Z0-9_]{1,60}$/.test(value))report.calls.at(-1).bridgeErrorCode=value;});
      return child;
    }});
  const provider={name:'cli',call(prompt,done,options){
    const row={startedAt:new Date().toISOString(),promptSha256:digest(prompt),promptBytes:Buffer.byteLength(prompt)};
    report.calls.push(row);
    cli.call(prompt,(error,text)=>{
      row.endedAt=new Date().toISOString();
      if(error)row.errorCode=error.code;
      else {row.response=text;row.parsed=parseAssistant(text);}
      fs.writeFileSync(path.join(output,'model-calls.json'),JSON.stringify(report.calls,null,2)+'\n');
      done(error,text);
    },options);
  }};
  const profile={...actor,version:2,host:'localhost',port:1,serverName:'localhost',
    ca:'-----BEGIN CERTIFICATE-----\nlocal fixture',serverCertSha256:'a'.repeat(64),credentialId:'fixture',
    token:'local-fixture-token-not-a-credential',role:'foreman'};
  const client=new ForemanClient({profile,store,workspaceApi,provider});
  client.authenticated=true;client.send=()=>{};
  client.sendTask=t=>{
    if(['searching_sources','resolving_source','adding_source'].includes(t.stage))
      console.log(JSON.stringify({progress:t.stage}));
  };
  const sources=async()=> (await workspaceApi.handle({...actor,requestId:'verify-list',op:'projects.list',args:{}})).items;
  async function chat(requestId,text) {
    console.log(JSON.stringify({sending:requestId,text}));
    const t=store.create({...actor,requestId,text,kind:'chat',sessionId:'default'}).task;
    await client.pump();
    const task=store.get(t.taskId,actor.ownerId,actor.deviceId);
    const turn={text,state:task.state,summary:task.result?.summary,errorCode:task.error?.code,
      candidates:task.result?.discovery?.candidates,sourceAdded:task.result?.sourceAdded,
      sourceCount:(await sources()).length};
    report.turns.push(turn);
    console.log(JSON.stringify({completed:requestId,state:task.state,action:report.calls.at(-1)?.parsed?.action,
      candidateCount:turn.candidates?.length,sourceCount:turn.sourceCount}));
    if(task.state!=='succeeded')throw fail(task.error?.code||'E_CHAT_NOT_SUCCEEDED');
    return turn;
  }
  try {
    const found=await chat('search','请只在 GitCode 搜索 HarmonyOS 开源应用或示例，按总 Star 排序，给我真实结果。先只搜索，不要添加来源，也不要制作新应用。');
    if(!found.candidates?.length || found.candidates.some(c=>c.origin!=='gitcode') || found.sourceCount!==0)throw fail('E_SEARCH_CONTRACT');
    const filtered=await chat('filter','在 GitCode 继续筛选有动画效果的 HarmonyOS 项目，功能或效果必须有资料依据；不限更新时间，按总 Star 排序。仍然只搜索，不要添加来源，不要创建应用。');
    if(filtered.candidates?.length<2 || !filtered.candidates?.every(c=>c.origin==='gitcode'&&c.matches.length>0) || filtered.sourceCount!==0)throw fail('E_FILTER_CONTRACT');
    const selected=filtered.candidates[1];
    const added=await chat('add','把刚才筛选结果中的第二个项目加入我的个人来源，固定到具体版本。不要构建、签名、安装或推荐到中心。');
    const items=await sources();
    if(added.sourceAdded?.repository!==selected.repository || items.length!==1 ||
        items[0].repository!==selected.repository || !/^[a-f0-9]{40}$/.test(items[0].commit))throw fail('E_SOURCE_WRITE_CONTRACT');
    const disk=fs.readdirSync(path.join(store.directory,'catalog')).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));
    if(disk.length!==1||JSON.parse(fs.readFileSync(path.join(store.directory,'catalog',disk[0]))).projects[0].commit!==items[0].commit)throw fail('E_SOURCE_DISK_CONTRACT');
    report.selected={name:selected.name,repository:selected.repository,commit:items[0].commit,subPath:items[0].subPath};
    report.onlyChatTasks=store.list(actor.ownerId,actor.deviceId).every(t=>t.kind==='chat');
    report.passed=report.onlyChatTasks && report.calls.length===3;
  } catch(error) {
    report.errorCode=/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_LIVE_CHECK';
    report.passed=false;process.exitCode=1;
  } finally {
    report.endedAt=new Date().toISOString();
    await client.stop();store.close();
    fs.writeFileSync(path.join(output,'receipt.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({passed:report.passed,errorCode:report.errorCode,realCodeBuddy:true,turns:report.turns.length}));
  }
}
main().catch(error=>{console.error(/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_LIVE_SETUP');process.exitCode=1;});
