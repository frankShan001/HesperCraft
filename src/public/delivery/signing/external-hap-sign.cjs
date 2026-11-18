'use strict';
// Invoked only by the Delivery sign-only wrapper. Never print source/config/tool output.
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const {spawnSync}=require('node:child_process');
let stage='INPUT';
const fail=code=>Object.assign(new Error(code),{code});
function safePath(value,kind){
  if(typeof value!=='string'||!path.isAbsolute(value)||path.resolve(value)!==value)throw fail('E_EXTERNAL_SIGN_INPUT');
  let p=path.parse(value).root;
  for(const part of value.slice(p.length).split(path.sep).filter(Boolean)){p=path.join(p,part);const st=fs.lstatSync(p);if(st.isSymbolicLink())throw fail('E_EXTERNAL_SIGN_INPUT');}
  const s=fs.lstatSync(value);if(kind==='file'?(!s.isFile()||s.nlink!==1):!s.isDirectory())throw fail('E_EXTERNAL_SIGN_INPUT');return value;
}
function within(root,value){const rel=path.relative(root,value);return !!rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);}
function json5(file){const b=fs.readFileSync(safePath(file,'file'));if(b.length>1024*1024)throw fail('E_EXTERNAL_SIGN_INPUT');return require('json5').parse(new TextDecoder('utf-8',{fatal:true}).decode(b));}
function field(value,max=4096){if(typeof value!=='string'||!value.length||value.length>max||/[\x00-\x1f]/.test(value))throw fail('E_EXTERNAL_SIGN_INPUT');return value;}
function main(req){
  if(!req||typeof req!=='object'||Array.isArray(req)||Object.keys(req).sort().join(',')!=='devecoHome,input,output,project,scratch,workspaceRoot')throw fail('E_EXTERNAL_SIGN_INPUT');
  const root=safePath(req.workspaceRoot,'dir'),apps=safePath(path.join(root,'apps'),'dir'), project=safePath(req.project,'dir');
  const name=path.basename(project);if(path.dirname(project)!==apps||!/^app-[a-f0-9]{16}$/.test(name))throw fail('E_EXTERNAL_SIGN_INPUT');
  const definition=json5(path.join(project,'app-definition.json'));
  const bundle=definition?.bundleName, type=definition?.bundleType === undefined ? 'app' : definition.bundleType;
  const app=json5(path.join(project,'AppScope/app.json5'));const mod=json5(path.join(project,'entry/src/main/module.json5'));const cfg=json5(path.join(project,'build-profile.json5'));
  if(!definition||!['appId,bundleName,createdAt,name,version','appId,bundleName,bundleType,createdAt,name,version'].includes(Object.keys(definition).sort().join(','))||definition.version!==1||definition.appId!==name||!(type==='app' && (bundle==='com.harmonyfactory.app.a'+name.slice(4) || bundle==='com.hespercraft.generated.a'+name.slice(4)) || type==='atomicService' && typeof bundle==='string' && /^com\.atomicservice\.[0-9]+$/.test(bundle))||typeof definition.name!=='string'||!definition.name.trim()||definition.name.length>60||/[\x00-\x1f]/.test(definition.name)||typeof definition.createdAt!=='string'||!Number.isFinite(Date.parse(definition.createdAt))||!/[zZ]|[+-]\d\d:\d\d$/.test(definition.createdAt)||app?.app?.bundleName!==bundle||!mod?.module||typeof mod.module!=='object'||Array.isArray(mod.module)||(app.app.bundleType === undefined ? 'app' : app.app.bundleType)!==type||(type==='atomicService' ? mod.module.installationFree!==true : mod.module.installationFree!==undefined && mod.module.installationFree!==false))throw fail('E_EXTERNAL_SIGN_INPUT');
  const section=cfg?.app,products=section?.products,signing=section?.signingConfigs;
  if(!Array.isArray(products)||products.length!==1||products[0]?.name!=='default'||!Array.isArray(signing))throw fail('E_EXTERNAL_SIGN_INPUT');
  const matches=signing.filter(x=>x&&x.name===products[0].signingConfig);if(matches.length!==1)throw fail('E_EXTERNAL_SIGN_INPUT');
  const material=matches[0].material;if(!material||typeof material!=='object'||Array.isArray(material))throw fail('E_EXTERNAL_SIGN_INPUT');
  const legacyRoot=path.join(os.homedir(),'.ohos');
  const agcRoot=path.join(path.dirname(root),'signing','agc',name);
  const materialNames={storeFile:'key.p12',profile:'profile.p7b',certpath:'certificate.cer'};
  const file=k=>{const v=field(material[k]);
    if(within(legacyRoot,v))safePath(legacyRoot,'dir');
    else if(v===path.join(agcRoot,materialNames[k]))safePath(agcRoot,'dir');
    else throw fail('E_EXTERNAL_SIGN_INPUT');
    return safePath(v,'file');};
  const store=file('storeFile'),profile=file('profile'),cert=file('certpath');const alias=field(material.keyAlias,256),alg=field(material.signAlg,40);
  if(!['SHA256withRSA','SHA384withRSA','SHA256withECDSA','SHA384withECDSA'].includes(alg))throw fail('E_EXTERNAL_SIGN_INPUT');
  const encryptedStore=field(material.storePassword),encryptedKey=field(material.keyPassword);
  if(!/^[a-fA-F0-9]+$/.test(encryptedStore)||!/^[a-fA-F0-9]+$/.test(encryptedKey))throw fail('E_EXTERNAL_SIGN_INPUT');
  const scratch=safePath(req.scratch,'dir');if(!within(root,scratch))throw fail('E_EXTERNAL_SIGN_INPUT');
  const input=safePath(req.input,'file');if(path.dirname(input)!==scratch||path.dirname(req.output)!==scratch||path.basename(req.output)!=='output-signed.hap'||fs.existsSync(req.output))throw fail('E_EXTERNAL_SIGN_INPUT');
  const home=safePath(req.devecoHome,'dir');
  const studio=fs.existsSync(path.join(home,'tools/hvigor/bin/hvigorw.js'));
  const hvigorHome=studio?path.join(home,'tools/hvigor'):path.join(home,'hvigor');
  const javaHome=studio?path.join(home,'jbr'):field(process.env.JAVA_HOME||'');
  const java=safePath(path.join(javaHome,'bin',process.platform==='win32'?'java.exe':'java'),'file');
  const jar=safePath(path.join(home,'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'),'file');
  const decryptModule=safePath(path.join(hvigorHome,'hvigor-ohos-plugin/src/utils/decipher-util.js'),'file');
  const helper=safePath(path.join(__dirname,'ExternalHapSign.java'),'file');
  stage='SDK_LOAD';const hvigor=safePath(path.join(hvigorHome,'hvigor'),'dir');
  // DevEco ships @ohos/hvigor outside node_modules. Resolve only that exact
  // package name to the SDK's own implementation while loading its utility.
  const Module=require('node:module'),resolve=Module._resolveFilename;
  Module._resolveFilename=function(name,...rest){return resolve.call(this,name==='@ohos/hvigor'?hvigor:name,...rest);};
  let a,b;
  try {const util=require(decryptModule).DecipherUtil;if(!util||typeof util.decryptPwd!=='function')throw fail('E_EXTERNAL_SIGN_SDK');stage='SDK_DECRYPT';
    a=Buffer.from(util.decryptPwd(path.dirname(store),encryptedStore,'storePassword'),'utf8');
    b=Buffer.from(util.decryptPwd(path.dirname(store),encryptedKey,'keyPassword'),'utf8');
  } finally {Module._resolveFilename=resolve;}
  if(a.length<1||a.length>4096||b.length<1||b.length>4096)throw fail('E_EXTERNAL_SIGN_SDK');
  const al=Buffer.alloc(4),bl=Buffer.alloc(4);al.writeUInt32BE(a.length);bl.writeUInt32BE(b.length);const inputBytes=Buffer.concat([al,a,bl,b]);
  stage='JAVA';try {
    const env={...process.env};for(const key of ['JAVA_TOOL_OPTIONS','_JAVA_OPTIONS','JDK_JAVA_OPTIONS','NODE_OPTIONS'])delete env[key];
    const result=spawnSync(java,['--source',studio?'21':'17',helper,jar,input,req.output,alias,store,profile,cert,alg],{cwd:scratch,env,input:inputBytes,stdio:['pipe','ignore','ignore'],timeout:120000,windowsHide:true,shell:false});
    if(result.error)throw fail('E_EXTERNAL_SIGN_LAUNCH');
    if(result.status!==0)throw fail('E_EXTERNAL_SIGN_JAVA');
    if(!fs.existsSync(req.output))throw fail('E_EXTERNAL_SIGN_OUTPUT');
    const out=safePath(req.output,'file');if(fs.statSync(out).size<22)throw fail('E_EXTERNAL_SIGN_OUTPUT');
  }finally{a.fill(0);b.fill(0);inputBytes.fill(0);}
  return {ok:true};
}
try{const raw=fs.readFileSync(0);if(raw.length>8192)throw fail('E_EXTERNAL_SIGN_INPUT');const result=main(JSON.parse(raw.toString('utf8')));process.stdout.write(JSON.stringify(result));}catch(e){process.stdout.write(JSON.stringify({ok:false,code:/^E_EXTERNAL_SIGN_[A-Z_]+$/.test(e.code||'')?e.code:'E_EXTERNAL_SIGN_'+stage}));process.exitCode=1;}
