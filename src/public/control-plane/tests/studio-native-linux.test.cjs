'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {StudioStore}=require('../src/studio-store.cjs'),runtime=require('../src/studio-runtime.cjs');
test('real native CLI runs two isolated projects in parallel and resumes the original project context',{skip:process.env.STUDIO_TEST_NATIVE!=='1',timeout:330000},async t=>{
 const live=JSON.parse(fs.readFileSync('/etc/harmony-node/executor.json','utf8')),tool=process.env.STUDIO_TEST_TOOL||'codebuddy';let p=JSON.parse(fs.readFileSync(live.activeProfileFile,'utf8'));
 if(tool==='codearts'){
  const jobs=path.dirname(live.foremanTaskFile||path.join(live.repoRoot,'local/jobs-v2/tasks.json')),session=JSON.parse(fs.readFileSync(path.join(jobs,'sessions.json'),'utf8')).sessions.find(s=>s.selection?.toolId==='codearts');assert(session,'an existing CodeArts binding is required');
  const snapshots=JSON.parse(fs.readFileSync(path.join(path.dirname(live.activeProfileFile),'ai-profile-snapshots.json'),'utf8'));p=snapshots.profiles[session.selection.profileId]?.find(x=>x.snapshotSha256===session.selection.snapshotSha256);assert(p);p={...p,model:session.selection.model};
 }
 assert.equal(p.toolId,tool);console.error('NATIVE TOOL '+tool);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hcraft-native-')),c={...live,aiWorkRoot:path.join(root,'ai'),foremanUid:0,foremanGid:0,foremanTaskFile:path.join(root,'tasks.json')};fs.mkdirSync(c.aiWorkRoot,{mode:0o700});
 const pair=JSON.parse(fs.readFileSync(live.foremanPairingFile||path.join(live.foremanHome,'relay-pairing.json'),'utf8')),scope={ownerId:pair.ownerId,deviceId:pair.deviceId},store=new StudioStore(path.join(root,'studio'));
 const helper=require('../scripts/node-helper.cjs'),{openConversation}=require('../scripts/agent-session.cjs');
 const a=store.create(scope,{name:'Alpha fixture',requestId:'a'}),b=store.create(scope,{name:'Beta fixture',requestId:'b'});
 t.after(()=>{for(const e of store.executions(scope))if(e.containerName)runtime.stopContainer(e.containerName);fs.rmSync(root,{recursive:true,force:true});});
 async function turn(project,key,text){
  const e=store.enqueue(scope,{sessionId:'isolated-probe',projectId:project.projectId,toolId:tool,permissionMode:'auto',requestId:key,text,originDeviceId:scope.deviceId}),lease=store.claim(scope,e.executionId),context=store.read().contexts.find(x=>x.contextId===e.contextId);
  let control,ready=false,done=false,terminated=false,error;const send=()=>{if(control&&ready&&!done){done=true;void control({type:'prompt',requestId:key,text});}};
  const promise=openConversation({...scope,sessionId:'isolated-probe',permissionMode:'auto',resumeRequired:context.established,studio:{projectId:project.projectId,workspaceId:e.workspaceId,contextId:e.contextId,executionId:e.executionId,fence:lease.fence}},c,
   {...helper,profile:()=>p,readImages:()=>[],recordAiStatus:undefined,onTermination:state=>console.error('TERMINATION '+JSON.stringify(state)),onNetworkDenied:target=>console.error('DENIED '+JSON.stringify(target)),onProtocolError:error=>console.error(require('../../foreman/src/conversation-service').publicText(JSON.stringify(error),3000))},
   {onControl:fn=>{control=fn;send();},emit:event=>{
    if(event.type==='ready'){console.error('NATIVE '+key+' ready');ready=true;store.established(scope,context.contextId);send();}
    if(event.type==='permission')void control({type:'permission',permissionId:event.permissionId,optionId:event.options?.find(o=>o.kind==='allow_once')?.optionId||null});
    if(event.type==='capability')void control({type:'toolResult',id:event.id,result:{ok:false,code:'E_FIXTURE_NO_DELIVERY'}});
    if(event.type==='failure'){console.error('NATIVE '+key+' failure '+event.code);error||=event.code;void control?.({type:'close'});}
    if(event.type==='complete'){console.error('NATIVE '+key+' complete');void control({type:'close'});}
    if(event.type==='closed')terminated=event.terminated;
   }});
  const timer=setTimeout(()=>{error='E_FIXTURE_TIMEOUT';void control?.({type:'close'});},100000);
  try{await promise;}finally{clearTimeout(timer);}assert(!error,error);assert(terminated);store.finish(scope,e.executionId,lease.fence,'completed',{exited:true});
  const native=path.join(c.aiWorkRoot,'conversations',require('node:crypto').createHash('sha256').update(JSON.stringify([scope.ownerId,scope.deviceId,'isolated-probe',context.contextId])).digest('hex'),tool+'.json');return JSON.parse(fs.readFileSync(native)).nativeSessionId;
 }
 const initial=await Promise.allSettled([
  turn(a,'one','这是明确的纯文本文件测试，不制作鸿蒙App，不调用工厂工具。只用原生终端工具创建 /work/project/probe.txt，写入 ALPHA，然后回复完成。'),
  turn(b,'two','这是明确的纯文本文件测试，不制作鸿蒙App，不调用工厂工具。只用原生终端工具创建 /work/project/probe.txt，写入 BETA，然后回复完成。')]);
 for(const result of initial)if(result.status==='rejected')throw result.reason;const [one,two]=initial.map(r=>r.value);
 assert.notEqual(one,two);assert.equal(fs.readFileSync(path.join(store.workspace(scope,a.projectId).path,'project/probe.txt'),'utf8').trim(),'ALPHA');assert.equal(fs.readFileSync(path.join(store.workspace(scope,b.projectId).path,'project/probe.txt'),'utf8').trim(),'BETA');
 assert.equal(await turn(a,'resume','只读取 /work/project/probe.txt，回复文件中的标识。不修改任何文件，不调用工厂工具。'),one);
});
