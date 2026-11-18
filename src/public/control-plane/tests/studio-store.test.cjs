'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {StudioStore}=require('../src/studio-store.cjs');
const owner={ownerId:'owner',deviceId:'canonical'},foreign={ownerId:'stranger',deviceId:'canonical'};
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-store-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new StudioStore(root);return s;}
const create=(s,name,key=name)=>s.create(owner,{name,requestId:key});
test('privileged checkpoints remain readable by the store service owner', {skip:process.platform!=='linux'||process.getuid?.()!==0},t=>{
 const outer=fs.mkdtempSync(path.join(os.tmpdir(),'studio-permission-'));fs.chmodSync(outer,0o755);
 t.after(()=>fs.rmSync(outer,{recursive:true,force:true}));
 const root=path.join(outer,'store');fs.mkdirSync(root,{mode:0o700});fs.chownSync(root,65534,65534);
 const s=new StudioStore(root),p=create(s,'Private'),w=s.workspace(owner,p.projectId);
 fs.writeFileSync(path.join(w.path,'main.ets'),'fixed source');
 const container=path.join(root,'projects',p.projectId,'checkpoints');fs.mkdirSync(container,{mode:0o700});
 assert.equal(fs.statSync(container).uid,0);
 const cp=s.checkpoint(owner,p.projectId,w.workspaceId),snapshot=s.snapshot(owner,p.projectId,cp.snapshotId);
 assert.equal(fs.statSync(container).uid,65534);
 assert.equal(fs.statSync(path.dirname(snapshot.path)).uid,65534);
 const file=path.join(snapshot.path,'main.ets');
 const {spawnSync}=require('node:child_process');
 const read=spawnSync(process.execPath,['-e','process.stdout.write(require("fs").readFileSync(process.argv[1],"utf8"))',file],{uid:65534,gid:65534,cwd:'/tmp',encoding:'utf8'});
 assert.equal(read.status,0,read.stderr);assert.equal(read.stdout,'fixed source');
 assert.equal(fs.statSync(root).mode&0o077,0);
});
test('projects are service allocated, app ownership is unique and owner scope cannot be forged',t=>{
 const s=fixture(t),a=create(s,'Timer'),b=create(s,'Ledger');assert.notEqual(a.projectId,b.projectId);assert.notEqual(s.workspace(owner,a.projectId).path,s.workspace(owner,b.projectId).path);
 assert.equal(create(s,'Timer').projectId,a.projectId);assert.throws(()=>create(s,'Other','Timer'),{code:'E_STUDIO_CONFLICT'});
 s.bindApp(owner,a.projectId,'app-a');assert.throws(()=>s.bindApp(owner,b.projectId,'app-a'),{code:'E_STUDIO_APP_BOUND'});
 assert.throws(()=>s.get(foreign,a.projectId),{code:'E_STUDIO_PROJECT'});assert.deepEqual(s.list(foreign),[]);
 assert.throws(()=>s.workspace(owner,a.projectId,b.workspaceId),{code:'E_STUDIO_WORKSPACE'});
});
test('updating fixed source allocates a fresh workspace and retains old edits and application identity',t=>{
 const s=fixture(t),p=create(s,'A'),old=s.workspace(owner,p.projectId);s.bindApp(owner,p.projectId,'app-original');fs.mkdirSync(path.join(old.path,'project'));fs.writeFileSync(path.join(old.path,'project/main.ets'),'my edits');
 const checkout=path.join(s.root,'incoming');fs.mkdirSync(checkout);fs.writeFileSync(path.join(checkout,'main.ets'),'new fixed source');
 const source={kind:'imported',repository:'https://github.com/example/app',commit:'f'.repeat(40),subPath:''},next=s.updateSource(owner,p.projectId,source,checkout,'update');
 assert.equal(next.appId,'app-original');assert.notEqual(next.workspaceId,old.workspaceId);assert.equal(fs.readFileSync(path.join(old.path,'project/main.ets'),'utf8'),'my edits');assert.equal(fs.readFileSync(path.join(s.workspace(owner,p.projectId).path,'project/main.ets'),'utf8'),'new fixed source');
 assert.equal(s.updateSource(owner,p.projectId,source,checkout,'update').workspaceId,next.workspaceId);
 const e=s.enqueue(owner,{sessionId:'chat',projectId:p.projectId,toolId:'codebuddy',requestId:'write',text:'write',originDeviceId:'phone'});s.claim(owner,e.executionId);
 assert.throws(()=>s.updateSource(owner,p.projectId,{...source,commit:'e'.repeat(40)},checkout,'busy'),{code:'E_STUDIO_WORKSPACE_BUSY'});
});
test('queued work prevents archival and restoring a workspace beneath its admitted context',t=>{
 const s=fixture(t),p=create(s,'A'),w=s.workspace(owner,p.projectId),cp=s.checkpoint(owner,p.projectId,w.workspaceId);enqueue(s,p,'queued');
 assert.throws(()=>s.retire(owner,p.projectId),{code:'E_STUDIO_WORKSPACE_BUSY'});assert.throws(()=>s.restore(owner,p.projectId,w.workspaceId,cp.snapshotId),{code:'E_STUDIO_WORKSPACE_BUSY'});
});
test('a multi-app admission commits no execution when the last target fails validation',t=>{
 const s=fixture(t),p=create(s,'A');assert.throws(()=>s.enqueueMany(owner,[{sessionId:'chat',projectId:p.projectId,toolId:'codebuddy',requestId:'one',text:'edit',originDeviceId:'phone'},{sessionId:'chat',projectId:'unknown',toolId:'codebuddy',requestId:'two',text:'edit',originDeviceId:'phone'}]),{code:'E_STUDIO_PROJECT'});
 assert.equal(s.executions(owner).length,0);
});
test('contexts belong to conversation/project/workspace/CLI and do not reuse another native context',t=>{
 const s=fixture(t),a=create(s,'A'),b=create(s,'B');const one=s.context(owner,{sessionId:'chat',projectId:a.projectId,toolId:'codebuddy'});
 assert.equal(s.context(owner,{sessionId:'chat',projectId:a.projectId,toolId:'codebuddy'}).contextId,one.contextId);
 assert.notEqual(s.context(owner,{sessionId:'chat',projectId:b.projectId,toolId:'codebuddy'}).contextId,one.contextId);
 assert.notEqual(s.context(owner,{sessionId:'chat',projectId:a.projectId,toolId:'codearts'}).contextId,one.contextId);
});
function enqueue(s,p,requestId,extra={}){return s.enqueue(owner,{sessionId:'chat',projectId:p.projectId,toolId:'codebuddy',requestId,text:'change file',originDeviceId:'phone',...extra});}
test('write leases fence another writer and are not released by an unknown process exit',t=>{
 const s=fixture(t),p=create(s,'A'),one=enqueue(s,p,'one'),two=enqueue(s,p,'two'),lease=s.claim(owner,one.executionId);
 assert.equal(s.claim(owner,two.executionId),null);assert.throws(()=>s.assertExecution(owner,one.executionId,lease.fence+1),{code:'E_STUDIO_REVOKED'});
 s.finish(owner,one.executionId,lease.fence,'completed',{exited:false});assert.equal(s.claim(owner,two.executionId),null);
 assert.equal(s.executions(owner)[0].state,'quarantined');
});
test('cold recovery quarantines running processes and never automatically replays a queued side effect',t=>{
 const s=fixture(t),p=create(s,'A'),one=enqueue(s,p,'one'),two=enqueue(s,p,'two');s.claim(owner,one.executionId);
 const fresh=new StudioStore(s.root);assert.deepEqual(fresh.recover(),[one.executionId]);assert.equal(fresh.claim(owner,two.executionId),null);
});
test('a snapshot remains pinned after edits and refuses linked source files',t=>{
 const s=fixture(t),p=create(s,'A'),w=s.workspace(owner,p.projectId);fs.writeFileSync(path.join(w.path,'main.ets'),'before');
 const cp=s.checkpoint(owner,p.projectId,w.workspaceId);fs.writeFileSync(path.join(w.path,'main.ets'),'after');
 assert.equal(fs.readFileSync(path.join(s.snapshot(owner,p.projectId,cp.snapshotId).path,'main.ets'),'utf8'),'before');
 const outside=path.join(s.root,'secret');fs.writeFileSync(outside,'private');fs.linkSync(outside,path.join(w.path,'linked'));
 assert.throws(()=>s.checkpoint(owner,p.projectId,w.workspaceId),{code:'E_STUDIO_SOURCE_FILE'});
});
test('external import pins provenance and never adopts an existing writable directory',t=>{
 const s=fixture(t),origin={kind:'imported',repository:'https://github.com/example/app',commit:'a'.repeat(40),subPath:''};
 const p=s.create(owner,{name:'Imported',requestId:'import',source:origin}),source=path.join(s.root,'source-fixture');fs.mkdirSync(source);fs.writeFileSync(path.join(source,'main.ets'),'original');
 assert.throws(()=>s.importSource(owner,p.projectId,source,{...origin,commit:'b'.repeat(40)}),{code:'E_STUDIO_SOURCE'});
 const result=s.importSource(owner,p.projectId,source,origin),w=s.workspace(owner,p.projectId);fs.writeFileSync(path.join(w.path,'project','main.ets'),'modified');
 assert.equal(fs.readFileSync(path.join(s.root,'sources',result.source.sourceId,'project','main.ets'),'utf8'),'original');
 const second=s.create(owner,{name:'Imported copy',requestId:'import-two',source:origin});s.importSource(owner,second.projectId,source,origin);
 assert.equal(fs.readFileSync(path.join(s.workspace(owner,second.projectId).path,'project','main.ets'),'utf8'),'original');
 assert.throws(()=>s.importSource(owner,p.projectId,source,origin),{code:'E_STUDIO_NONEMPTY'});
});
test('source input paths reject traversal, absolute paths, credentials and scope mismatches',t=>{
 const s=fixture(t);for(const subPath of ['../other','/etc','a//b'])assert.throws(()=>s.create(owner,{name:'bad',requestId:'bad',source:{kind:'imported',repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath}}),{code:'E_STUDIO_SOURCE'});
 const p=create(s,'A'),w=s.workspace(owner,p.projectId);fs.writeFileSync(path.join(w.path,'.env'),'password');assert.throws(()=>s.checkpoint(owner,p.projectId,w.workspaceId),{code:'E_STUDIO_SOURCE_FILE'});
});
test('branches have separate writable directories and restoring retains the previous tree without changing app identity',t=>{
 const s=fixture(t),p=create(s,'A'),w=s.workspace(owner,p.projectId);s.bindApp(owner,p.projectId,'app-one');fs.writeFileSync(path.join(w.path,'main.ets'),'original');
 const snapshot=s.checkpoint(owner,p.projectId,w.workspaceId),branch=s.fork(owner,p.projectId,{snapshotId:snapshot.snapshotId,name:'experiment',requestId:'branch'});
 assert.notEqual(s.workspace(owner,p.projectId,branch.workspaceId).path,w.path);fs.writeFileSync(path.join(w.path,'main.ets'),'changed');
 const restored=s.restore(owner,p.projectId,w.workspaceId,snapshot.snapshotId);assert.equal(fs.readFileSync(path.join(w.path,'main.ets'),'utf8'),'original');assert.equal(s.get(owner,p.projectId).appId,'app-one');
 assert.equal(fs.readFileSync(path.join(s.root,'quarantine',restored.rollback,'main.ets'),'utf8'),'changed');
});
