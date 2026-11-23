#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '../../../..');
const prefix = 'harmony-node/';
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const safe = name => /^[\x20-\x7e]+$/.test(name) && !name.includes('\\') && !name.includes(':') &&
  name.split('/').every(part => part && part !== '.' && part !== '..');
const trees = [
  'src/public/control-plane/src', 'src/public/control-plane/web', 'src/public/control-plane/scripts', 'src/public/control-plane/runtime', 'src/public/control-plane/examples', 'src/public/control-plane/docs',
  'src/public/foreman/src', 'src/public/foreman/config', 'src/public/foreman/templates',
  'src/public/relay/src','src/public/relay/scripts', 'src/public/delivery/harmony_delivery', 'src/public/delivery/signing', 'src/public/delivery/scripts',
  'docs/assets/node-console',
];
const singles = [
  'LICENSE',
  'src/public/control-plane/package.json', 'src/public/control-plane/README.md', 'src/public/foreman/package.json', 'src/public/relay/package.json',
  'src/public/delivery/package.json', 'src/public/delivery/package-lock.json', 'src/public/delivery/pyproject.toml',
  'src/public/catalog/data/center.json','src/public/catalog/data/legacy-listings.json',
  'src/public/catalog/sandbox/Dockerfile', 'src/public/catalog/sandbox/build',
  'src/public/catalog/sandbox/fixture-check.sh', 'src/public/catalog/sandbox/README.md',
  'src/public/catalog/src/index.js', 'src/public/catalog/src/app-details.js', 'src/public/catalog/src/discovery.js', 'src/public/catalog/src/presentation.js', 'src/public/catalog/src/repository-metrics.js', 'src/public/catalog/src/icon-thumbnail.js', 'src/public/catalog/src/source-review.js', 'src/public/catalog/src/remote.js',
  'src/public/catalog/src/remote_inspect.js', 'src/public/catalog/src/remote_identity.js', 'src/public/catalog/src/remote_worker.js', 'src/public/catalog/src/remote_artifacts.js', 'src/public/catalog/src/remote_archive.js',
  'docs/linux-operations.md', 'docs/local-ai-setup.md', 'docs/workshop-console.md', 'docs/external-projects.md',
];
const ignored = new Set(['__pycache__', '.pytest_cache', 'node_modules', '.git', 'local', 'screenshots']);
function addFile(rel, files, archivePath = rel) {
  if (!safe(rel) || !safe(archivePath)) throw Error(`Unsafe source path: ${rel}`);
  const source = path.join(root, ...rel.split('/'));
  const st = fs.lstatSync(source);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 8 * 1024 * 1024) throw Error(`Unsupported source file: ${rel}`);
  const bytes = fs.readFileSync(source);
  files.push({path: prefix + archivePath, bytes, sha256: sha(bytes)});
}
function walk(rel, files) {
  const st = fs.lstatSync(path.join(root, ...rel.split('/')));
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error(`Unsupported directory: ${rel}`);
  for (const entry of fs.readdirSync(path.join(root, ...rel.split('/')), {withFileTypes: true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
    if (ignored.has(entry.name) || /^(?:\.env(?:\..*)?|.*\.env|.*\.(?:pyc|log|p12|p7b|pem|key|crt|cer|keystore|jks))$/i.test(entry.name)) continue;
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) walk(child, files);
    else if (entry.isFile()) addFile(child, files);
    else throw Error(`Unsupported source entry: ${child}`);
  }
}
function addJson5(files) {
  for (const moduleName of ['delivery','catalog']) {
    const lock = JSON.parse(fs.readFileSync(path.join(root,`src/public/${moduleName}/package-lock.json`),'utf8'));
    const p = lock.packages?.['node_modules/json5'];
    if (lock.packages?.['']?.dependencies?.json5 !== '2.2.3' || p?.version !== '2.2.3' ||
        p?.resolved !== 'https://registry.npmjs.org/json5/-/json5-2.2.3.tgz' ||
        p?.integrity !== 'sha512-XmOWe7eyHYH14cLdVPoyg+GOH3rYX++KpzrylJwSW98t3Nk+U8XOl8FWKOgwtzdb8lXGf6zYwDUzeHMWfxasyg==') throw Error(`JSON5 ${moduleName} lock mismatch`);
    const destination = `src/public/${moduleName}/node_modules/json5`;
    const source = fs.lstatSync(path.join(root,destination), {throwIfNoEntry:false})
      ? destination : 'src/public/node_modules/json5';
    const dep = path.join(root,source);
    for (const item of [dep,path.join(dep,'lib')]) {
      const st=fs.lstatSync(item);if(!st.isDirectory()||st.isSymbolicLink())throw Error('JSON5 dependency directory is unsafe');
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(dep,'package.json'),'utf8'));
    if (pkg.name !== 'json5' || pkg.version !== '2.2.3' || pkg.main !== 'lib/index.js') throw Error('JSON5 installed package mismatch');
    addFile(source+'/package.json',files,destination+'/package.json');
    addFile(source+'/LICENSE.md',files,destination+'/LICENSE.md');
    for (const name of fs.readdirSync(path.join(dep,'lib')).sort()) {
      if (/^[A-Za-z0-9_.-]+\.d\.ts$/.test(name)) continue;
      if (!/^[A-Za-z0-9_.-]+\.js$/.test(name)) throw Error('Unexpected JSON5 runtime file');
      addFile(`${source}/lib/${name}`,files,`${destination}/lib/${name}`);
    }
    if (!files.some(x=>x.path===prefix+`src/public/${moduleName}/node_modules/json5/lib/index.js`)) throw Error(`Missing ${moduleName} JSON5 entry`);
  }
}
function oct(buf,off,len,val) {
  const s=val.toString(8).padStart(len-1,'0');
  if(s.length>=len) throw Error('Tar field overflow');
  buf.write(s+'\0',off,len,'ascii');
}
function header(name,size) {
  if (!safe(name)) throw Error('Unsafe tar path');
  let base=name, dir='';
  if(Buffer.byteLength(name)>100) {
    const i=name.lastIndexOf('/'); base=name.slice(i+1); dir=name.slice(0,i);
    if(Buffer.byteLength(base)>100 || Buffer.byteLength(dir)>155) throw Error(`Tar path too long: ${name}`);
  }
  const h=Buffer.alloc(512); h.write(base,0,100,'ascii'); oct(h,100,8,0o644); oct(h,108,8,0); oct(h,116,8,0);
  oct(h,124,12,size); oct(h,136,12,0); h.fill(32,148,156); h[156]=48;
  h.write('ustar\0',257,6,'ascii'); h.write('00',263,2,'ascii'); if(dir)h.write(dir,345,155,'ascii');
  const sum=h.reduce((n,b)=>n+b,0); h.write(sum.toString(8).padStart(6,'0'),148,6,'ascii'); h[154]=0;h[155]=32;
  return h;
}
function archive(files) {
  const chunks=[];
  for(const f of files){chunks.push(header(f.path,f.bytes.length),f.bytes);if(f.bytes.length%512)chunks.push(Buffer.alloc(512-f.bytes.length%512));}
  chunks.push(Buffer.alloc(1024)); return zlib.gzipSync(Buffer.concat(chunks),{level:9,mtime:0});
}
function main() {
  const argv=process.argv.slice(2);
  if(argv.length===1&&['--help','-h'].includes(argv[0])) {console.log('Usage: node src/public/control-plane/scripts/package-node.cjs --output-directory ABS');return;}
  if(argv.length!==2||argv[0]!=='--output-directory'||!path.isAbsolute(argv[1])) throw Error('Expected --output-directory ABS');
  const output=path.resolve(argv[1]);
  if(output===root || output.startsWith(root+path.sep) && !output.startsWith(path.join(root,'local')+path.sep)) throw Error('Output must be outside packaged workspace paths');
  if(process.platform!=='win32' && ['/opt/harmony-center','/etc/harmony-center','/var/lib/harmony-center','/var/lib/harmony-center-acme']
    .some(p=>output===p||output.startsWith(p+path.sep))) throw Error('Output cannot be inside public center paths');
  for(let parent=output;;parent=path.dirname(parent)){
    try { if(fs.lstatSync(parent).isSymbolicLink())throw Error('Output path contains a link'); }
    catch(error){ if(error.code!=='ENOENT')throw error; }
    if(path.dirname(parent)===parent)break;
  }
  fs.mkdirSync(output,{recursive:true}); if(fs.lstatSync(output).isSymbolicLink()) throw Error('Output directory is a link');
  // Include only the published Courier build inputs. Local trust and signing files
  // can exist beside these sources in a developer checkout.
  const published=JSON.parse(fs.readFileSync(path.join(root,'src/public/devtools/release/public-files.json'),'utf8')).files;
  const courierFiles=new Set(['AppScope/app.json5','entry/build-profile.json5','entry/hvigorfile.ts','entry/oh-package.json5',
    'entry/obfuscation-rules.txt','hvigor/hvigor-config.json5','hvigorfile.ts','oh-package.json5','build-profile.example.json5',
    'official-version.json','scripts/package-gate.cjs','scripts/package_gate.py']);
  const files=[];
  for(const file of published.filter(file=>file.startsWith('src/public/courier/'))){
    const relative=file.slice('src/public/courier/'.length);
    if(courierFiles.delete(relative)||relative.startsWith('AppScope/resources/')||relative.startsWith('entry/src/main/'))addFile(file,files);
  }
  if(courierFiles.size)throw Error('Missing published Courier build inputs: '+[...courierFiles].join(', '));
  for(const file of ['server.py','index.html','styles.css','app.js'])addFile('src/public/control-plane/first-connect/'+file,files);
  for(const tree of trees)walk(tree,files);for(const single of singles)addFile(single,files);addJson5(files);
  for (const required of ['src/public/control-plane/scripts/codearts-sandbox.cjs','src/public/control-plane/src/codearts-client.cjs','src/public/control-plane/src/tool-capabilities.cjs','src/public/control-plane/src/model-reference-data.json','src/public/control-plane/src/model-discovery.cjs','src/public/control-plane/src/model-services.cjs','src/public/control-plane/scripts/node-helper.cjs','src/public/control-plane/scripts/git-credential.cjs','src/public/control-plane/src/git-accounts.cjs','src/public/control-plane/scripts/codearts-runtime.cjs','src/public/control-plane/scripts/codearts-native.cjs','src/public/control-plane/scripts/codearts-native-extract.py','src/public/control-plane/scripts/offline-cli.cjs','src/public/control-plane/scripts/offline-cli-extract.py','src/public/control-plane/scripts/bootstrap-node.py','src/public/control-plane/scripts/cold-init.py','src/public/control-plane/scripts/install-runtime.py',
    'src/public/control-plane/scripts/setup-node.py','src/public/control-plane/scripts/prepare-setup.py','src/public/control-plane/scripts/fresh-relay.py','src/public/control-plane/scripts/public-https.py','src/public/control-plane/scripts/ai-runtime.py','src/public/control-plane/scripts/host-prerequisites.py','src/public/control-plane/scripts/inspect-host.py','src/public/relay/scripts/pairing.py','src/public/relay/scripts/registry_mutate.py',
    'src/public/relay/scripts/device-registry.cjs','src/public/control-plane/scripts/device-access.cjs','src/public/foreman/src/device-context.js','src/public/foreman/src/existing-install.js','src/public/delivery/harmony_delivery/signing/profile_revision.py','src/public/delivery/harmony_delivery/repackage.py',
    'src/public/control-plane/src/installation-guide.cjs','src/public/control-plane/docs/ai-assisted-cli-installation.md','docs/local-ai-setup.md',
    'src/public/foreman/src/index.js','src/public/foreman/src/session-service.js','src/public/foreman/src/assistant-actions.js',
    'src/public/foreman/src/agc-signing.js','src/public/foreman/src/notifications/notification-service.js',
    'src/public/foreman/src/notifications/notification-outbox.js','src/public/foreman/src/notifications/push-sender.js',
    'src/public/foreman/src/notifications/private-state-file.js','src/public/relay/src/server.js',
    'src/public/delivery/harmony_delivery/__init__.py','src/public/delivery/harmony_delivery/device_identity.py',
    'src/public/delivery/harmony_delivery/signing/agc.py','src/public/delivery/harmony_delivery/signing/agc_cli.py',
    'src/public/delivery/harmony_delivery/signing/agc_crypto.py','src/public/delivery/harmony_delivery/signing/agc_http.py',
    'src/public/control-plane/scripts/agc-signing.cjs','src/public/control-plane/scripts/agc-device-fingerprint.cjs',
    'src/public/control-plane/scripts/requirements-linux.lock','src/public/catalog/sandbox/Dockerfile','src/public/catalog/sandbox/build',
    'src/public/catalog/src/index.js','src/public/catalog/src/discovery.js','src/public/catalog/src/presentation.js', 'src/public/catalog/src/repository-metrics.js','src/public/catalog/src/icon-thumbnail.js','src/public/catalog/src/source-review.js','src/public/catalog/src/remote.js',
    'src/public/catalog/src/remote_inspect.js','src/public/catalog/src/remote_identity.js','src/public/catalog/src/remote_worker.js','src/public/catalog/src/remote_artifacts.js','src/public/catalog/src/remote_archive.js',
    'src/public/catalog/data/center.json','src/public/catalog/data/legacy-listings.json','src/public/catalog/node_modules/json5/lib/index.js']) {
    if (!files.some(file=>file.path===prefix+required)) throw Error(`Missing mandatory runtime file: ${required}`);
  }
  if (files.some(file => file.path.startsWith(prefix + 'src/private/center/'))) throw Error('Private implementation cannot enter a personal node release');
  files.sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if(files.some((f,i)=>i&&f.path===files[i-1].path))throw Error('Duplicate package file');
  const version=JSON.parse(fs.readFileSync(path.join(root,'src/public/control-plane/package.json'),'utf8')).version;
  const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
  const name=`harmony-node-${version}-${stamp}.tar.gz`;
  const manifest={formatVersion:1,packageVersion:version,createdAt:new Date().toISOString(),archive:name,
    sourceSHA:sha(Buffer.from(files.map(f=>`${f.path}\0${f.sha256}\0${f.bytes.length}\n`).join(''))),
    files:files.map(f=>({path:f.path,bytes:f.bytes.length,sha256:f.sha256}))};
  const body=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
  const blob=archive([...files,{path:prefix+'MANIFEST.json',bytes:body}]);
  const targets=[[name,blob],[name+'.sha256',Buffer.from(`${sha(blob)}  ${name}\n`)],[name+'.manifest.json',body]];
  const created=[];
  try{for(const [n,b] of targets){const p=path.join(output,n),fd=fs.openSync(p,'wx',0o600);created.push(p);try{fs.writeFileSync(fd,b);}finally{fs.closeSync(fd);}}}
  catch(e){for(const p of created.reverse())try{fs.unlinkSync(p);}catch{}throw e;}
  console.log(JSON.stringify({archive:path.join(output,name),sha256:sha(blob),sourceSHA:manifest.sourceSHA,files:files.length+1},null,2));
}
try{main();}catch(e){console.error(e.message);process.exitCode=1;}
