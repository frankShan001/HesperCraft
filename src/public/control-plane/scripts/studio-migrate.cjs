'use strict';
// Explicit local host-administrator migration; no background adoption. Original
// files, native IDs and signatures remain in place. Inventory contains hashes,
// not file bodies, credentials or native conversation text.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {StudioStore,safeDirectory,relative,copySource,atomic,json,digest}=require('../src/studio-store.cjs');
const {rootFor,paired}=require('../src/studio-runtime.cjs');
const fail=code=>Object.assign(Error(code),{code});
function inventory(c,input){
  const scope=paired(c,input);if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.sessionId||''))throw fail('E_STUDIO_INPUT');
  const key=digest(JSON.stringify([scope.ownerId,scope.deviceId,input.sessionId]));
  const legacy=path.join(c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work'),'conversations',key),work=safeDirectory(path.join(legacy,'workspace'));
  const files=[];let count=0,bytes=0;
  function walk(dir,rel=''){
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){if(['.factory','.codebuddy','oh_modules','node_modules','.hvigor','build','.git'].includes(item.name))continue;
      if(!relative(item.name))throw fail('E_STUDIO_SOURCE_FILE');const r=rel?rel+'/'+item.name:item.name,f=path.join(dir,item.name),st=fs.lstatSync(f);
      if(st.isSymbolicLink()||!st.isDirectory()&&(!st.isFile()||st.nlink!==1))throw fail('E_STUDIO_SOURCE_LINK');
      if(st.isDirectory())walk(f,r);else{if(++count>20000||(bytes+=st.size)>64*1024*1024)throw fail('E_STUDIO_QUOTA');files.push({path:r,bytes:st.size,sha256:digest(fs.readFileSync(f))});}
    }
  }walk(work);files.sort((a,b)=>a.path.localeCompare(b.path));
  return {version:1,sessionId:input.sessionId,scope:digest(JSON.stringify([scope.ownerId,scope.deviceId])),manifestSha256:digest(JSON.stringify(files)),files};
}
function adopt(c,input,review){
  if(review.confirmNewContext!==true||!Array.isArray(review.projects)||!review.projects.length)throw fail('E_STUDIO_MIGRATION_REVIEW');
  const paths=review.projects.map(p=>p.directory);if(paths.some(p=>!relative(p))||paths.some((a,i)=>paths.some((b,j)=>i!==j&&(a===b||a.startsWith(b+'/')||b.startsWith(a+'/')))))throw fail('E_STUDIO_PATH_OVERLAP');
  const current=inventory(c,input);if(current.manifestSha256!==review.manifestSha256)throw fail('E_STUDIO_SOURCE_CHANGED');
  const retained=review.retainedFiles||[];if(!Array.isArray(retained)||new Set(retained).size!==retained.length||retained.some(p=>!relative(p)||!current.files.some(f=>f.path===p)))throw fail('E_STUDIO_MIGRATION_REVIEW');
  if(current.files.some(f=>!review.projects.some(p=>f.path.startsWith(p.directory+'/'))&&!retained.includes(f.path)))throw fail('E_STUDIO_MIGRATION_UNASSIGNED');
  if(!fs.existsSync(path.join(rootFor(c),'registry.json')))throw fail('E_STUDIO_UNAVAILABLE');
  const scope=paired(c,input),store=new StudioStore(rootFor(c)),legacyKey=digest(JSON.stringify([scope.ownerId,scope.deviceId,input.sessionId]));
  const legacy=path.join(c.aiWorkRoot||path.join(path.dirname(c.aiHome),'ai-work'),'conversations',legacyKey),source=path.join(legacy,'workspace');
  const marker=path.join(legacy,'studio-migration.json');if(fs.existsSync(marker)){const prior=json(marker);if(prior.manifestSha256!==current.manifestSha256||digest(JSON.stringify(prior.reviewProjects))!==digest(JSON.stringify(review.projects))||JSON.stringify(prior.retainedFiles||[])!==JSON.stringify(retained))throw fail('E_STUDIO_MIGRATION_REVIEW');return {projects:prior.projects,originalNativePreserved:true};}
  const projects=[];
  for(const mapping of review.projects){
    if(mapping.appId){const apps=json(path.join(path.dirname(rootFor(c)),'applications/apps.json'));
      if(!apps.apps.some(a=>a.appId===mapping.appId&&a.ownerId===scope.ownerId&&a.deviceId===scope.deviceId))throw fail('E_STUDIO_APP_BOUND');}
    let original=source;for(const part of mapping.directory.split('/')){original=path.join(original,part);safeDirectory(original);}
    const project=store.create(scope,{name:mapping.name,appId:mapping.appId,requestId:'migrate-'+digest(JSON.stringify([input.sessionId,mapping.directory])).slice(0,32)}),w=store.workspace(scope,project.projectId);
    const prior=store.read().snapshots.find(r=>r.projectId===project.projectId);
    if(fs.readdirSync(w.path).length&&!prior)throw fail('E_STUDIO_NONEMPTY');
    if(!prior){safeDirectory(path.join(w.path,'project'),true);copySource(original,path.join(w.path,'project'));}
    if(process.platform==='linux'){let at=path.dirname(w.path);const stop=path.join(store.root,'projects');for(;;){fs.chownSync(at,c.foremanUid,c.foremanGid);if(at===stop)break;at=path.dirname(at);}}
    const cp=prior||store.checkpoint(scope,project.projectId,w.workspaceId);store.transaction(s=>{const p=s.projects.find(p=>p.projectId===project.projectId);p.source={kind:'legacy',sessionId:input.sessionId,originalDirectory:mapping.directory,manifestSha256:current.manifestSha256};return null;});projects.push({projectId:project.projectId,snapshotId:cp.snapshotId,directory:mapping.directory});
  }
  // Recheck originals after copying. A mismatch leaves originals and reviewable
  // staged copies, but never enables the new coordinator.
  if(inventory(c,input).manifestSha256!==current.manifestSha256)throw fail('E_STUDIO_SOURCE_CHANGED');
  atomic(path.join(legacy,'studio-migration.json'),{version:1,manifestSha256:current.manifestSha256,reviewProjects:review.projects,retainedFiles:retained,projects,originalNativePreserved:true,newContextsExplicitlyAccepted:true});
  return {projects,originalNativePreserved:true};
}
module.exports={inventory,adopt};
if(require.main===module){
  try{
    if(process.platform!=='linux'||process.getuid()!==0)throw fail('E_STUDIO_ADMIN_REQUIRED');
    const args=process.argv.slice(2);if(args.length<2||!['inventory','adopt'].includes(args[0]))throw fail('E_STUDIO_INPUT');
    const c=require('./node-helper.cjs').loadConfig(),pair=json(c.foremanPairingFile||path.join(c.foremanHome,'relay-pairing.json')),input={...pair,sessionId:args[1]};
    const result=args[0]==='inventory'?inventory(c,input):adopt(c,input,json(args[2]));process.stdout.write(JSON.stringify(result)+'\n');
  }catch(error){process.stderr.write((error.code||'E_STUDIO_MIGRATION')+'\n');process.exitCode=1;}
}
