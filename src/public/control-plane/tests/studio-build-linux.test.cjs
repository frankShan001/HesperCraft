'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {StudioStore,copySource}=require('../src/studio-store.cjs'),runtime=require('../src/studio-runtime.cjs');
test('a second build is rejected before allocating another SDK container',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-build-reservation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const scope={ownerId:'owner',deviceId:'device'},c={foremanUid:process.getuid?.()||0,foremanTaskFile:path.join(root,'tasks.json'),foremanPairingFile:path.join(root,'pair.json')};fs.writeFileSync(c.foremanPairingFile,JSON.stringify(scope));
 const store=new StudioStore(path.join(root,'studio')),p=store.create(scope,{name:'App',requestId:'p',appId:'app-one'}),e=store.enqueue(scope,{sessionId:'s',projectId:p.projectId,toolId:'codebuddy',requestId:'e',text:'build',originDeviceId:'phone'}),lease=store.claim(scope,e.executionId);
 store.transaction(s=>{s.builds.push({buildId:'build-existing',projectId:p.projectId,state:'building'});return null;});
 const input={...scope,sessionId:'s',toolId:'codebuddy',permissionMode:'ask',studio:{projectId:p.projectId,workspaceId:e.workspaceId,contextId:e.contextId,executionId:e.executionId,fence:lease.fence}};
 assert.throws(()=>runtime.formalBuild(c,input),{code:'E_STUDIO_BUILD_BUSY'});assert.equal(fs.readdirSync(path.join(store.root,'builds')).length,0);
});
test('a frozen app builds with the real SDK in a separate secret-free offline container and only its own receipt is accepted',{skip:process.env.STUDIO_TEST_SDK!=='1'},t=>{
 const live=JSON.parse(fs.readFileSync('/etc/harmony-node/executor.json','utf8')),root=fs.mkdtempSync(path.join(os.tmpdir(),'hcraft-build-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const c={...live,studioBuildToolsUid:live.foremanUid,studioBuildToolsGid:live.foremanGid,foremanUid:0,foremanGid:0,foremanTaskFile:path.join(root,'tasks.json'),foremanPairingFile:path.join(root,'pair.json')};
 const scope={ownerId:'fixture-owner',deviceId:'fixture-device'},store=new StudioStore(path.join(root,'studio'));fs.writeFileSync(c.foremanPairingFile,JSON.stringify(scope));
 const p=store.create(scope,{name:'Fixture',requestId:'fixture',appId:'app-fixture'}),w=store.workspace(scope,p.projectId);
 copySource(path.resolve(__dirname,'../../foreman/templates/personal-tool'),path.join(w.path,'project'));runtime.ownedTree(w.path,c.aiUid,c.aiGid);
 const e=store.enqueue(scope,{sessionId:'chat',projectId:p.projectId,toolId:'codebuddy',requestId:'build',text:'build',originDeviceId:'phone'}),lease=store.claim(scope,e.executionId),ctx=store.read().contexts[0];
 const name='hm-conversation-'+crypto.randomBytes(10).toString('hex');store.transaction(s=>{s.executions[0].containerName=name;return null;});
 const native=spawnSync('/usr/bin/podman',['run','-d','--rm','--pull=never','--name',name,'--label','io.harmony.execution='+e.executionId,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--entrypoint','/bin/sh',c.aiImage,'-c','sleep 300'],{encoding:'utf8'});assert.equal(native.status,0,native.stderr);t.after(()=>runtime.stopContainer(name));
 const input={...scope,sessionId:'chat',permissionMode:'ask',toolId:'codebuddy',studio:{projectId:p.projectId,workspaceId:w.workspaceId,contextId:ctx.contextId,executionId:e.executionId,fence:lease.fence}};
 let built;try{built=runtime.formalBuild(c,input);}catch(e){assert.fail(e.code+' '+String(e.diagnostic||''));}assert.equal(built.ok,true);assert(built.bytes>0);assert.equal(runtime.verifiedBuild(c,input,built.buildId).sha256,built.sha256);
 assert.throws(()=>runtime.verifiedBuild(c,{...input,studio:{...input.studio,fence:lease.fence+1}},built.buildId),{code:'E_STUDIO_REVOKED'});
 runtime.stopContainer(name);store.finish(scope,e.executionId,lease.fence,'completed',{exited:true});
});
