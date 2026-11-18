'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),crypto=require('node:crypto');
const {spawnSync,spawn}=require('node:child_process');
const {StudioStore}=require('../src/studio-store.cjs'),runtime=require('../src/studio-runtime.cjs'),{startEgress}=require('../src/studio-egress.cjs');
const enabled=process.platform==='linux'&&process.getuid()===0&&/^(?:sha256:)?[a-f0-9]{64}$/.test(process.env.STUDIO_TEST_IMAGE||'')&&process.env.STUDIO_TEST_NODE_ROOT;
const options={skip:!enabled?'requires explicit isolated Linux root/container fixture':false};
const scope={ownerId:'fixture-owner',deviceId:'fixture-canonical'};
function run(args){const r=spawnSync('/usr/bin/podman',args,{encoding:'utf8',timeout:30000,maxBuffer:65536});assert.equal(r.status,0,String(r.stderr).slice(-600));return r.stdout;}
function runAsync(args){return new Promise((resolve,reject)=>{const c=spawn('/usr/bin/podman',args,{stdio:['ignore','pipe','pipe']});let out='',err='';const timer=setTimeout(()=>{c.kill();reject(Error('E_FIXTURE_TIMEOUT'));},30000);c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>err+=b);c.on('error',reject);c.on('close',code=>{clearTimeout(timer);code?reject(Error(err.slice(-500))):resolve(out);});});}
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'hcraft-studio-kernel-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const store=new StudioStore(path.join(root,'studio'));
 const p=store.create(scope,{name:'App',requestId:'create'}),w=store.workspace(scope,p.projectId);runtime.ownedTree(w.path,65534,65534);
 return {root,store,p,w};}
function args(f,extra=[]){return ['run','--pull=never','--rm','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user','65534:65534',
 '--mount',`type=bind,src=${f.w.path},dst=/work,rw`,'--mount',`type=bind,src=${process.env.STUDIO_TEST_NODE_ROOT},dst=/runtime,ro`,...extra,'--entrypoint','/runtime/bin/node',process.env.STUDIO_TEST_IMAGE];}
test('real containers permit only the current project; native absolute paths and symlinks cannot write a sibling snapshot',options,t=>{
 const f=fixture(t),other=path.join(f.root,'other');fs.mkdirSync(other,{mode:0o755});fs.writeFileSync(path.join(other,'value'),'private',{mode:0o444});
 const script=`const fs=require('fs');fs.writeFileSync('/work/value','mine');let denied=0;for(const p of ['/reference/value','/etc/studio-fixture','${f.store.file}']){try{fs.appendFileSync(p,'bad')}catch{denied++}}fs.symlinkSync('/reference/value','/work/link');try{fs.appendFileSync('/work/link','bad')}catch{denied++}console.log(JSON.stringify({denied,value:fs.readFileSync('/work/value','utf8')}));`;
 const result=JSON.parse(run([...args(f,['--mount',`type=bind,src=${other},dst=/reference,ro`]),'-e',script]));assert.equal(result.denied,4);assert.equal(result.value,'mine');assert.equal(fs.readFileSync(path.join(other,'value'),'utf8'),'private');
 fs.unlinkSync(path.join(f.w.path,'link'));
});
test('a live native process is frozen for checkpointing and all writable descendants stop before releasing its lease',options,t=>{
 const f=fixture(t),e=f.store.enqueue(scope,{sessionId:'chat',projectId:f.p.projectId,toolId:'codebuddy',requestId:'write',text:'write',originDeviceId:'phone'}),lease=f.store.claim(scope,e.executionId);
 const name='hm-conversation-'+crypto.randomBytes(10).toString('hex');f.store.transaction(s=>{s.executions.find(x=>x.executionId===e.executionId).containerName=name;return null;});
 const a=args(f,['--name',name,'--label','io.harmony.execution='+e.executionId]);a.splice(1,0,'-d');run([...a,'-e',`const fs=require('fs');let n=0;setInterval(()=>fs.writeFileSync('/work/tick.txt',String(++n)),20)`]);
 t.after(()=>spawnSync('/usr/bin/podman',['rm','-f',name],{stdio:'ignore'}));
 const pair=path.join(f.root,'pair.json');fs.writeFileSync(pair,JSON.stringify(scope));const context=f.store.read().contexts[0],input={...scope,sessionId:'chat',permissionMode:'ask',toolId:'codebuddy',studio:{projectId:f.p.projectId,workspaceId:f.w.workspaceId,contextId:context.contextId,executionId:e.executionId,fence:lease.fence}};
 const c={foremanTaskFile:path.join(f.root,'tasks.json'),foremanPairingFile:pair,foremanUid:0};
 let paused=false;const runner=(command,parameters,opts)=>{const r=spawnSync(command,parameters,opts);if(parameters[0]==='pause'&&r.status===0){const before=fs.existsSync(path.join(f.w.path,'tick.txt'))?fs.readFileSync(path.join(f.w.path,'tick.txt'),'utf8'):'';Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60);const after=fs.existsSync(path.join(f.w.path,'tick.txt'))?fs.readFileSync(path.join(f.w.path,'tick.txt'),'utf8'):'';assert.equal(before,after);paused=true;}return r;};
 runtime.frozenCheckpoint(c,input,{runner});assert(paused);assert(runtime.stopContainer(name));f.store.finish(scope,e.executionId,lease.fence,'completed',{exited:true});assert.equal(f.store.read().locks[f.w.workspaceId],undefined);
});
test('a network-none CLI reaches only the root-authorized model through its Unix proxy',options,async t=>{
 const f=fixture(t),io=path.join(f.root,'io');fs.mkdirSync(io,{mode:0o700});fs.chownSync(io,65534,65534);
 const server=http.createServer((req,res)=>res.end('fixture-model-endpoint'));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const port=server.address().port,endpoint='http://127.0.0.1:'+port,proxy=await startEgress(path.join(io,'egress.sock'),{toolId:'codebuddy',endpoint});fs.chmodSync(path.join(io,'egress.sock'),0o600);fs.chownSync(path.join(io,'egress.sock'),65534,65534);t.after(()=>proxy.close());
 const bridge=path.resolve(__dirname,'../scripts'),script=`const net=require('net');let direct=false;const req=net.connect({host:'127.0.0.1',port:${port}},()=>{direct=true;req.destroy()});req.on('error',async()=>{try{const r=await fetch('http://studio-model.internal:${port}/probe');console.log(JSON.stringify({direct,body:await r.text()}));process.exit(0)}catch(e){console.error(e);process.exit(2)}});req.setTimeout(1000,()=>req.destroy());`;
 const result=JSON.parse(await runAsync([...args(f,['--mount',`type=bind,src=${io},dst=/io,rw`,'--mount',`type=bind,src=${bridge},dst=/bridge,ro`]),'/bridge/studio-net-client.cjs','acp','/runtime/bin/node','-e',script]));
 assert.equal(result.direct,false);assert.equal(result.body,'fixture-model-endpoint');
});
