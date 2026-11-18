'use strict';
const test=require('node:test'); const assert=require('node:assert/strict'); const {RemoteSandboxRunner}=require('../src/remote');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
test('remote build sends only fixed project fields',async()=>{let sent;const r=new RemoteSandboxRunner({request:async p=>(sent=p,{built:true})});await r.build({repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:'',image:'evil',command:'evil'});assert.deepEqual(Object.keys(sent).sort(),['operation','project']);assert.deepEqual(Object.keys(sent.project).sort(),['commit','repository','subPath']);});
test('remote runner rejects private access instead of silently dropping it',async()=>{let calls=0;const r=new RemoteSandboxRunner({request:async()=>{calls++;}});await assert.rejects(r.build({repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:'',access:{ownerId:'one'}}),{code:'E_SOURCE_AUTH'});assert.equal(calls,0);});
test('private runner forwards only a fixed archive and strips account metadata from worker project',async()=>{const {PrivateSourceRunner}=require('../src/remote');let sent;const archive={path:'/fixed/archive.tar',bytes:1024,sha256:'b'.repeat(64)};const source={withArchive:async(project,fn)=>{assert.equal(project.access.ownerId,'owner');return fn(archive);}};const remote={buildArchive:async(project,a,options)=>(sent={project,a,options},{built:true})};const runner=new PrivateSourceRunner({source,remote,ownerId:'owner',deviceId:'device'});const project={repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:'',access:{platform:'github',accountId:'account',repositoryId:'42'}};await runner.buildRetained(project);assert.equal(sent.a,archive);assert.equal(sent.project.access,undefined);assert.equal(sent.options.retained,true);await assert.rejects(runner.build({...project,access:{...project.access,ownerId:'other'}}),{code:'E_SOURCE_AUTH'});});
test('probe cannot carry a project',async()=>{let sent;const r=new RemoteSandboxRunner({request:async p=>(sent=p,{built:true})});await r.probe();assert.deepEqual(sent,{operation:'probe'});});
test('invalid bridge does not expose subprocess output',async()=>{const r=new RemoteSandboxRunner({python:'missing-harmony-python-executable'});await assert.rejects(r.probe(),e=>e.code==='E_SANDBOX_UNAVAILABLE');});
test('descriptor is validated before bridge access',async()=>{let invoked=0;const r=new RemoteSandboxRunner({request:async()=>{invoked++;}});for(const project of [{repository:'https://github.com/a/b',commit:'bad'}, {repository:'https://example.com/a/b',commit:'a'.repeat(40)}, {repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:'../x'}, {repository:'https://user:pass@github.com/a/b',commit:'a'.repeat(40)}]) await assert.rejects(r.build(project));assert.equal(invoked,0);});
test('retained protocol sends fixed fields and checks chunk arguments',async()=>{let calls=[];const r=new RemoteSandboxRunner({request:async p=>{calls.push(p);return p.operation==='deleteArtifact'?{deleted:true}:{};}});const artifactId='b'.repeat(64);await r.buildRetained({repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:'',path:'ignored'});await r.readArtifact({artifactId,offset:0,length:24576,path:'ignored'});await r.deleteArtifact(artifactId);assert.deepEqual(calls.map(x=>Object.keys(x).sort()),[['operation','project'],['artifactId','length','offset','operation'],['artifactId','operation']]);for(const x of [{artifactId:'../x',offset:0,length:1},{artifactId,offset:-1,length:1},{artifactId,offset:0,length:24577}])await assert.rejects(r.readArtifact(x),{code:'E_SANDBOX_REQUEST'});});
test('stream process rejects oversized and truncated frames',async()=>{const {spawn}=require('node:child_process');for(const script of ["process.stdout.write('x'.repeat(65537))","process.stdout.write('{')"]){const r=new RemoteSandboxRunner({spawnStream:(_p,_a,o)=>spawn(process.execPath,['-e',script],{...o,cwd:os.tmpdir()})});await assert.rejects(r.streamArtifact('b'.repeat(64),async()=>{}),{code:'E_SANDBOX_OUTPUT'});}});
test('stream timeout interrupts a blocked consumer',async()=>{const {spawn}=require('node:child_process');const r=new RemoteSandboxRunner({streamTimeoutMs:500,spawnStream:(_p,_a,o)=>spawn(process.execPath,['-e',"process.stdout.write(JSON.stringify({type:'header',bytes:1})+'\\n');setInterval(()=>{},1000)"],{...o,cwd:os.tmpdir()})});await assert.rejects(r.streamArtifact('b'.repeat(64),()=>new Promise(()=>{})),{code:'E_SANDBOX_TIMEOUT'});});
test('buildRetained accepts only fixed factory identity patch',async()=>{let payload;const r=new RemoteSandboxRunner({request:async p=>(payload=p,{})});const project={repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:''};const identityPatch={bundleName:'com.harmonyfactory.app.a'+'b'.repeat(16),versionCode:1,versionName:'1.0.0'};await r.buildRetained(project,{identityPatch});assert.deepEqual(payload.identityPatch,identityPatch);await assert.rejects(r.buildRetained(project,{identityPatch:{...identityPatch,path:'bad'}}),{code:'E_SANDBOX_IDENTITY'});await assert.rejects(r.buildRetained(project,{path:'bad'}),{code:'E_SANDBOX_REQUEST'});});
test('inspect uses bounded RPC and preserves declared versus unknown permissions',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'remote-inspect-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const files={'.git/HEAD':'ref: refs/heads/main\n','AppScope/app.json5':"{app:{bundleName:'org.example.remote',versionCode:1}}",
    'entry/src/main/module.json5':"{module:{name:'entry',type:'entry',requestPermissions:[{name:'ohos.permission.INTERNET'}]}}",
    'build-profile.json5':"{modules:[{name:'entry'}]}",'oh-package.json5':"{name:'remote'}",
    'entry/oh-package.json5':"{name:'entry'}",
    'LICENSE':'MIT License\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software to deal in the Software without restriction.'};
  for(const [relative,data] of Object.entries(files)){const file=path.join(root,relative);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data);}
  const {SandboxRunner}=require('../src/index');
  const inspector=new SandboxRunner();inspector.withSource=async(_project,fn)=>fn(root,root,root);
  const sent=[];
  const runner=new RemoteSandboxRunner({request:async payload=>{
    sent.push(payload);
    return inspector.inspect({...payload.project,license:payload.declarations.license,
      ...(payload.declarations.permissionsDeclared?{permissions:payload.declarations.permissions}:{})},
    {permissionsDeclared:payload.declarations.permissionsDeclared});
  }});
  const project={repository:'https://github.com/example/remote',commit:'a'.repeat(40),subPath:'',permissions:[],license:'MIT'};
  const center=await runner.inspect(project);
  assert.ok(center.checks.issues.some(issue=>issue.code==='E_PERMISSION_MISMATCH'));
  const personal=await runner.inspect(project,{permissionsDeclared:false});
  assert.ok(!personal.checks.issues.some(issue=>issue.code==='E_PERMISSION_MISMATCH'));
  assert.deepEqual(sent.map(item=>item.operation),['inspect','inspect']);
  assert.deepEqual(Object.keys(sent[0]).sort(),['declarations','operation','project']);
  assert.deepEqual(sent[0].declarations,{permissionsDeclared:true,license:'MIT',permissions:[]});
  assert.deepEqual(sent[1].declarations,{permissionsDeclared:false,license:'MIT'});
  assert(await fs.stat(path.join(root,'.git/HEAD')));
  await assert.rejects(runner.inspect({...project,permissions:'not-an-array'}),{code:'E_PROJECT_INPUT'});
});
test('inspect request and response schemas reject injected operations, false declarations and forged evidence',async()=>{
  const {checkedInspectRequest,checkedInspectResult}=require('../src/remote_inspect');
  const project={repository:'https://github.com/a/b',commit:'a'.repeat(40),subPath:''};
  const valid={operation:'inspect',project,declarations:{permissionsDeclared:false,license:''}};
  assert.deepEqual(checkedInspectRequest(valid),valid);
  for(const value of [
    {...valid,command:'git'},
    {...valid,project:{...project,path:'/tmp'}},
    {...valid,project:{...project,repository:'https://example.com/a/b'}},
    {...valid,declarations:{permissionsDeclared:false,license:'',permissions:[]}},
    {...valid,declarations:{permissionsDeclared:true,license:''}},
    {...valid,declarations:{permissionsDeclared:true,license:'',permissions:['x'.repeat(151)]}},
    {...valid,declarations:{permissionsDeclared:false,license:'x'.repeat(101)}}
  ])assert.throws(()=>checkedInspectRequest(value),{code:'E_SANDBOX_REQUEST'});
  assert.throws(()=>checkedInspectResult({commit:project.commit,metadata:[],checks:{}},project.commit),{code:'E_SOURCE_INSPECT'});
  const runner=new RemoteSandboxRunner({request:async()=>({commit:project.commit,metadata:[],checks:{}})});
  await assert.rejects(runner.inspect({...project,permissions:[],license:''}),{code:'E_SOURCE_INSPECT'});
});
