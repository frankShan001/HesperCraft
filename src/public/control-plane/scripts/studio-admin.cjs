'use strict';
// Host administrator only. No path, process ID, signing identity or command is
// accepted from a conversation. Recovery never guesses that a process exited.
const {rootFor,storeFor,paired,reconcile,reconcileCoordinator}=require('../src/studio-runtime.cjs'),{json,digest,safeDirectory}=require('../src/studio-store.cjs');
const fail=code=>Object.assign(Error(code),{code});
function cleanupPlan(store){const s=store.read(),before=Date.now()-14*86400000;
 const buildIds=s.builds.filter(b=>!b.purgedAt&&['completed','failed'].includes(b.state)&&(b.createdAt||0)>0&&b.createdAt<before&&
   !s.locks[b.workspaceId]&&!s.executions.some(e=>e.executionId===b.executionId&&!['completed','failed','cancelled','interrupted'].includes(e.state))).map(b=>b.buildId).sort();
 return {buildIds,sha256:digest(JSON.stringify(buildIds)),retentionDays:14,sourceAndIdentityPreserved:true};}
function execute(c,input){
 const allowed={init:['op'],list:['op'],checkpoint:['op','projectId','workspaceId'],fork:['op','projectId','snapshotId','name','requestId'],restore:['op','projectId','workspaceId','snapshotId'],retire:['op','projectId'],reconcile:['op','executionId'],reconcileCoordinator:['op','sessionId'],cleanupPlan:['op'],cleanup:['op','review']};
 if(!allowed[input.op]||Object.keys(input).some(k=>!allowed[input.op].includes(k)))throw fail('E_STUDIO_INPUT');
 const pair=json(c.foremanPairingFile||require('node:path').join(c.foremanHome,'relay-pairing.json')),scope=paired(c,pair);
 if(input.op==='init'){
   if(!Number.isSafeInteger(c.foremanUid)||!Number.isSafeInteger(c.foremanGid))throw fail('E_STUDIO_CONFIG');
   const root=rootFor(c);if(require('node:fs').existsSync(root)&&!require('node:fs').existsSync(require('node:path').join(root,'registry.json'))&&require('node:fs').readdirSync(safeDirectory(root)).length)throw fail('E_STUDIO_NONEMPTY');
   safeDirectory(root,true,{uid:c.foremanUid,gid:c.foremanGid});const store=storeFor(c);if(!require('node:fs').existsSync(store.file))store.transaction(()=>null);return {initialized:true,existingRecordsPreserved:true};
 }
 const s=storeFor(c);
 if(input.op==='list'){const state=s.read();return {projects:s.list(scope),workspaces:state.workspaces,executions:s.executions(scope).map(e=>({executionId:e.executionId,projectId:e.projectId,state:e.state})),snapshots:state.snapshots.map(r=>({projectId:r.projectId,snapshotId:r.snapshotId,revision:r.revision,sha256:r.sha256}))};}
 if(input.op==='checkpoint')return s.checkpoint(scope,input.projectId,input.workspaceId);
 if(input.op==='fork')return s.fork(scope,input.projectId,input);
 if(input.op==='restore')return s.restore(scope,input.projectId,input.workspaceId,input.snapshotId);
 if(input.op==='retire')return s.retire(scope,input.projectId);
 if(input.op==='reconcile')return reconcile(c,{...scope,executionId:input.executionId});
 if(input.op==='reconcileCoordinator')return reconcileCoordinator(c,{...scope,sessionId:input.sessionId});
 if(input.op==='cleanupPlan')return cleanupPlan(s);
 if(input.op==='cleanup'){
   const plan=cleanupPlan(s);if(!input.review||input.review.sha256!==plan.sha256||JSON.stringify(input.review.buildIds)!==JSON.stringify(plan.buildIds))throw fail('E_STUDIO_CLEANUP_REVIEW');
   return s.transaction(state=>{if(cleanupPlan(s).sha256!==plan.sha256)throw fail('E_STUDIO_CLEANUP_REVIEW');for(const id of plan.buildIds){
     if(!/^build-[a-f0-9]{24}$/.test(id))throw fail('E_STUDIO_STORAGE');const target=require('node:path').join(s.root,'builds',id);
     if(require('node:fs').existsSync(target)){safeDirectory(target);require('node:fs').rmSync(target,{recursive:true,force:false});}
     state.builds.find(b=>b.buildId===id).purgedAt=Date.now();
   }return {purged:plan.buildIds.length,sourceAndIdentityPreserved:true};});
 }
}
module.exports={execute,cleanupPlan};
if(require.main===module){try{if(process.platform!=='linux'||process.getuid()!==0)throw fail('E_STUDIO_ADMIN_REQUIRED');const raw=require('node:fs').readFileSync(0,'utf8');if(Buffer.byteLength(raw)>65536)throw fail('E_STUDIO_INPUT');const result=execute(require('./node-helper.cjs').loadConfig(),JSON.parse(raw));process.stdout.write(JSON.stringify(result)+'\n');}catch(e){process.stderr.write((e.code||'E_STUDIO_ADMIN')+'\n');process.exitCode=1;}}
