'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const fail=code=>Object.assign(new Error(code),{code});
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const digest=v=>crypto.createHash('sha256').update(v).digest();
function securePath(file,{directory=false,privateMode=false}={}) {
  if(!path.isAbsolute(file))throw fail('E_NODE_PAIRING_UNAVAILABLE');
  let cursor=path.parse(file).root;
  for(const part of path.resolve(file).slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor=path.join(cursor,part);const s=fs.lstatSync(cursor);
    if(s.isSymbolicLink()||s.uid!==0||(s.mode&0o022))throw fail('E_NODE_PAIRING_UNAVAILABLE');
  }
  const s=fs.lstatSync(file);
  if(directory ? !s.isDirectory() : (!s.isFile()||s.nlink!==1))throw fail('E_NODE_PAIRING_UNAVAILABLE');
  if(privateMode && (s.mode&0o077))throw fail('E_NODE_PAIRING_UNAVAILABLE');
}
function readPrivate(file,limit=16384) {
  const s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||(process.platform==='linux'&&(s.uid!==0||(s.mode&0o077)))||s.size<1||s.size>limit)throw fail('E_NODE_PAIRING_UNCERTAIN');
  return fs.readFileSync(file);
}
function durableCreate(file,bytes) {
  const fd=fs.openSync(file,'wx',0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(process.platform==='linux'){const d=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
}
function keyFor(dir) {
  const file=path.join(dir,'journal.key');
  try{durableCreate(file,crypto.randomBytes(32));}catch(e){if(e.code!=='EEXIST')throw e;}
  const key=readPrivate(file,32);if(key.length!==32)throw fail('E_NODE_PAIRING_UNCERTAIN');return key;
}
function mac(key,value){return crypto.createHmac('sha256',key).update(JSON.stringify(value)).digest('hex');}
function invoke(c,request) {
  if(request.op==='enroll_device') {
    const script=path.join(c.repoRoot,'src/public/relay/scripts/device-registry.cjs');securePath(script);
    const {op,...value}=request;
    const result=spawnSync('/usr/sbin/runuser',['-u','harmony-relay','--',process.execPath,script],{
      input:JSON.stringify({op:'enroll',...value}),encoding:'utf8',timeout:30000,maxBuffer:8192,shell:false,
      env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
    if(result.status!==0)throw fail('E_NODE_PAIRING_UNCERTAIN');return;
  }
  const script=path.join(c.repoRoot,'src/public/relay/scripts/registry_mutate.py');securePath(script);
  const result=spawnSync('/usr/sbin/runuser',['-u','harmony-relay','--','/usr/bin/python3',script],{
    input:JSON.stringify(request),encoding:'utf8',timeout:30000,maxBuffer:8192,shell:false,
    env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'}});
  if(result.status===0 && result.stdout?.trim()==='REGISTRY_UPDATED')return;
  if(result.status===1 && result.stderr?.trim()==='E_REGISTRY_COURIER_EXISTS')throw fail('E_NODE_PAIRING_EXISTS');
  throw fail('E_NODE_PAIRING_UNCERTAIN');
}
function enroll(c,input,deps={}) {
  const multi=typeof input?.clientDeviceId==='string';
  if(!input||Object.keys(input).sort().join(',')!==(multi?'clientDeviceId,deviceLabel,fingerprint,nodeId,op,publicKeyPem,requestId':'fingerprint,nodeId,op,publicKeyPem,requestId')||input.op!=='relay.enroll'||
     !uuid(input.requestId)||!uuid(input.nodeId)||typeof input.publicKeyPem!=='string'||input.publicKeyPem.length>8192||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(input.publicKeyPem)||
     !/^SHA256:[A-Za-z0-9_-]{43}$/.test(input.fingerprint||''))throw fail('E_HELPER_INPUT');
  let publicKey,spki;
  try{publicKey=crypto.createPublicKey(input.publicKeyPem);spki=publicKey.export({type:'spki',format:'der'});}catch{throw fail('E_HELPER_INPUT');}
  if(publicKey.asymmetricKeyType!=='rsa'||publicKey.asymmetricKeyDetails?.modulusLength!==3072||
    input.fingerprint!=='SHA256:'+digest(spki).toString('base64url'))throw fail('E_HELPER_INPUT');
  if(multi&&(input.clientDeviceId!=='device-'+digest(Buffer.concat([spki,Buffer.from('\0'+input.requestId)])).toString('hex').slice(0,32)||typeof input.deviceLabel!=='string'||
    !input.deviceLabel.trim()||input.deviceLabel.length>80||/[\x00-\x1f]/.test(input.deviceLabel)))throw fail('E_HELPER_INPUT');
  const config=c.relayEnrollment;
  if(!config||Object.keys(config).sort().join(',')!=='deviceId,directory,journalDir,nodeId,ownerId'||
    config.directory!=='/opt/harmony-factory/relay/private'||!uuid(config.nodeId)||config.nodeId!==input.nodeId||!id(config.ownerId)||!id(config.deviceId)||
    typeof config.journalDir!=='string'||!path.isAbsolute(config.journalDir))throw fail('E_NODE_PAIRING_UNAVAILABLE');
  try{
    (deps.securePath||securePath)(config.journalDir,{directory:true,privateMode:true});
    if(!deps.mutate){
      if(typeof c.repoRoot!=='string'||!path.isAbsolute(c.repoRoot))throw Error();
      for(const file of ['/usr/sbin/runuser','/usr/bin/python3']) securePath(fs.realpathSync(file));
      securePath(path.join(c.repoRoot,'src/public/relay/scripts/registry_mutate.py'));
    }
  }catch{throw fail('E_NODE_PAIRING_UNAVAILABLE');}
  if(multi){
    const parent=path.join(config.journalDir,'devices');try{fs.mkdirSync(parent,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw fail('E_NODE_PAIRING_UNCERTAIN');}
    const directory=path.join(parent,input.clientDeviceId);try{fs.mkdirSync(directory,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw fail('E_NODE_PAIRING_UNCERTAIN');}
    (deps.securePath||securePath)(parent,{directory:true,privateMode:true});(deps.securePath||securePath)(directory,{directory:true,privateMode:true});
    const {clientDeviceId,deviceLabel,...original}=input;
    return enroll({...c,relayEnrollment:{...config,journalDir:directory}},original,{...deps,mutate:(_c,request)=>{
      const expanded={...request,op:'enroll_device',clientDeviceId,label:deviceLabel};
      (deps.mutate||invoke)(c,expanded);
    },credentialDevice:clientDeviceId});
  }
  try {
    const key=keyFor(config.journalDir),file=path.join(config.journalDir,input.requestId+'.json');
    const intentPath=path.join(config.journalDir,'intent');
    const intentData={version:1,nodeId:input.nodeId,requestId:input.requestId,fingerprint:input.fingerprint,ownerId:config.ownerId,deviceId:config.deviceId};
    let intent,createdIntent=false;
    try{intent=JSON.parse(readPrivate(intentPath).toString('utf8'));}
    catch(error){
      if(error.code!=='ENOENT')throw fail('E_NODE_PAIRING_UNCERTAIN');
      // Never create an index on top of an orphan or older-format journal.
      if(fs.readdirSync(config.journalDir).some(name=>name.endsWith('.json')))throw fail('E_NODE_PAIRING_UNCERTAIN');
      const next={data:intentData,mac:mac(key,intentData)};
      try{durableCreate(intentPath,Buffer.from(JSON.stringify(next)));intent=next;createdIntent=true;}
      catch(e){if(e.code!=='EEXIST')throw e;intent=JSON.parse(readPrivate(intentPath).toString('utf8'));}
    }
    const expectedIntent=Buffer.from(mac(key,intent?.data),'hex');
    const actualIntent=typeof intent?.mac==='string'&&/^[a-f0-9]{64}$/.test(intent.mac)?Buffer.from(intent.mac,'hex'):Buffer.alloc(0);
    if(actualIntent.length!==expectedIntent.length||!crypto.timingSafeEqual(actualIntent,expectedIntent)||
       JSON.stringify(intent.data)!==JSON.stringify(intentData))throw fail('E_NODE_PAIRING_UNCERTAIN');
    if(fs.readdirSync(config.journalDir).some(name=>name.endsWith('.json')&&name!==input.requestId+'.json'))
      throw fail('E_NODE_PAIRING_UNCERTAIN');
    let entry;
    try{entry=JSON.parse(readPrivate(file).toString('utf8'));}
    catch(error){
      if(error.code!=='ENOENT'||!createdIntent)throw fail('E_NODE_PAIRING_UNCERTAIN');
      const token=crypto.randomBytes(32).toString('base64url');
      const credential={version:2,role:'courier',credentialId:'courier-'+crypto.randomBytes(16).toString('hex'),ownerId:config.ownerId,deviceId:config.deviceId,token,
        ...(deps.credentialDevice?{clientDeviceId:deps.credentialDevice}:{})};
      const payload=Buffer.from(JSON.stringify({version:1,nodeId:input.nodeId,requestId:input.requestId,fingerprint:input.fingerprint,credential}));
      const aes=crypto.randomBytes(32),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',aes,iv);
      const ciphertext=Buffer.concat([cipher.update(payload),cipher.final()]);
      const envelope={version:1,algorithm:'RSA-OAEP-256+A256GCM',keyCiphertext:crypto.publicEncrypt({key:publicKey,oaepHash:'sha256'},aes).toString('base64'),iv:iv.toString('base64'),ciphertext:ciphertext.toString('base64'),tag:cipher.getAuthTag().toString('base64')};
      const data={version:1,nodeId:input.nodeId,requestId:input.requestId,fingerprint:input.fingerprint,ownerId:config.ownerId,deviceId:config.deviceId,credentialId:credential.credentialId,hash:digest(token).toString('hex'),envelope};
      entry={data,mac:mac(key,data)};
      try{durableCreate(file,Buffer.from(JSON.stringify(entry)));}
      catch(e){if(e.code!=='EEXIST')throw e;entry=JSON.parse(readPrivate(file).toString('utf8'));}
    }
    const d=entry?.data,actual=typeof entry?.mac==='string'&&/^[a-f0-9]{64}$/.test(entry.mac)?Buffer.from(entry.mac,'hex'):Buffer.alloc(0), expected=Buffer.from(mac(key,d),'hex');
    if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected)||d.version!==1||d.nodeId!==input.nodeId||d.requestId!==input.requestId||d.fingerprint!==input.fingerprint||d.ownerId!==config.ownerId||d.deviceId!==config.deviceId||!id(d.credentialId)||!/^[a-f0-9]{64}$/.test(d.hash||''))throw fail('E_NODE_PAIRING_UNCERTAIN');
    (deps.mutate||invoke)(c,{op:'enroll_once',ownerId:config.ownerId,deviceId:config.deviceId,credentialId:d.credentialId,hash:d.hash});
    return {envelope:d.envelope};
  } catch(error){if(error.code==='E_NODE_PAIRING_EXISTS')throw error;throw fail('E_NODE_PAIRING_UNCERTAIN');}
}
module.exports={enroll,securePath};
