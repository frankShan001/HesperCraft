'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createWorkspaceApi } = require('../src/workspace-api');
const { execute } = require('../src/pipeline-adapters');

const profile = { ownerId: 'owner', deviceId: 'device' };
const request = (op, args = {}) => ({ ...profile, requestId: 'request', op, args });

test('cached package and pipeline services do not capture the first emulator target',async t=>{
 const devices=require('../src/device-context'),{PackageDelivery}=require('../src/package-delivery');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cached-device-config-'));
 const original={configFor:devices.configFor,prepare:devices.prepare,pending:PackageDelivery.prototype.pending};
 t.after(()=>{devices.configFor=original.configFor;devices.prepare=original.prepare;PackageDelivery.prototype.pending=original.pending;fs.rmSync(dir,{recursive:true,force:true});});
 const baseline={devEcoHome:dir,hdcTarget:'127.0.0.1:7101',packageDelivery:{artifactRoot:dir,origin:'https://node.example',nodeId:'node'}};
 devices.configFor=c=>devices.current()==='emulator'?{...c,hdcTarget:'127.0.0.1:12001'}:c;
 devices.prepare=async c=>devices.configFor(c);
 const observed=[];PackageDelivery.prototype.pending=async function(){observed.push(this.device.target);return {packages:[]};};
 let pipelineTarget;
 const api=createWorkspaceApi({store:{directory:dir,list:()=>[]},profile,env:{},configLoader:()=>baseline,registryFactory:()=>({}),pipelineFactory:config=>{pipelineTarget=config.hdcTarget;return {};}});
 await devices.run('emulator',()=>api.handle(request('packages.pending')));
 devices.run('emulator',()=>api.getPipeline());
 await devices.run('phone',()=>api.handle(request('packages.pending')));
 assert.deepEqual(observed,['127.0.0.1:7101','127.0.0.1:7101']);
 assert.equal(pipelineTarget,'127.0.0.1:7101');
});
test('notification registration maps canonical workspace requests to each authenticated physical device',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notification-devices-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const devices=require('../src/device-context'),notifications=require('../src/notifications/notification-service').createNotificationService({directory:path.join(dir,'push'),sender:{status:async()=>({ready:true,code:'PUSH_READY'})}});
 const api=createWorkspaceApi({store:{directory:dir,list:()=>[]},profile,sessionService:{},notifications});
 await api.handle(request('notifications.register',{pushToken:'A'.repeat(112),enabled:true}));
 await devices.run('second',()=>api.handle(request('notifications.register',{pushToken:'B'.repeat(112),enabled:true})));
 const registry=JSON.parse(fs.readFileSync(path.join(dir,'push/token-registry.json')));assert.equal(registry.entries.length,2);
 assert.equal(registry.entries.find(x=>x.deviceId===profile.deviceId).token,'A'.repeat(112));assert.equal(registry.entries.find(x=>x.deviceId==='second').token,'B'.repeat(112));
 await assert.rejects(devices.run('second',()=>api.handle({...request('notifications.status'),ownerId:'other'})),{code:'E_AUTH_IDENTITY'});
});

test('Courier update protocol publishes its own descriptor and rejects mismatched installs without business tasks', async t => {
  const {PackageDelivery}=require('../src/package-delivery');
  const original=PackageDelivery.prototype.publish;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'courier-update-protocol-'));
  t.after(()=>{PackageDelivery.prototype.publish=original;fs.rmSync(dir,{recursive:true,force:true});});
  let publishes=0, installs=0;
  PackageDelivery.prototype.publish=async function(task){publishes++;return {id:this.packageId(task),token:'b'.repeat(64),expiresAt:Date.now()+60000};};
  const hash='a'.repeat(64);
  const store={directory:dir,list:()=>[],get:()=>{throw Error('business task lookup');},requestResume:()=>{throw Error('business task write');}};
  const api=createWorkspaceApi({store,profile,sessionService:{},env:{COURIER_UPDATE_MANIFEST:'local/nonexistent-protocol-test-manifest.json',COURIER_UPDATE_RECEIPT:'local/nonexistent-protocol-test-receipt.json'},
    configLoader:()=>({devEcoHome:path.resolve(dir),hdcTarget:'127.0.0.1:7101',packageDelivery:{artifactRoot:path.resolve(dir),origin:'https://node.example',nodeId:'node'}}),
    command:async(_exe,args)=>{const op=args[2];if(op==='courier.preflight')return {stdout:JSON.stringify({ok:true,data:{status:'available',verified:true,artifactPath:path.join(dir,'candidate-signed.hap'),bytes:12,sha256:hash,bundleName:'com.harmonyfactory.courier.firstconnect',version:'1.27.0',versionCode:1000085}})};
      assert.equal(op,'courier.installUpdate');installs++;return {stdout:JSON.stringify({ok:true,data:{status:'dispatched'}})};}});
  const first=await api.handle(request('courier.prepareUpdate'));
  assert.equal(first.package.purpose,'courier-update');assert.equal(first.package.name,'长庚开物');
  assert.equal(first.package.appId,'courier-update');assert.match(first.package.packageId,/^[a-f0-9]{64}$/);
  await assert.rejects(api.handle(request('courier.installUpdate',{packageId:'c'.repeat(64)})),{code:'E_PACKAGE_RECEIPT'});
  assert.equal(installs,0);
  assert.deepEqual(await api.handle(request('courier.installUpdate',{packageId:first.package.packageId})),{status:'dispatched'});
  assert.equal(installs,1);assert.equal(publishes,3);
});

test('assistant choices disambiguate profiles without exposing private snapshot digests',async()=>{
  const models=['first','second'].map(profileId=>({profileId,model:'default',name:'default',snapshotSha256:'a'.repeat(64),default:false}));
  let saved;
  const api=createWorkspaceApi({store:{directory:os.tmpdir(),list:()=>[]},profile,env:{},
    provider:{capabilities:async()=>({tools:[{toolId:'codex',name:'codex',available:true,models}]})},
    sessionService:{handle:r=>{saved=r;return {session:{sessionId:r.args.sessionId}};}}});
  const result=await api.handle(request('assistant.capabilities'));
  assert.equal(JSON.stringify(result).includes('snapshotSha256'),false);
  await assert.rejects(api.handle(request('sessions.configure',{sessionId:'s',toolId:'codex',model:'default'})),{code:'E_AI_NOT_CONFIGURED'});
  await api.handle(request('sessions.configure',{sessionId:'s',toolId:'codex',model:'default',profileId:'second'}));
  assert.equal(saved.args.selection.profileId,'second');assert.equal(saved.args.selection.snapshotSha256,'a'.repeat(64));
  await api.handle(request('sessions.new',{title:'New',toolId:'codex',model:'default',profileId:'second'}));
  assert.equal(saved.op,'sessions.new');assert.equal(saved.args.selection.profileId,'second');assert.equal(saved.args.sessionId,undefined);
  await assert.rejects(api.handle(request('sessions.new',{selection:{toolId:'codex',snapshotSha256:'f'.repeat(64)}})),{code:'E_REQUEST_FORMAT'});
});

test('assistant choices stay within wire budget and paginate without loss',async()=>{
  const models=Array.from({length:128},(_,i)=>({profileId:'p'+i+'x'.repeat(40),model:'m'+i+'y'.repeat(90),name:'m'+i+'y'.repeat(90),snapshotSha256:'a'.repeat(64),default:false}));
  const api=createWorkspaceApi({store:{directory:os.tmpdir(),list:()=>[]},profile,env:{},
    provider:{capabilities:async()=>({tools:[{toolId:'codex',name:'codex',available:true,models}]})},sessionService:{}});
  let cursor=0,total=0,pages=0;
  do {const page=await api.handle(request('assistant.capabilities',{cursor}));
    assert(Buffer.byteLength(JSON.stringify(page))<=12000);total+=page.tools.flatMap(x=>x.models).length;pages++;
    assert(page.nextCursor>cursor);cursor=page.nextCursor;if(!page.hasMore)break;
  }while(pages<20);
  assert.equal(total,128);assert(pages>1);
});

test('notification registration uses authenticated scope and needs no pipeline or signing configuration', async () => {
  let passedActor,passedRequest;
  const api=createWorkspaceApi({store:{directory:os.tmpdir(),list:()=>[]},profile,
    env:{},sessionService:{},configLoader:()=>{throw new Error('must stay lazy');},
    notifications:{async handle(req,actor){passedRequest=req;passedActor=actor;return {tokenStored:true,code:'E_PUSH_CONFIG_MISSING'};}}});
  const value=request('notifications.register',{pushToken:'a'.repeat(80),enabled:true});
  assert.deepEqual(await api.handle(value),{tokenStored:true,code:'E_PUSH_CONFIG_MISSING'});
  assert.deepEqual(passedActor,profile);assert.equal(passedRequest,value);
  await assert.rejects(api.handle({...value,deviceId:'other'}),{code:'E_AUTH_IDENTITY'});
});

test('workspace routes preserve actor, laziness and source name verification', async () => {
  let loaded = 0, sourceOptions, catalogOptions;
  const config = { devEcoHome: 'C:/DevEco', identities: {}, workspaceRoot: 'local/workspaces/tasks' };
  const registry = { get: () => ({ name: '可信应用' }), handle: req => ({ scope: req.ownerId }) };
  const api = createWorkspaceApi({ store: { directory: path.join(os.tmpdir(), 'workspace-api-fixture') }, profile,
    env: { FACTORY_CATALOG_SUBMIT_URL: 'https://center.example/submissions', HARMONY_SANDBOX_TRANSPORT:'ssh' },
    sessionService: { handle: () => ({ session: true }) },
    configLoader: () => { loaded++; return config; }, registryFactory: () => registry,
    sourceFactory: options => { sourceOptions = options; return { handle: () => ({ source: true }) }; },
    catalogFactory: options => { catalogOptions = options; return { handle: () => ({ catalog: true }) }; }
  });
  assert.deepEqual(await api.handle(request('sessions.list')), { session: true });
  assert.equal(loaded, 0);
  await assert.rejects(api.handle({ ...request('apps.list'), ownerId: 'other' }), { code: 'E_AUTH_IDENTITY' });
  assert.equal(loaded, 0);
  assert.deepEqual(await api.handle(request('apps.list')), { scope: 'owner' });
  await api.handle(request('source.list'));
  assert.equal(sourceOptions.getAppName('app', profile), '可信应用');
  await api.handle(request('catalog.list'));
  assert.equal(catalogOptions.submitUrl, 'https://center.example/submissions');
  assert.equal(catalogOptions.sandbox.constructor.name, 'PrivateSourceRunner');
  assert.equal(catalogOptions.sandbox.remote.constructor.name, 'RemoteSandboxRunner');
});

test('local process output preserves UTF-8 split across stream chunks', async () => {
  const code = 'const b=Buffer.from(JSON.stringify({text:"中文更新说明"})); process.stdout.write(b.subarray(0,10)); setTimeout(()=>process.stdout.write(b.subarray(10)),60);';
  const result = await execute(process.execPath, ['-e', code], { timeout: 3000 });
  assert.equal(JSON.parse(result.stdout).text, '中文更新说明');
});

test('delivery IPC pins UTF-8 and surfaces safe structured errors', async () => {
  let options;
  const api = createWorkspaceApi({ store: { directory: os.tmpdir(), list: () => [] }, profile,
    env: { COURIER_UPDATE_MANIFEST:'local/nonexistent-workspace-test-manifest.json',
      COURIER_UPDATE_RECEIPT:'local/nonexistent-workspace-test-receipt.json' },
    sessionService: { handle() {} },
    configLoader: () => ({ devEcoHome: 'C:/DevEco', identities: {}, workspaceRoot: 'local/workspaces/tasks' }),
    command: async (_exe, _args, opts) => { options = opts; return { stdout: JSON.stringify({ ok: false, error: { code: 'E_UPDATE_UNCERTAIN' } }) }; }
  });
  await assert.rejects(api.handle(request('courier.status')), { code: 'E_UPDATE_UNCERTAIN' });
  assert.equal(options.env.PYTHONIOENCODING, 'utf-8');
});
test('personal source license exception retains scope, identity and all other blockers',()=>{
 const {personalSourceChecksPass}=require('../src/source-provenance');
 const actor={ownerId:'owner',deviceId:'device'};
 const access={platform:'gitcode',accountId:'account',repositoryId:'123',mode:'bound'};
 const ref={id:'project-1',repository:'https://gitcode.com/alice/project.git',commit:'a'.repeat(40),subPath:'',access};
 const project={id:ref.id,repository:ref.repository,commit:ref.commit,subPath:'',access:{...actor,platform:'gitcode',accountId:'account',repositoryId:'123'}};
 const checks={scope:{complete:true},issues:[{severity:'blocker',code:'E_LICENSE_MISSING'}]};
 assert.equal(personalSourceChecksPass(checks,ref,project,actor),true);
 assert.equal(personalSourceChecksPass(checks,{...ref,access:undefined},project,actor),false);
 assert.equal(personalSourceChecksPass(checks,ref,{...project,access:{...project.access,repositoryId:'other'}},actor),false);
 assert.equal(personalSourceChecksPass({...checks,scope:{complete:false}},ref,project,actor),false);
 assert.equal(personalSourceChecksPass({...checks,issues:[...checks.issues,{severity:'blocker',code:'E_SECRET_FILE'}]},ref,project,actor),false);
});


test('cached thumbnails omit bodies without changing identity or older-client delivery',()=>{
 const {compactWireIcons}=require('../src/workspace-api'),crypto=require('node:crypto');
 const icon='data:image/png;base64,'+'a'.repeat(4096),key=crypto.createHash('sha256').update(icon).digest('hex');
 const items=Array.from({length:20},(_,i)=>({id:String(i),iconDataUri:icon,presentation:{iconDataUri:icon,commit:'a'}}));
 const cold=compactWireIcons(items),warm=compactWireIcons(items,[key]),first=compactWireIcons(items,[]);
 assert.equal(first.filter(i=>i.iconDataUri).length,1);
 assert(cold.every(i=>i.iconDataUri===icon&&i.iconKey===key&&!i.presentation.iconDataUri));
 assert(warm.every(i=>!i.iconDataUri&&i.iconKey===key));assert(items[0].presentation.iconDataUri===icon);
 assert(Buffer.byteLength(JSON.stringify(warm))<Buffer.byteLength(JSON.stringify(cold))/10);
 assert(compactWireIcons([{iconDataUri:icon+'b'}],[key])[0].iconDataUri);
});

test('environment requests share in-flight work and a short settled result, but not other apps',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'environment-read-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let count=0,release;const pending=new Promise(resolve=>release=resolve);
 const api=createWorkspaceApi({store:{directory:dir},profile,env:{},configLoader:()=>({devEcoHome:dir}),
 registryFactory:()=>({scoped:()=>({legacy:true})}),command:async()=>{count++;await pending;return {stdout:JSON.stringify({ok:true,data:{checks:[]}})};}});
 const one=api.handle(request('environment.check')),two=api.handle(request('environment.check'));
 release();await Promise.all([one,two]);await api.handle(request('environment.check'));assert.equal(count,1);
 await api.handle(request('environment.check',{appId:'another'}));assert.equal(count,2);
});
