const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const {readJson,writePrivate}=require('./store.cjs');
const PASSWORD_FILE='owner-password.json';
function passwordRecord(password,mustChangePassword=false) {
  const salt=crypto.randomBytes(32).toString('hex');
  return {version:1,algorithm:'scrypt',salt,hash:crypto.scryptSync(password,salt,64).toString('hex'),mustChangePassword};
}
function initializeOwnerPassword(dir) {
  const file=path.join(dir,PASSWORD_FILE);
  if(fs.existsSync(file))throw Error('Owner password already exists');
  writePrivate(file,JSON.stringify(passwordRecord('666666',true))+'\n');
}
const digest = value => crypto.createHash('sha256').update(String(value)).digest();
const equal = (a,b) => crypto.timingSafeEqual(digest(a),digest(b));
const random = () => crypto.randomBytes(32).toString('base64url');
const activeGrant = (grant, now=Date.now()) => !grant.revoked &&
  ((grant.expires===null && typeof grant.deviceRequestId==='string') ||
    (Number.isFinite(grant.expires) && grant.expires>now));
class Auth {
  constructor(token, origin, store) { this.token=token; this.origin=new URL(origin).origin; this.secure=this.origin.startsWith('https:'); this.store=store; this.sessions=new Map(); this.loginAttempts=new Map();
    this.passwordFile=path.join(store.dir,PASSWORD_FILE);this.password=readJson(this.passwordFile,null);
    if(this.password && (this.password.version!==1 || this.password.algorithm!=='scrypt' || !/^[0-9a-f]{64}$/.test(this.password.salt) || !/^[0-9a-f]{128}$/.test(this.password.hash) || typeof this.password.mustChangePassword!=='boolean'))throw Error('Invalid owner password record');
  }
  mustChangePassword(){return this.password?.mustChangePassword===true;}
  loginMethod(){return this.password?'password':'legacy-token';}
  verifyPassword(value){
    if(typeof value!=='string'||!value.length||value.length>128)return false;
    return this.password?crypto.timingSafeEqual(crypto.scryptSync(value,this.password.salt,64),Buffer.from(this.password.hash,'hex')):typeof this.token==='string'&&equal(value,this.token);
  }
  sameOrigin(req) { return req.headers.origin === this.origin; }
  session(req) {
    const id=req.headers['x-node-session'];
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(id))return null;
    const session=this.sessions.get(id);
    if(!session || session.expires<=Date.now()) { this.sessions.delete(id); return null; } return session;
  }
  login(token, peer='local') { const now=Date.now(); let attempt=this.loginAttempts.get(peer); if(!attempt || attempt.until<=now) attempt={count:0,until:now+60000}; attempt.count++; this.loginAttempts.set(peer,attempt); if(this.loginAttempts.size>1000)this.loginAttempts.delete(this.loginAttempts.keys().next().value); if(attempt.count>10||!this.verifyPassword(token))return null; const id=random(), csrf=random(); for(const [key,s] of this.sessions)if(s.expires<=now)this.sessions.delete(key); if(this.sessions.size>=100)this.sessions.delete(this.sessions.keys().next().value); this.sessions.set(id,{csrf,expires:now+8*3600000}); return {sessionToken:id,csrf,mustChangePassword:this.mustChangePassword()}; }
  changePassword(req,newPassword,currentPassword){
    const session=this.session(req);
    if(!session || !this.sameOrigin(req) || typeof req.headers['x-csrf-token']!=='string' || !equal(req.headers['x-csrf-token'],session.csrf))throw Object.assign(Error(),{code:'E_AUTH',status:401});
    if(typeof newPassword!=='string'||newPassword.length<8||newPassword.length>128)throw Object.assign(Error(),{code:'E_PASSWORD_POLICY',status:400});
    if(!this.mustChangePassword()&&!this.verifyPassword(currentPassword))throw Object.assign(Error(),{code:'E_CURRENT_PASSWORD',status:401});
    if(this.verifyPassword(newPassword))throw Object.assign(Error(),{code:'E_PASSWORD_UNCHANGED',status:400});
    const next=passwordRecord(newPassword);writePrivate(this.passwordFile,JSON.stringify(next)+'\n');this.password=next;this.token=undefined;this.sessions.clear();
    this.store.audit('owner.password_changed');this.store.save();
    this.loginAttempts.delete('password-change');return this.login(newPassword,'password-change');
  }
  authorize(req, write=false, scope='read', allowOwner=true) {
    const s=allowOwner?this.session(req):null;
    if(this.mustChangePassword())return null;
    if(s && (!write || (this.sameOrigin(req) && typeof req.headers['x-csrf-token']==='string' && equal(req.headers['x-csrf-token'],s.csrf)))) return 'owner';
    const m=/^Bearer ([A-Za-z0-9_-]{40,})$/.exec(req.headers.authorization||'');
    if (!m) return null;
    const hash=digest(m[1]).toString('hex');
    const grant=this.store.data.grants.find(g=>activeGrant(g) && equal(hash,g.hash));
    return grant && grant.scopes.includes(scope) ? 'grant' : null;
  }
  deviceGrant(req){const m=/^Bearer ([A-Za-z0-9_-]{40,})$/.exec(req.headers.authorization||'');if(!m)return null;const hash=digest(m[1]).toString('hex');return this.store.data.grants.find(g=>activeGrant(g)&&equal(hash,g.hash));}
  issue(scopes, minutes) { this.store.data.grants=this.store.data.grants.filter(g=>activeGrant(g));if(this.store.data.grants.length>=512)throw Object.assign(new Error('Grant limit'),{code:'E_GRANT_LIMIT',status:429}); const token=random(), id=crypto.randomUUID(); this.store.data.grants.push({id,hash:digest(token).toString('hex'),scopes,expires:Date.now()+minutes*60000,revoked:false}); this.store.audit('grant.created',{grantId:id,scopes}); this.store.save(); return {id,token,expires:this.store.data.grants.at(-1).expires,scopes}; }
  logout(req) { const id=req.headers['x-node-session'];if(typeof id==='string')this.sessions.delete(id); }
  clearCookies() {const secure=this.secure?'; Secure':'';return [`node_session=; Path=/console; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,`node_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,`__Host-node_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure`];}
}
module.exports={Auth,activeGrant,initializeOwnerPassword,PASSWORD_FILE};
