const crypto=require('node:crypto');
const {envelope:validRelayEnvelope}=require('./onboarding.cjs');
const {activeGrant}=require('./auth.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest();
const error=(code,status=400)=>Object.assign(new Error(code),{code,status});
function visible(r) {
  const result={requestId:r.requestId,deviceLabel:r.deviceLabel,fingerprint:r.fingerprint,createdAt:r.createdAt,expiresAt:r.expiresAt,state:r.state};
  if (r.grantId) Object.assign(result,{grantId:r.grantId,grantExpiresAt:r.grantExpiresAt});
  if (r.relayPairing) {
    let relayState=r.relayState||'not_issued';
    if (relayState==='issued' && !validRelayEnvelope(r.relayEnvelope)) relayState='uncertain';
    if (relayState==='not_issued' && Date.parse(r.relayExpiresAt)<=Date.now()) relayState='expired';
    Object.assign(result,{relayPairing:true,relayState});
  }
  return result;
}
class DeviceRequests {
 constructor(store,origin,enrollmentExecutor){this.store=store;this.origin=new URL(origin).origin;this.attempts=new Map();this.enrollmentExecutor=enrollmentExecutor;this.relayFlights=new Map();}
 rate(peer){const now=Date.now();let a=this.attempts.get(peer);if(!a||a.until<=now)a={count:0,until:now+60000};a.count++;this.attempts.set(peer,a);if(this.attempts.size>1000)this.attempts.delete(this.attempts.keys().next().value);if(a.count>20)throw error('E_RATE_LIMIT',429);}
 live(){const now=Date.now();return this.store.data.deviceRequests.filter(r=>Date.parse(r.expiresAt)>now);}
 retained(){return this.store.data.deviceRequests.filter(r=>r.state==='approved'?this.store.data.grants.some(g=>g.id===r.grantId&&activeGrant(g)):Date.parse(r.expiresAt)>Date.now());}
 lookup(v,peer){
  this.rate(peer);
  if(typeof v.requestId!=='string'||typeof v.claimToken!=='string'||v.claimToken.length>128)throw error('E_CLAIM',401);
  const r=this.store.data.deviceRequests.find(x=>x.requestId===v.requestId);
  const actual=sha(v.claimToken),expected=Buffer.from(r?.claimHash||'0'.repeat(64),'hex');
  if(!crypto.timingSafeEqual(actual,expected)||!r)throw error('E_CLAIM',401);
  if(r.relayPairing&&r.state==='approved'){
   const grant=this.store.data.grants.find(g=>g.id===r.grantId&&activeGrant(g));
   const claimExpires=r.relayExpiresAt || (grant?.expires?new Date(grant.expires).toISOString():null);
   if(!grant||!claimExpires||Date.parse(claimExpires)<=Date.now())throw error('E_CLAIM',401);
  }else if(Date.parse(r.expiresAt)<=Date.now())throw error('E_CLAIM',401);
  return r;
 }
 create(v,peer){this.rate(peer);if(typeof v.publicKeyPem!=='string'||v.publicKeyPem.length>4096||typeof v.deviceLabel!=='string'||v.deviceLabel.length<1||v.deviceLabel.length>80||/[\x00-\x1f\x7f]/.test(v.deviceLabel)||typeof v.clientNonce!=='string'||!/^[0-9a-f]{64}$/i.test(v.clientNonce)||(v.relayPairing!==undefined&&typeof v.relayPairing!=='boolean'))throw error('E_DEVICE_REQUEST');
  let key,der;try{key=crypto.createPublicKey(v.publicKeyPem);if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength!==3072)throw Error();der=key.export({type:'spki',format:'der'});}catch{throw error('E_DEVICE_KEY');}
  const current=this.retained();if(current.length>=64)throw error('E_REQUEST_LIMIT',429);const claimToken=crypto.randomBytes(32).toString('base64url'), now=Date.now();const r={requestId:crypto.randomUUID(),deviceLabel:v.deviceLabel,fingerprint:'SHA256:'+sha(der).toString('base64url'),publicKeyPem:key.export({type:'spki',format:'pem'}),nonceHash:sha(v.clientNonce.toLowerCase()).toString('hex'),claimHash:sha(claimToken).toString('hex'),createdAt:new Date(now).toISOString(),expiresAt:new Date(now+600000).toISOString(),state:'pending',...(v.relayPairing===true?{relayPairing:true}:{})};current.push(r);this.store.data.deviceRequests=current;this.store.audit('device.requested',{requestId:r.requestId,fingerprint:r.fingerprint});this.store.save();return {requestId:r.requestId,claimToken,fingerprint:r.fingerprint,nodeId:this.store.data.nodeId,expiresAt:r.expiresAt};
 }
 list(){return this.retained().map(visible);}
 approve(id){const r=this.live().find(x=>x.requestId===id);if(!r)throw error('E_NOT_FOUND',404);if(r.state!=='pending')throw error('E_ALREADY_APPROVED',409);
  const token=crypto.randomBytes(32).toString('base64url'),expires=null,grantId=crypto.randomUUID();const payload={version:2,nodeId:this.store.data.nodeId,apiBase:this.origin+'/console/api/v1',token,expiresAt:null};let ciphertext;try{ciphertext=crypto.publicEncrypt({key:r.publicKeyPem,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(JSON.stringify(payload))).toString('base64');}catch{throw error('E_ENVELOPE');}
  this.store.data.grants=this.store.data.grants.filter(g=>activeGrant(g));if(this.store.data.grants.length>=512)throw error('E_GRANT_LIMIT',429);this.store.data.grants.push({id:grantId,hash:sha(token).toString('hex'),scopes:['read','manage'],expires,revoked:false,deviceRequestId:r.requestId});r.state='approved';r.ciphertext=ciphertext;r.grantId=grantId;r.grantExpiresAt=null;if(r.relayPairing)r.relayExpiresAt=new Date(Date.now()+3600000).toISOString();this.store.audit('device.approved',{requestId:r.requestId,grantId});this.store.save();return visible(r);
 }
 claim(v,peer){const r=this.lookup(v,peer);if(r.state==='approved'&&!this.store.data.grants.some(g=>g.id===r.grantId&&activeGrant(g)))throw error('E_CLAIM',401);return r.state==='approved'?{state:'approved',ciphertext:r.ciphertext,...(r.relayPairing?{relayExpiresAt:r.relayExpiresAt||new Date(this.store.data.grants.find(g=>g.id===r.grantId).expires).toISOString()}:{})}:{state:'pending'};}
 async relayClaim(v,peer){
  const r=this.lookup(v,peer);
  if(!r?.relayPairing)throw error('E_NODE_PAIRING_NOT_REQUESTED',403);
  if(r.state!=='approved')return {state:'pending'};
  if(r.relayState==='issued'){
   if(!validRelayEnvelope(r.relayEnvelope))throw error('E_NODE_PAIRING_UNCERTAIN',409);
   return {state:'approved',envelope:r.relayEnvelope};
  }
  if(typeof this.enrollmentExecutor!=='function')throw error('E_NODE_PAIRING_UNAVAILABLE',503);
  if(this.relayFlights.has(r.requestId))return this.relayFlights.get(r.requestId);
  const work=(async()=>{
   r.relayState='provisioning';this.store.save();
   try {
    const clientDeviceId=r.clientDeviceId||('device-'+sha(Buffer.concat([crypto.createPublicKey(r.publicKeyPem).export({type:'spki',format:'der'}),Buffer.from('\0'+r.requestId)])).toString('hex').slice(0,32));
    r.clientDeviceId=clientDeviceId;this.store.save();
    const response=await this.enrollmentExecutor({requestId:r.requestId,nodeId:this.store.data.nodeId,publicKeyPem:r.publicKeyPem,fingerprint:r.fingerprint,
      clientDeviceId,deviceLabel:r.deviceLabel});
    if(!validRelayEnvelope(response?.envelope))throw error('E_NODE_PAIRING_UNCERTAIN',409);
    r.relayEnvelope=response.envelope;r.relayState='issued';
    this.store.audit('device.relay_issued',{requestId:r.requestId});this.store.save();
    return {state:'approved',envelope:r.relayEnvelope};
   }catch(e){
    r.relayState='uncertain';this.store.save();
    if(e.code==='E_NODE_PAIRING_EXISTS')throw error('E_NODE_ALREADY_PAIRED',409);
    if(['E_NODE_PAIRING_UNAVAILABLE','E_NODE_PAIRING_UNCERTAIN','E_NODE_ALREADY_PAIRED'].includes(e.code))throw error(e.code,e.code==='E_NODE_PAIRING_UNAVAILABLE'?503:409);
    throw error('E_NODE_PAIRING_UNCERTAIN',409);
   }
  })();
  this.relayFlights.set(r.requestId,work);
  try{return await work;}finally{this.relayFlights.delete(r.requestId);}
 }
}
module.exports={DeviceRequests};
