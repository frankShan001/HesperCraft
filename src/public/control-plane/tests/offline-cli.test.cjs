'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {plan}=require('../scripts/offline-cli.cjs');const {authorizeCaller}=require('../scripts/node-helper.cjs');
test('offline planning authenticates root manifest, binds version and archive hash without network',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'offline-cli-plan-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const content=JSON.stringify({version:1,bundles:[{tool:'codex',version:'1.2.3',file:'codex-linux-x64-npm-cache.tar',sha256:'a'.repeat(64),platform:'linux-x64-glibc'}]});
 fs.writeFileSync(path.join(root,'manifest.json'),content);fs.writeFileSync(path.join(root,'codex-linux-x64-npm-cache.tar'),'fixture');
 const config={offlineCliManifestSha256:crypto.createHash('sha256').update(content).digest('hex')},options={root,regular:(p)=>fs.statSync(p)};
 const value=plan(config,'codex',undefined,options);assert.equal(value.version,'1.2.3');assert.equal(value.offline,true);assert.equal(value.integrity,'sha256-'+Buffer.from('a'.repeat(64),'hex').toString('base64'));
 assert.throws(()=>plan(config,'codex','1.2.4',options),{code:'E_OFFLINE_MANIFEST'});
 assert.throws(()=>plan({...config,offlineCliManifestSha256:'0'.repeat(64)},'codex',undefined,options),{code:'E_OFFLINE_HASH'});
 assert.equal(plan({},'codex',undefined,options),null);assert.equal(plan(config,'unknown',undefined,options),null);
 assert.equal(authorizeCaller('tool.plan',{controlUid:51,foremanUid:52},{SUDO_UID:'51'}),'control');
 assert.throws(()=>authorizeCaller('tool.plan',{controlUid:51,foremanUid:52},{SUDO_UID:'52'}),{code:'E_HELPER_CALLER'});
});

test('offline installer rejects unsupported tools, wrong platforms, and malformed plans before execution',async()=>{
 const {installOfflineTool}=require('../src/tools/index.cjs');
 await assert.rejects(installOfflineTool({toolId:'unknown',version:'1.2.3',bundleDir:'/fixture'},{platform:'linux',arch:'x64'}),{code:'INVALID_PLAN'});
 await assert.rejects(installOfflineTool({toolId:'codex',version:'latest',bundleDir:'/fixture'},{platform:'linux',arch:'x64'}),{code:'INVALID_PLAN'});
 await assert.rejects(installOfflineTool({toolId:'codex',version:'1.2.3',bundleDir:'/fixture',integrity:'sha256-'+Buffer.alloc(32,1).toString('base64')},{platform:'linux',arch:'arm64',nodeVersion:'24.1.0'}),{code:'UNSUPPORTED_PLATFORM'});
});

test('offline install seals before sandbox acceptance and never invokes npm view', {skip:process.platform!=='linux'||process.getuid?.()!==0?'requires isolated Linux root and disposable numeric UID':false},async t=>{
 const {installOfflineTool}=require('../src/tools/index.cjs');const {EventEmitter}=require('node:events');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'offline-cli-install-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const bundle=path.join(root,'bundle'),cache=path.join(bundle,'cache');fs.mkdirSync(cache,{recursive:true});
 fs.writeFileSync(path.join(bundle,'package.json'),JSON.stringify({dependencies:{'@openai/codex':'1.2.3'}}));
 fs.writeFileSync(path.join(bundle,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{'@openai/codex':'1.2.3'}},'node_modules/@openai/codex':{version:'1.2.3'}}}));
 const calls=[],verified=[];const spawn=(command,args,opts)=>{calls.push({command,args,opts});const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();c.kill=()=>{};
  process.nextTick(()=>{const folder=path.join(opts.cwd,'node_modules','@openai','codex','bin');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'codex.js'),'fixture');const bin=path.join(opts.cwd,'node_modules','.bin');fs.mkdirSync(bin);fs.symlinkSync('../@openai/codex/bin/codex.js',path.join(bin,'codex'));c.emit('close',0);});return c;};
 const integrity='sha256-'+Buffer.alloc(32,1).toString('base64');
 const c={platform:'linux',arch:'x64',nodeVersion:'24.1.0',installerUid:54321,installerGid:54321,installRoot:path.join(root,'tools'),spawn,
  verifyCandidate:async(id,version)=>{verified.push([id,version]);assert(fs.existsSync(path.join(root,'tools','codex','versions',version,'bin','codex')));assert(!fs.existsSync(path.join(root,'tools','codex','current')));}};
 const result=await installOfflineTool({toolId:'codex',version:'1.2.3',bundleDir:bundle,integrity},c);
 assert.equal(result.version,'1.2.3');assert.equal(calls.length,1);assert.deepEqual(calls[0].args.slice(0,3),['ci','--offline','--ignore-scripts']);assert.equal(calls[0].opts.uid,54321);
 assert.deepEqual(verified,[['codex','1.2.3']]);assert.equal(fs.readlinkSync(path.join(root,'tools','codex','current')),'versions/1.2.3');
 fs.writeFileSync(path.join(bundle,'package.json'),JSON.stringify({dependencies:{'@openai/codex':'1.2.4'}}));
 fs.writeFileSync(path.join(bundle,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{'@openai/codex':'1.2.4'}},'node_modules/@openai/codex':{version:'1.2.4'}}}));
 await assert.rejects(installOfflineTool({toolId:'codex',version:'1.2.4',bundleDir:bundle,integrity},{...c,verifyCandidate:async()=>{throw Object.assign(Error(),{code:'E_LOCAL_VALIDATION_REQUIRED'});}}),{code:'E_LOCAL_VALIDATION_REQUIRED'});
 assert.equal(fs.readlinkSync(path.join(root,'tools','codex','current')),'versions/1.2.3');
 const bundle2={toolId:'codex',version:'1.2.4',bundleDir:bundle,integrity};const beforeCalls=calls.length;
 await assert.rejects(installOfflineTool({...bundle2,integrity:'sha256-'+Buffer.alloc(32,2).toString('base64')},c),{code:'VERSION_EXISTS'});
 await installOfflineTool(bundle2,{...c,verifyCandidate:async()=>{}});
 assert.equal(calls.length,beforeCalls);assert.equal(fs.readlinkSync(path.join(root,'tools','codex','current')),'versions/1.2.4');
 const sealed=path.join(root,'tools','codex','versions','1.2.4','node_modules','@openai','codex','bin','codex.js');fs.chmodSync(sealed,0o644);fs.writeFileSync(sealed,'tampered');fs.chmodSync(sealed,0o444);
 await assert.rejects(installOfflineTool(bundle2,{...c,verifyCandidate:async()=>{}}),{code:'VERSION_EXISTS'});
});

test('offline scratch validation confines cleanup to root-private work directory', {skip:process.platform!=='linux'||process.getuid?.()!==0?'requires Linux root':false},t=>{
 const {safeExtractDirectory}=require('../scripts/offline-cli.cjs');const base=fs.mkdtempSync('/root/offline-cli-scratch-');t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const work=path.join(base,'work');fs.mkdirSync(work,{mode:0o700});const extract=path.join(work,'.extract-abcdef');fs.mkdirSync(extract,{mode:0o700});
 assert(safeExtractDirectory(extract,work));assert(!safeExtractDirectory(path.join(base,'.extract-abcdef'),work));
 fs.chmodSync(work,0o755);assert(!safeExtractDirectory(extract,work));fs.chmodSync(work,0o700);
 fs.rmSync(extract,{recursive:true});fs.symlinkSync(base,extract,'dir');assert(!safeExtractDirectory(extract,work));
});
