'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const {spawnSync}=require('node:child_process');

const script=path.resolve(__dirname,'../scripts/package-node.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function filesFromUstar(gzip){
  const tar=zlib.gunzipSync(gzip);const files=new Map();let offset=0;
  while(offset<tar.length-1024){
    const h=tar.subarray(offset,offset+512),name=h.toString('ascii',0,100).split('\0')[0],prefix=h.toString('ascii',345,500).split('\0')[0];
    const key=prefix?prefix+'/'+name:name;const size=parseInt(h.toString('ascii',124,136),8);
    assert.equal(h[156],48);assert.ok(Number.isSafeInteger(size));assert.ok(!files.has(key));
    files.set(key,tar.subarray(offset+512,offset+512+size));offset+=512+Math.ceil(size/512)*512;
  }
  assert.ok(tar.subarray(offset).every(x=>x===0));return files;
}
test('node release is bounded to runtime source and individually hashed',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'harmony-node-package-'));
  try{
    const result=spawnSync(process.execPath,[script,'--output-directory',dir],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const report=JSON.parse(result.stdout),blob=fs.readFileSync(report.archive),entries=filesFromUstar(blob);
    assert.equal(sha(blob),report.sha256);
    assert.equal(fs.readFileSync(report.archive+'.sha256','utf8'),`${report.sha256}  ${path.basename(report.archive)}\n`);
    const manifest=JSON.parse(entries.get('harmony-node/MANIFEST.json'));
    assert.equal(manifest.archive,path.basename(report.archive));
    assert.equal(manifest.files.length+1,entries.size);
    for(const item of manifest.files){const body=entries.get(item.path);assert.ok(body,item.path);assert.equal(item.bytes,body.length);assert.equal(item.sha256,sha(body));}
    assert.equal(manifest.sourceSHA,sha(Buffer.from(manifest.files.map(x=>`${x.path}\0${x.sha256}\0${x.bytes}\n`).join(''))));
    const prefix='harmony-node/src/public/';
    for(const name of ['control-plane/scripts/phone-install.py','control-plane/first-connect/server.py',
      'control-plane/first-connect/app.js','courier/official-version.json','courier/build-profile.example.json5'])
      assert.ok(entries.has(prefix+name),name);
    for(const file of ['build-profile.json5','entry/src/main/resources/rawfile/relay-trust.json'])
      assert.ok(!entries.has(prefix+'courier/'+file),file);
    const names=[...entries.keys()].join('\n');
    assert.ok(![...entries.keys()].some(name => name.startsWith('harmony-node/src/private/center/')));
    assert.ok(names.includes('src/public/control-plane/runtime/Dockerfile'));
    assert.ok(names.includes('src/public/control-plane/scripts/cold-init.py'));
    assert.ok(names.includes('src/public/control-plane/scripts/install-runtime.py'));
    assert.ok(names.includes('src/public/control-plane/scripts/hvigor-warmup.py'));
    assert.ok(names.includes('src/public/control-plane/scripts/upgrade-node.py'));
    assert.ok(names.includes('src/public/control-plane/scripts/git-credential.cjs'));
    assert.ok(names.includes('src/public/control-plane/src/git-accounts.cjs'));
    assert.ok(names.includes('docs/external-projects.md'));
    assert.ok(entries.has('harmony-node/src/public/control-plane/web/guide.js'));
    assert.ok(names.includes('docs/linux-operations.md'));
    const personalCatalog = [...entries.keys()].filter(x=>x.startsWith('harmony-node/src/public/catalog/src/')).sort();
    assert.deepEqual(personalCatalog, ['app-details.js','discovery.js','icon-thumbnail.js','index.js','presentation.js','repository-metrics.js','remote.js','remote_archive.js','remote_artifacts.js','remote_identity.js','remote_inspect.js','remote_worker.js','source-review.js']
      .map(name=>'harmony-node/src/public/catalog/src/'+name).sort());
    assert.doesNotMatch(names,/src\/catalog\/(?:web|deploy)\/|src\/catalog\/package(?:-lock)?\.json/);
    for(const required of ['src/public/control-plane/src/cli.js','src/public/control-plane/scripts/node-helper.cjs','src/public/foreman/src/index.js','src/public/relay/src/server.js','src/public/delivery/harmony_delivery/__init__.py','src/public/foreman/templates/personal-tool/AppScope/app.json5','src/public/delivery/node_modules/json5/lib/index.js','src/public/catalog/src/index.js','src/public/catalog/data/center.json','src/public/catalog/data/legacy-listings.json','src/public/foreman/src/launcher-icon.js','src/public/control-plane/scripts/check-launcher-icon.py','src/public/catalog/node_modules/json5/lib/index.js'])assert.ok(names.includes(required),required);
    assert.doesNotMatch(names,/\/local\/|\/screenshots\/|\.env$|\.p12$|\.pem$|__pycache__|\/node_modules\/(?!json5\/)/);
    const extracted=path.join(dir,'cold');fs.mkdirSync(extracted);
    for(const [name,body] of entries){const file=path.join(extracted,...name.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);}
    const cold=path.join(extracted,'harmony-node');
    const smoke=spawnSync(process.execPath,['-e',"require('./src/public/foreman/src/workspace-api')"],{cwd:cold,encoding:'utf8'});
    assert.equal(smoke.status,0,smoke.stderr);
    const exercise = `
      const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
      const {CatalogService}=require('./src/public/catalog/src');
      const {RemoteSandboxRunner}=require('./src/public/catalog/src/remote');
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-client-'));
      (async()=>{try{
        const service=new CatalogService({directory:dir});
        const request={ownerId:'owner',deviceId:'device',requestId:'request',args:{},op:'catalog.list'};
        const feed=await service.handle(request);assert.deepEqual(feed.items,[]);
        const commit='a'.repeat(40),repository='https://gitcode.com/example/project';
        const added=await service.handle({...request,op:'projects.add',args:{name:'test',repository,commit}});
        const listed=await service.handle({...request,op:'projects.list'});assert.equal(listed.items[0].id,added.id);
        const runner=new RemoteSandboxRunner({request:async payload=>payload});
        const build=await runner.build({repository,commit});assert.equal(build.operation,'build');assert.equal(build.project.commit,commit);
      }finally{fs.rmSync(dir,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1});`;
    const consumer=spawnSync(process.execPath,['-e',exercise],{cwd:cold,encoding:'utf8'});
    assert.equal(consumer.status,0,consumer.stderr);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
