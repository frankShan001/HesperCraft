'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {StudioStore,digest}=require('../src/studio-store.cjs'),{inventory,adopt}=require('../scripts/studio-migrate.cjs'),{execute}=require('../scripts/studio-admin.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-admin-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const scope={ownerId:'owner',deviceId:'device'},c={foremanTaskFile:path.join(root,'tasks.json'),foremanPairingFile:path.join(root,'pair.json'),aiWorkRoot:path.join(root,'ai'),foremanUid:process.getuid?.()||0,foremanGid:process.getgid?.()||0};fs.writeFileSync(c.foremanPairingFile,JSON.stringify(scope));const store=new StudioStore(path.join(root,'studio'));store.transaction(()=>null);const legacy=path.join(c.aiWorkRoot,'conversations',digest(JSON.stringify(['owner','device','chat']))),work=path.join(legacy,'workspace');fs.mkdirSync(path.join(work,'timer'),{recursive:true});fs.mkdirSync(path.join(work,'ledger'));fs.writeFileSync(path.join(work,'timer/main.ets'),'timer');fs.writeFileSync(path.join(work,'ledger/main.ets'),'ledger');fs.writeFileSync(path.join(legacy,'codebuddy.json'),'{"nativeSessionId":"historic"}');return {root,c,scope,store,legacy,work};}
test('reviewed two-app migration is idempotent and preserves both original code and native IDs',t=>{
 const f=fixture(t),before=inventory(f.c,{...f.scope,sessionId:'chat'}),review={confirmNewContext:true,manifestSha256:before.manifestSha256,projects:[{directory:'timer',name:'Timer'},{directory:'ledger',name:'Ledger'}]};
 const result=adopt(f.c,{...f.scope,sessionId:'chat'},review);assert.equal(result.projects.length,2);assert.deepEqual(adopt(f.c,{...f.scope,sessionId:'chat'},review),result);
 assert.equal(inventory(f.c,{...f.scope,sessionId:'chat'}).manifestSha256,before.manifestSha256);assert.equal(JSON.parse(fs.readFileSync(path.join(f.legacy,'codebuddy.json'))).nativeSessionId,'historic');
 const a=f.store.workspace(f.scope,result.projects[0].projectId),b=f.store.workspace(f.scope,result.projects[1].projectId);assert.notEqual(a.path,b.path);assert.equal(fs.readFileSync(path.join(a.path,'project/main.ets'),'utf8'),'timer');assert.equal(f.store.get(f.scope,result.projects[0].projectId).source.kind,'legacy');
});
test('migration requires every source file to be assigned or explicitly retained',t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.work,'compiler.log'),'historic');const current=inventory(f.c,{...f.scope,sessionId:'chat'}),review={confirmNewContext:true,manifestSha256:current.manifestSha256,projects:[{directory:'timer',name:'Timer'},{directory:'ledger',name:'Ledger'}]};
 assert.throws(()=>adopt(f.c,{...f.scope,sessionId:'chat'},review),{code:'E_STUDIO_MIGRATION_UNASSIGNED'});const result=adopt(f.c,{...f.scope,sessionId:'chat'},{...review,retainedFiles:['compiler.log']});assert.equal(result.projects.length,2);assert.equal(fs.readFileSync(path.join(f.work,'compiler.log'),'utf8'),'historic');
});
test('Linux root administration retains Foreman ownership and its ability to read allocated metadata',{skip:process.platform!=='linux'||process.getuid()!==0},t=>{
 const f=fixture(t);fs.chownSync(f.root,65534,65534);const c={...f.c,foremanUid:65534,foremanGid:65534,foremanTaskFile:path.join(f.root,'owned/tasks.json')};execute(c,{op:'init'});
 const root=path.join(f.root,'owned/studio'),store=new StudioStore(root),p=store.create(f.scope,{name:'Owned',requestId:'owned'}),w=store.workspace(f.scope,p.projectId),cp=store.checkpoint(f.scope,p.projectId,w.workspaceId),branch=store.fork(f.scope,p.projectId,{name:'branch',requestId:'branch',snapshotId:cp.snapshotId});
 const script='const fs=require("fs");JSON.parse(fs.readFileSync('+JSON.stringify(store.file)+'));fs.lstatSync('+JSON.stringify(w.path)+');fs.lstatSync('+JSON.stringify(store.workspace(f.scope,p.projectId,branch.workspaceId).path)+');';
 const result=require('node:child_process').spawnSync(process.execPath,['-e',script],{uid:65534,gid:65534,encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.equal(fs.statSync(store.file).uid,65534);
});
test('offline initialization is idempotent, keeps registry ownership and never adopts an unknown directory',t=>{
 const f=fixture(t),c={...f.c,foremanTaskFile:path.join(f.root,'fresh/tasks.json')};assert(execute(c,{op:'init'}).initialized);assert(execute(c,{op:'init'}).existingRecordsPreserved);
 assert.equal(fs.statSync(path.join(f.root,'fresh/studio/registry.json')).uid,process.getuid?.()||0);
 const unknown={...f.c,foremanTaskFile:path.join(f.root,'unknown/tasks.json')};fs.mkdirSync(path.join(f.root,'unknown/studio'),{recursive:true});fs.writeFileSync(path.join(f.root,'unknown/studio/keep'),'unknown');assert.throws(()=>execute(unknown,{op:'init'}),{code:'E_STUDIO_NONEMPTY'});
});
test('cleanup requires the exact reviewed list and never removes a running build or source',t=>{
 const f=fixture(t),old='build-'+'a'.repeat(24),active='build-'+'b'.repeat(24),p=f.store.create(f.scope,{name:'Keep',requestId:'keep'});
 for(const id of [old,active]){const dir=path.join(f.store.root,'builds',id);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'artifact'),'generated');}
 f.store.transaction(s=>{s.builds.push(...[old,active].map((buildId,i)=>({buildId,state:i?'building':'completed',createdAt:Date.now()-15*86400000,executionId:'e'+i})));return null;});
 const plan=execute(f.c,{op:'cleanupPlan'});assert.deepEqual(plan.buildIds,[old]);assert.throws(()=>execute(f.c,{op:'cleanup',review:{...plan,sha256:'bad'}}),{code:'E_STUDIO_CLEANUP_REVIEW'});
 assert.equal(execute(f.c,{op:'cleanup',review:plan}).purged,1);assert(fs.existsSync(path.join(f.store.root,'builds',active)));assert(fs.existsSync(f.store.workspace(f.scope,p.projectId).path));
});
test('migration rejects stale inventories and overlapping mappings; admin restore starts a new context and retains old source',t=>{
 const f=fixture(t),read=()=>inventory(f.c,{...f.scope,sessionId:'chat'}),before=read();fs.writeFileSync(path.join(f.work,'timer/main.ets'),'changed');
 assert.throws(()=>adopt(f.c,{...f.scope,sessionId:'chat'},{confirmNewContext:true,manifestSha256:before.manifestSha256,projects:[{directory:'timer',name:'Timer'}]}),{code:'E_STUDIO_SOURCE_CHANGED'});
 assert.throws(()=>adopt(f.c,{...f.scope,sessionId:'chat'},{confirmNewContext:true,manifestSha256:read().manifestSha256,projects:[{directory:'timer',name:'Timer'},{directory:'timer/sub',name:'Other'}]}),{code:'E_STUDIO_PATH_OVERLAP'});
 const p=f.store.create(f.scope,{name:'Project',requestId:'p'}),w=f.store.workspace(f.scope,p.projectId),ctx=f.store.context(f.scope,{sessionId:'chat',projectId:p.projectId,toolId:'codebuddy'});fs.writeFileSync(path.join(w.path,'source'),'before');
 const cp=execute(f.c,{op:'checkpoint',projectId:p.projectId});fs.writeFileSync(path.join(w.path,'source'),'after');execute(f.c,{op:'restore',projectId:p.projectId,snapshotId:cp.snapshotId});
 assert.equal(fs.readFileSync(path.join(w.path,'source'),'utf8'),'before');assert.notEqual(f.store.context(f.scope,{sessionId:'chat',projectId:p.projectId,toolId:'codebuddy'}).contextId,ctx.contextId);assert.throws(()=>execute(f.c,{op:'restore',projectId:p.projectId,snapshotId:cp.snapshotId,path:'/etc'}),{code:'E_STUDIO_INPUT'});
});
