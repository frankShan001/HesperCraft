'use strict';
const crypto=require('node:crypto');
const pending=s=>['starting','waiting'].includes(s.state);
const fail=code=>Object.assign(new Error(code),{code});
const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
function officialSigningUrl(value,port){
  let u;try{u=new URL(value);}catch{throw fail('E_SIGNING_AUTH_URL');}
  if(typeof value!=='string'||value.length>4096||u.origin!=='https://cn.devecostudio.huawei.com'||
     u.pathname!=='/console/DevEcoIDE/apply'||u.hash||u.username||u.password||
     !Number.isInteger(port)||port<1024||port>65535||u.searchParams.get('port')!==String(port)||
     u.searchParams.get('appid')!=='1009'||!/^[-A-Za-z0-9_]{16,256}$/.test(u.searchParams.get('code')||'')||
     [...u.searchParams.keys()].sort().join(',')!=='appid,code,port')throw fail('E_SIGNING_AUTH_URL');
  return u.href;
}
function callbackInput(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['code','tempToken','siteId','quit'].includes(k))||
    typeof value.code!=='string'||!/^[-A-Za-z0-9_]{16,256}$/.test(value.code))throw fail('E_SIGNING_AUTH_CALLBACK');
  if(value.quit!==undefined){if(!['true','access_denied','quit',true].includes(value.quit))throw fail('E_SIGNING_AUTH_CALLBACK');
    return {code:value.code,quit:String(value.quit)};}
  if(String(value.siteId)!=='1'||typeof value.tempToken!=='string'||value.tempToken.length<1||value.tempToken.length>8192||
    /[\u0000-\u0020\u007f]/.test(value.tempToken))throw fail('E_SIGNING_AUTH_CALLBACK');
  return {code:value.code,tempToken:value.tempToken,siteId:'1'};
}
class SigningAuthorizations{
  constructor(store,execute){this.store=store;this.execute=execute;this.operations=new Map();store.data.signingAuthorizations||=[];
    if(!Array.isArray(store.data.signingAuthorizations))throw fail('E_SIGNING_AUTH_STATE');}
  public(s,value={}){
    const result={id:s.id,state:s.state,expiresAt:s.expiresAt,
      next:s.state==='authorized'?'官方签名账号已登录；新应用仍需独立准备签名并验签。':
        pending(s)?'请在发起授权的快递员上打开官方页面，完成后返回。':'请检查状态，需要时重新发起官方签名授权。'};
    if(s.error)result.error={code:s.error,next:'请检查工作室官方 CLI 与账号授权后重试。'};
    if(s.state==='waiting'&&value.authorizationUrl){result.authorizationUrl=officialSigningUrl(value.authorizationUrl,value.port);result.port=value.port;}
    return result;
  }
  find(id){if(!validId(id))throw fail('E_SIGNING_AUTH_SESSION');const s=this.store.data.signingAuthorizations.find(s=>s.id===id);
    if(!s)throw Object.assign(fail('E_SIGNING_AUTH_NOT_FOUND'),{status:404});return s;}
  enqueue(id,action){const previous=this.operations.get(id)||Promise.resolve();const next=previous.catch(()=>{}).then(action);
    this.operations.set(id,next);next.finally(()=>{if(this.operations.get(id)===next)this.operations.delete(id);}).catch(()=>{});return next;}
  accept(s,value){
    if(value?.id!==s.id||!['starting','waiting','authorized','expired','cancelled','failed'].includes(value.state))throw fail('E_SIGNING_AUTH_PROTOCOL');
    if(!pending(s))return this.public(s);
    if(value.state==='waiting')officialSigningUrl(value.authorizationUrl,value.port);
    s.state=value.state;
    if(value.error?.code)s.error=/^E_[A-Z0-9_]{1,60}$/.test(value.error.code)?value.error.code:'E_SIGNING_AUTH_FAILED';
    else delete s.error;
    // Never persist the official URL, nonce or callback token in control state/audit.
    this.store.save();return this.public(s,value);
  }
  start(){
    if(typeof this.execute!=='function')throw fail('E_SIGNING_AUTH_UNAVAILABLE');
    const existing=this.store.data.signingAuthorizations.find(s=>pending(s)&&Date.parse(s.expiresAt)>Date.now());
    if(existing)return this.status(existing.id);
    const id=crypto.randomUUID(),s={id,state:'starting',expiresAt:new Date(Date.now()+600000).toISOString()};
    this.store.data.signingAuthorizations=this.store.data.signingAuthorizations.slice(-31);this.store.data.signingAuthorizations.push(s);
    this.store.audit('signing.authorization_started');this.store.save();
    this.enqueue(id,async()=>{try{this.accept(s,await this.execute('start',{id}));}catch(e){
      if(pending(s)){s.state='failed';s.error=/^E_[A-Z0-9_]{1,60}$/.test(e.code||'')?e.code:'E_SIGNING_AUTH_START';this.store.save();}}}).catch(()=>{});
    return this.public(s);
  }
  async status(id){const s=this.find(id);if(!pending(s))return this.public(s);
    return this.enqueue(id,async()=>{
      if(!pending(s))return this.public(s);
      if(Date.parse(s.expiresAt)<=Date.now()){try{await this.execute('cancel',{id});}finally{s.state='expired';this.store.save();}return this.public(s);}
      return this.accept(s,await this.execute('status',{id}));
    });}
  async callback(id,input){const value=callbackInput(input),s=this.find(id);return this.enqueue(id,async()=>{
    if(!pending(s)||Date.parse(s.expiresAt)<=Date.now())throw fail('E_SIGNING_AUTH_EXPIRED');
    return this.accept(s,await this.execute('callback',{id,...value}));
  });}
  async cancel(id){const s=this.find(id);return this.enqueue(id,async()=>{
    if(!pending(s))return this.public(s);return this.accept(s,await this.execute('cancel',{id}));
  });}
}
module.exports={SigningAuthorizations,officialSigningUrl,callbackInput};
